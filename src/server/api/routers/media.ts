import { TRPCError } from "@trpc/server";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";

import { MONTHLY_CREDIT_LIMIT } from "src/lib/credits";
import { createTraceContext } from "src/lib/observability/trace";
import { getEffectiveImageResolution } from "src/lib/image-resolution";
import { createTRPCRouter, protectedProcedure } from "src/server/api/trpc";
import { db } from "src/server/db";
import {
  generationUsage,
  media,
  prompts,
  referenceImages,
  type Media,
} from "src/server/db/schema";
import { recordGenerationCostEvent } from "src/server/generation-costs";
import { currentUserCanBypassLimits } from "src/server/limits";
import { createWideEvent } from "src/server/observability/event";
import {
  isSeedanceSlug,
  pollSeedanceTask,
  submitSeedanceTask,
  type SeedanceReferenceInput,
} from "src/server/media/seedance";
import { utapi, UTFile } from "src/server/uploadthing";
import { signMediaRow, loadOwnedReferenceImages, requestedOpenAIImagesProviderModel, generateForModel, uploadGeneratedImage } from "src/server/media/generate";
import {
  calculateUsageRowCredits,
  createReservedUsage,
  getUsedCredits,
  lockUserUsage,
  markUsageStatus,
} from "src/server/usage";
import { getPostHogClient } from "src/lib/posthog-server";

const VIDEO_DOWNLOAD_TIMEOUT_MS = 60_000;

type VideoReferenceRole = "first" | "last" | "refimg";

type ParsedPromptReference = {
  id: string;
  role?: VideoReferenceRole;
};

function parsePromptReferences(raw: unknown): ParsedPromptReference[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((value): ParsedPromptReference[] => {
    if (typeof value === "string") return [{ id: value }];
    if (value && typeof value === "object" && "id" in value) {
      const id = (value as { id?: unknown }).id;
      const role = (value as { role?: unknown }).role;
      if (typeof id !== "string") return [];
      if (role === "first" || role === "last" || role === "refimg") {
        return [{ id, role }];
      }
      return [{ id }];
    }
    return [];
  });
}

function parseReferenceImageIds(raw: unknown): string[] {
  return parsePromptReferences(raw).map((r) => r.id);
}

const VIDEO_TO_SEEDANCE_ROLE: Record<
  VideoReferenceRole,
  SeedanceReferenceInput["role"]
> = {
  first: "first_frame",
  last: "last_frame",
  refimg: "reference_image",
};

function redactErrorMessage(message: string) {
  return message
    .replace(/Bearer\s+[^\s"']+/gi, "Bearer [redacted]")
    .replace(/\b(?:sk|phc)_[A-Za-z0-9_-]+\b/g, "[redacted]")
    .slice(0, 240);
}

function imageGenerationErrorCode(error: unknown, message: string) {
  if (error instanceof TRPCError) return `trpc_${error.code.toLowerCase()}`;
  if (message.startsWith("OpenAI API error")) return "openai_api_error";
  if (message.startsWith("OpenAI Images API error")) {
    return "openai_images_api_error";
  }
  if (message.startsWith("Gemini API error")) return "gemini_api_error";
  if (message.startsWith("Modelark Seedream API error")) {
    return "modelark_seedream_api_error";
  }
  if (message.startsWith("UploadThing upload failed")) return "upload_failed";
  if (message.includes("did not contain an image")) return "empty_image_response";
  if (message.startsWith("Unsupported model")) return "unsupported_model";
  return "unknown_generation_error";
}

export const mediaRouter = createTRPCRouter({
  /**
   * Delete a single generated media item. Removes the file from UploadThing (if
   * one was uploaded) and then deletes the database row. Only the owning user
   * may delete.
   */
  deleteMedia: protectedProcedure
    .input(z.object({ id: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      let fileKey = undefined;
      try {
        fileKey = await db.transaction(async (txn) => {
          const [row] = await txn
            .select()
            .from(media)
            .leftJoin(referenceImages, eq(media.id, referenceImages.reusedFromMediaId))
            .where(and(eq(media.id, input.id), eq(media.userId, ctx.user)))
            .for("update", {of: media})
            .limit(1);

          if (!row) {
            throw new TRPCError({
              code: "NOT_FOUND",
              message: "Media not found",
            });
          }

          await txn
            .delete(media)
            .where(and(eq(media.id, input.id), eq(media.userId, ctx.user)));

          return row.reference?.reusedFromMediaId ? undefined : row.media.key;
        })
      } catch (err) {
        if(err instanceof TRPCError) throw err;
        console.error(`Error deleting media with id ${input.id}`, err);
        return { success: false }
      }

      if (fileKey){
        await utapi.deleteFiles(fileKey).catch((r)=>{
          console.error(
            `Failed to delete media with key ${fileKey} from UploadThing`,
            r
          );
        });
      }
      return { success: true };
    }),


  /**
   * Run the generation for a pending media row (image or video). Resolves the
   * row to either `succeeded` (with url/key) or `failed` (with an error
   * message), and returns the final row. Throws on input/lookup problems and
   * for unimplemented kinds (e.g. video, which currently surfaces a 500).
   */
  runGeneration: protectedProcedure
    .input(
      z.object({
        mediaId: z.string().min(1),
        retry: z.boolean().optional(),
        requestQuotaBypass: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input, signal }): Promise<Media> => {
      const generationEvent = createWideEvent(
        "generation.run",
        {
          mediaId: input.mediaId,
          requestId: ctx.requestId,
          userId: ctx.user,
        },
        { trace: createTraceContext(ctx.traceContext) },
      ).set({ retry: input.retry ?? false });

      try {
      console.log("[runGeneration] input:", { mediaId: input.mediaId, retry: input.retry });

      const [mediaRow] = await db
        .select()
        .from(media)
        .where(and(eq(media.id, input.mediaId), eq(media.userId, ctx.user)))
        .limit(1);
      if (!mediaRow) {
        console.error("[runGeneration] media row not found:", input.mediaId);
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Media row not found",
        });
      }
      generationEvent.set({
        mediaType: mediaRow.type,
        model: mediaRow.model,
        startingStatus: mediaRow.status,
      });

      console.log("[runGeneration] media row found:", { status: mediaRow.status, model: mediaRow.model, error: mediaRow.error });

      if (mediaRow.status === "succeeded") {
        generationEvent.set({
          disposition: "already_terminal",
          finalStatus: "succeeded",
        });
        console.log("[runGeneration] already succeeded, returning early");
        return signMediaRow(mediaRow);
      }
      if (mediaRow.status === "failed" && !input.retry) {
        generationEvent.set({
          disposition: "already_terminal",
          finalStatus: "failed",
        });
        console.log("[runGeneration] status=failed but retry not set, returning early");
        return signMediaRow(mediaRow);
      }

      const [promptRow] = await db
        .select({
          text: prompts.text,
          referenceImages: prompts.referenceImages,
          resolution: prompts.resolution,
          aspectRatio: prompts.aspectRatio,
          quality: prompts.quality,
          background: prompts.background,
          negativePrompt: prompts.negativePrompt,
          seed: prompts.seed,
          thinking: prompts.thinking,
        })
        .from(prompts)
        .where(
          and(eq(prompts.id, mediaRow.promptId), eq(prompts.userId, ctx.user)),
        )
        .limit(1);
      if (!promptRow) {
        console.error("[runGeneration] prompt row not found for promptId:", mediaRow.promptId);
        await db
          .update(media)
          .set({ status: "failed", error: "Prompt not found", updatedAt: new Date() })
          .where(and(eq(media.id, mediaRow.id), eq(media.userId, ctx.user)));
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Prompt not found",
        });
      }
      const referenceImageIds = parseReferenceImageIds(
        promptRow.referenceImages,
      );

      const canBypassMonthlyQuota = input.requestQuotaBypass
        ? await currentUserCanBypassLimits()
        : false;

      if (mediaRow.type === "video") {
        if (!isSeedanceSlug(mediaRow.model)) {
          await db
            .update(media)
            .set({
              status: "failed",
              error: `Unknown video model: ${mediaRow.model}`,
              updatedAt: new Date(),
            })
            .where(and(eq(media.id, mediaRow.id), eq(media.userId, ctx.user)));
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: `Unknown video model: ${mediaRow.model}`,
          });
        }

        const videoReferences = parsePromptReferences(
          promptRow.referenceImages,
        );
        // Legacy rows stored a single string id and treated it as the first
        // frame. Apply that default here so retries on old rows keep working.
        const videoReferencesWithRole = videoReferences.map((ref, idx) => ({
          id: ref.id,
          role:
            ref.role ??
            ((videoReferences.length === 1 && idx === 0
              ? "first"
              : "refimg") as VideoReferenceRole),
        }));
        const seedanceReferences: SeedanceReferenceInput[] =
          videoReferencesWithRole.length > 0
            ? await (async () => {
                const loaded = await loadOwnedReferenceImages(
                  ctx.user,
                  videoReferencesWithRole.map((r) => r.id),
                );
                const byId = new Map(loaded.map((img) => [img.id, img]));
                return videoReferencesWithRole.flatMap((ref) => {
                  const img = byId.get(ref.id);
                  if (!img?.url) return [];
                  return [
                    {
                      url: img.url,
                      role: VIDEO_TO_SEEDANCE_ROLE[ref.role],
                    },
                  ];
                });
              })()
            : [];

        const videoDurationSeconds = mediaRow.durationMs
          ? mediaRow.durationMs / 1000
          : 5;

        const videoClaim = await db.transaction(async (tx) => {
          if (input.retry) {
            await lockUserUsage(tx, ctx.user);
            const usedCredits = await getUsedCredits(tx, ctx.user);
            if (!canBypassMonthlyQuota && usedCredits + calculateUsageRowCredits({ model: mediaRow.model, aspectRatio: promptRow.aspectRatio, videoResolution: promptRow.resolution, duration: videoDurationSeconds }) > MONTHLY_CREDIT_LIMIT) {
              throw new TRPCError({
                code: "TOO_MANY_REQUESTS",
                message: "Monthly credit limit reached",
              });
            }
            const [claimed] = await tx
              .update(media)
              .set({ status: "running", error: null, updatedAt: new Date() })
              .where(
                and(
                  eq(media.id, mediaRow.id),
                  eq(media.userId, ctx.user),
                  eq(media.status, "failed"),
                ),
              )
              .returning();
            if (!claimed) return { claimed: null, usageId: undefined };

            const usageRow = await createReservedUsage(tx, {
              userId: ctx.user,
              mediaId: mediaRow.id,
              model: mediaRow.model,
              videoResolution: promptRow.resolution,
              aspectRatio: promptRow.aspectRatio,
              duration: videoDurationSeconds,
              usageType: "video_generation",
            });
            return { claimed, usageId: usageRow.id };
          }

          const [existingUsage] = await tx
            .select({ id: generationUsage.id })
            .from(generationUsage)
            .where(
              and(
                eq(generationUsage.userId, ctx.user),
                eq(generationUsage.mediaId, mediaRow.id),
                eq(generationUsage.status, "reserved"),
              ),
            )
            .orderBy(desc(generationUsage.createdAt))
            .limit(1);

          if (!existingUsage) {
            await lockUserUsage(tx, ctx.user);
            const usedCredits = await getUsedCredits(tx, ctx.user);
            if (!canBypassMonthlyQuota && usedCredits + calculateUsageRowCredits({ model: mediaRow.model, aspectRatio: promptRow.aspectRatio, videoResolution: promptRow.resolution, duration: videoDurationSeconds }) > MONTHLY_CREDIT_LIMIT) {
              throw new TRPCError({
                code: "TOO_MANY_REQUESTS",
                message: "Monthly credit limit reached",
              });
            }
          }

          const [claimed] = await tx
            .update(media)
            .set({ status: "running", error: null, updatedAt: new Date() })
            .where(
              and(
                eq(media.id, mediaRow.id),
                eq(media.userId, ctx.user),
                eq(media.status, "pending"),
              ),
            )
            .returning();
          if (!claimed) return { claimed: null, usageId: undefined };

          if (existingUsage) return { claimed, usageId: existingUsage.id };

          const usageRow = await createReservedUsage(tx, {
            userId: ctx.user,
            mediaId: mediaRow.id,
            model: mediaRow.model,
            videoResolution: promptRow.resolution,
            aspectRatio: promptRow.aspectRatio,
            duration: videoDurationSeconds,
            usageType: "video_generation",
          });
          return { claimed, usageId: usageRow.id };
        });

        if (!videoClaim.claimed) {
          const [current] = await db
            .select()
            .from(media)
            .where(and(eq(media.id, mediaRow.id), eq(media.userId, ctx.user)))
            .limit(1);
          generationEvent.set({
            disposition: "contended",
            finalStatus: current?.status ?? mediaRow.status,
          });
          return signMediaRow(current ?? mediaRow);
        }

        let task;
        try {
          task = await submitSeedanceTask({
            slug: mediaRow.model,
            prompt: promptRow.text,
            duration: videoDurationSeconds,
            aspectRatio: promptRow.aspectRatio ?? "adaptive",
            resolution: promptRow.resolution ?? undefined,
            references: seedanceReferences,
          });
        } catch (err) {
          console.error("[runGeneration] seedance submit failed:", err);
          const message = err instanceof Error ? err.message : String(err);
          await db
            .update(media)
            .set({
              status: "failed",
              error: message,
              updatedAt: new Date(),
            })
            .where(and(eq(media.id, mediaRow.id), eq(media.userId, ctx.user)));
          await markUsageStatus(videoClaim.usageId, "refunded").catch((err2) =>
            console.error("[runGeneration] failed to refund video usage:", err2),
          );
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: `Failed to submit video task: ${message}`,
          });
        }

        const [updated] = await db
          .update(media)
          .set({
            status: "running",
            providerStatus: task.taskId,
            updatedAt: new Date(),
          })
          .where(and(eq(media.id, mediaRow.id), eq(media.userId, ctx.user)))
          .returning();

        console.log(
          "[runGeneration] video task submitted:",
          task.taskId,
          "for media:",
          mediaRow.id,
        );
        generationEvent.set({
          disposition: "submitted",
          finalStatus: "running",
          provider: "modelark",
          providerRequestId: task.taskId,
          usageId: videoClaim.usageId ?? null,
          usageStatus: "reserved",
        });
        return signMediaRow(updated ?? mediaRow);
      }

      const effectiveResolution = getEffectiveImageResolution(
        mediaRow.model,
        promptRow.resolution,
      );
      const claimResult = await db.transaction(async (tx) => {
        if (input.retry) {
          await lockUserUsage(tx, ctx.user);
          const usedCredits = await getUsedCredits(tx, ctx.user);
          if (!canBypassMonthlyQuota && usedCredits + calculateUsageRowCredits({ model: mediaRow.model, aspectRatio: promptRow.aspectRatio, resolution: effectiveResolution, referenceImageCount: referenceImageIds.length }) > MONTHLY_CREDIT_LIMIT) {
            throw new TRPCError({
              code: "TOO_MANY_REQUESTS",
              message: "Monthly credit limit reached",
            });
          }

          const [claimed] = await tx
            .update(media)
            .set({ status: "running", error: null, updatedAt: new Date() })
            .where(
              and(
                eq(media.id, mediaRow.id),
                eq(media.userId, ctx.user),
                eq(media.status, "failed"),
              ),
            )
            .returning();
          if (!claimed) return { claimed: null, usageId: undefined };

          const usageRow = await createReservedUsage(tx, {
            userId: ctx.user,
            mediaId: mediaRow.id,
            model: mediaRow.model,
            requestedResolution: promptRow.resolution,
            resolution: effectiveResolution,
            aspectRatio: promptRow.aspectRatio,
            referenceImageCount: referenceImageIds.length,
          });

          return { claimed, usageId: usageRow.id };
        }

        const [existingUsage] = await tx
          .select({ id: generationUsage.id })
          .from(generationUsage)
          .where(
            and(
              eq(generationUsage.userId, ctx.user),
              eq(generationUsage.mediaId, mediaRow.id),
              eq(generationUsage.status, "reserved"),
            ),
          )
          .orderBy(desc(generationUsage.createdAt))
          .limit(1);

        if (!existingUsage) {
          await lockUserUsage(tx, ctx.user);
          const usedCredits = await getUsedCredits(tx, ctx.user);
          if (!canBypassMonthlyQuota && usedCredits + calculateUsageRowCredits({ model: mediaRow.model, aspectRatio: promptRow.aspectRatio, resolution: effectiveResolution, referenceImageCount: referenceImageIds.length }) > MONTHLY_CREDIT_LIMIT) {
            throw new TRPCError({
              code: "TOO_MANY_REQUESTS",
              message: "Monthly credit limit reached",
            });
          }
        }

        const [claimed] = await tx
          .update(media)
          .set({ status: "running", error: null, updatedAt: new Date() })
          .where(
            and(
              eq(media.id, mediaRow.id),
              eq(media.userId, ctx.user),
              eq(media.status, "pending"),
            ),
          )
          .returning();
        if (!claimed) return { claimed: null, usageId: undefined };

        if (existingUsage) {
          return { claimed, usageId: existingUsage.id };
        }

        const usageRow = await createReservedUsage(tx, {
          userId: ctx.user,
          mediaId: mediaRow.id,
          model: mediaRow.model,
          requestedResolution: promptRow.resolution,
          resolution: effectiveResolution,
          aspectRatio: promptRow.aspectRatio,
          referenceImageCount: referenceImageIds.length,
        });

        return { claimed, usageId: usageRow.id };
      });

      if (!claimResult.claimed) {
        console.log("[runGeneration] claim failed, another worker claimed it");
        const [current] = await db
          .select()
          .from(media)
          .where(and(eq(media.id, mediaRow.id), eq(media.userId, ctx.user)))
          .limit(1);
        generationEvent.set({
          disposition: "contended",
          finalStatus: current?.status ?? mediaRow.status,
        });
        return signMediaRow(current ?? mediaRow);
      }

      console.log("[runGeneration] starting generation for model:", mediaRow.model);
      // Record the exact request shape so provider failures can be traced to
      // a specific snapshot and quality tier, not just the app model slug.
      generationEvent.set({
        quality: promptRow.quality,
        resolution: effectiveResolution,
        aspectRatio: promptRow.aspectRatio,
        requestedProviderModel: requestedOpenAIImagesProviderModel(
          mediaRow.model,
        ),
      });

      try {
        const generated = await generateForModel(
          mediaRow.model,
          ctx.user,
          promptRow.text,
          referenceImageIds,
          effectiveResolution,
          promptRow.aspectRatio ?? undefined,
          {
            quality: promptRow.quality,
            background: promptRow.background,
            negativePrompt: promptRow.negativePrompt,
            seed: promptRow.seed,
            thinking: promptRow.thinking,
          },
          signal,
        );

        const [activeMedia] = await db
          .select({ id: media.id })
          .from(media)
          .where(and(eq(media.id, mediaRow.id), eq(media.userId, ctx.user)))
          .limit(1);
        if (!activeMedia) {
          await recordGenerationCostEvent({
            userId: ctx.user,
            mediaId: null,
            usageId: claimResult.usageId,
            provider: generated.cost.provider,
            providerRequestId: generated.cost.providerRequestId,
            model: mediaRow.model,
            providerModel: generated.cost.providerModel,
            operation: generated.cost.operation,
            usageRaw: generated.cost.usageRaw,
            fallbackContext: {
              ...generated.cost.fallbackContext,
              resolution: effectiveResolution,
              aspectRatio: promptRow.aspectRatio,
              outputImageCount: 1,
            },
          }).catch((err) => {
            console.error(
              "[runGeneration] failed to record canceled generation cost:",
              err,
            );
          });
          const didRefund = await markUsageStatus(
            claimResult.usageId,
            "refunded",
          ).catch((refundError) => {
            console.error(
              "[runGeneration] failed to refund canceled generation:",
              refundError,
            );
            return false;
          });
          generationEvent
            .fail(new DOMException("Generation canceled", "AbortError"))
            .set({
              disposition: "canceled",
              finalStatus: "failed",
              provider: generated.cost.provider,
              usageStatus: didRefund ? "refunded" : "refund_failed",
            });
          return signMediaRow({
            ...mediaRow,
            status: "failed",
            error: "Generation canceled",
          });
        }
        await recordGenerationCostEvent({
          userId: ctx.user,
          mediaId: mediaRow.id,
          usageId: claimResult.usageId,
          provider: generated.cost.provider,
          providerRequestId: generated.cost.providerRequestId,
          model: mediaRow.model,
          providerModel: generated.cost.providerModel,
          operation: generated.cost.operation,
          usageRaw: generated.cost.usageRaw,
          fallbackContext: {
            ...generated.cost.fallbackContext,
            resolution: effectiveResolution,
            aspectRatio: promptRow.aspectRatio,
            outputImageCount: 1,
          },
        })
          .then((costEvent) => {
            // An unsupported_pricing_model fallback records a $0 cost, which
            // would otherwise silently hide a pricing-table regression.
            generationEvent.set({
              costStatus: costEvent.status,
              costFallbackReason: costEvent.fallbackReason,
            });
          })
          .catch((err) => {
            generationEvent.set({ costStatus: "record_failed" });
            console.error(
              "[runGeneration] failed to record generation cost:",
              err,
            );
          });
        console.log("[runGeneration] generation succeeded, uploading");
        const { url, key } = await uploadGeneratedImage({
          mediaId: mediaRow.id,
          generated,
        });

        const [updated] = await db
          .update(media)
          .set({
            status: "succeeded",
            url,
            key,
            mimeType: generated.mimeType,
            error: null,
            updatedAt: new Date(),
          })
          .where(and(eq(media.id, mediaRow.id), eq(media.userId, ctx.user)))
          .returning();
        if (!updated) {
          await utapi.deleteFiles(key).catch((err) => {
            console.error(
              `[runGeneration] failed to delete canceled upload ${key}:`,
              err,
            );
          });
          const didRefund = await markUsageStatus(
            claimResult.usageId,
            "refunded",
          ).catch((refundError) => {
            console.error(
              "[runGeneration] failed to refund canceled generation:",
              refundError,
            );
            return false;
          });
          generationEvent
            .fail(new DOMException("Generation canceled", "AbortError"))
            .set({
              disposition: "canceled",
              finalStatus: "failed",
              provider: generated.cost.provider,
              usageStatus: didRefund ? "refunded" : "refund_failed",
            });
          return signMediaRow({
            ...mediaRow,
            status: "failed",
            error: "Generation canceled",
          });
        }
        const didConsume = await markUsageStatus(
          claimResult.usageId,
          "consumed",
        ).catch((err) => {
          console.error("[runGeneration] failed to consume usage row:", err);
          return false;
        });
        if (!didConsume) {
          console.warn("[runGeneration] usage row was not consumed");
        }
        await getPostHogClient().captureImmediate({
          distinctId: ctx.user,
          event: "image_generation_succeeded",
          properties: {
            image_id: mediaRow.id,
            model: mediaRow.model,
            provider: generated.cost.provider,
          },
        });
        generationEvent.set({
          finalStatus: "succeeded",
          provider: generated.cost.provider,
          providerModel: generated.cost.providerModel,
          usageStatus: didConsume ? "consumed" : "consume_failed",
        });
        console.log("[runGeneration] done, status: succeeded");
        return signMediaRow(updated);
      } catch (err) {
        if (
          signal?.aborted ||
          (err instanceof Error && err.name === "AbortError")
        ) {
          const [cancelled] = await db
            .update(media)
            .set({
              status: "failed",
              error: "Generation canceled",
              updatedAt: new Date(),
            })
            .where(and(eq(media.id, mediaRow.id), eq(media.userId, ctx.user)))
            .returning();
          const didRefund = await markUsageStatus(
            claimResult.usageId,
            "refunded",
          ).catch((refundError) => {
            console.error(
              "[runGeneration] failed to refund canceled generation:",
              refundError,
            );
            return false;
          });
          generationEvent.fail(err, "generation").set({
            disposition: "canceled",
            finalStatus: "failed",
            usageStatus: didRefund ? "refunded" : "refund_failed",
          });
          return signMediaRow(
            cancelled ?? {
              ...mediaRow,
              status: "failed",
              error: "Generation canceled",
            },
          );
        }
        generationEvent.fail(err, "generation");
        console.error("[runGeneration] generation/upload failed:", err);
        const message = err instanceof Error ? err.message : String(err);
        const [updated] = await db
          .update(media)
          .set({
            status: "failed",
            error: message,
            updatedAt: new Date(),
          })
          .where(and(eq(media.id, mediaRow.id), eq(media.userId, ctx.user)))
          .returning();
        if (!updated) {
          await markUsageStatus(claimResult.usageId, "refunded");
          return signMediaRow({
            ...mediaRow,
            status: "failed",
            error: "Generation canceled",
          });
        }
        const didRefund = await markUsageStatus(
          claimResult.usageId,
          "refunded",
        ).catch((err) => {
          console.error("[runGeneration] failed to refund usage row:", err);
          return false;
        });
        if (!didRefund) {
          console.warn("[runGeneration] usage row was not refunded");
        }
        await getPostHogClient().captureImmediate({
          distinctId: ctx.user,
          event: "image_generation_failed",
          properties: {
            image_id: mediaRow.id,
            model: mediaRow.model,
            quality: promptRow.quality,
            error_code: imageGenerationErrorCode(err, message),
            error_snippet: redactErrorMessage(message),
          },
        });
        generationEvent.set({
          finalStatus: "failed",
          usageStatus: didRefund ? "refunded" : "refund_failed",
        });
        console.log("[runGeneration] done, status: failed, error:", message);
        return signMediaRow(updated);
      }
      } catch (error) {
        generationEvent.fail(error);
        throw error;
      } finally {
        try {
          await generationEvent.emit();
        } catch (emitError) {
          console.error(
            "[runGeneration] failed to emit generation event:",
            emitError,
          );
        }
      }
    }),

  /**
   * Poll a single in-flight video media row against Modelark. Transitions the
   * row to `succeeded` (downloading + re-uploading the video to UploadThing
   * and recording cost + consuming usage) or `failed` (refunding usage) when
   * Modelark reports a terminal state. Otherwise just bumps `updatedAt`.
   * Image media is rejected; finished rows are returned as-is.
   */
  pollMediaGeneration: protectedProcedure
    .input(z.object({ mediaId: z.string().min(1) }))
    .mutation(async ({ ctx, input }): Promise<Media> => {
      const pollEvent = createWideEvent(
        "generation.video.poll",
        {
          mediaId: input.mediaId,
          requestId: ctx.requestId,
          userId: ctx.user,
        },
        { trace: createTraceContext(ctx.traceContext) },
      );

      try {
      const [mediaRow] = await db
        .select()
        .from(media)
        .where(and(eq(media.id, input.mediaId), eq(media.userId, ctx.user)))
        .limit(1);
      if (!mediaRow) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Media row not found",
        });
      }
      pollEvent.set({
        model: mediaRow.model,
        provider: "modelark",
        providerRequestId: mediaRow.providerStatus,
        startingStatus: mediaRow.status,
      });

      if (mediaRow.type !== "video") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Only video media can be polled",
        });
      }

      if (mediaRow.status !== "running" || !mediaRow.providerStatus) {
        pollEvent.set({
          disposition: "already_terminal",
          finalStatus: mediaRow.status,
        });
        return signMediaRow(mediaRow);
      }

      let task;
      try {
        task = await pollSeedanceTask(mediaRow.providerStatus);
      } catch (err) {
        pollEvent.fail(err, "provider_poll").set({
          disposition: "transient_poll_failure",
          finalStatus: "running",
        });
        console.error(
          "[pollMediaGeneration] seedance poll error (transient):",
          err,
        );
        return signMediaRow(mediaRow);
      }

      if (task.status === "queued" || task.status === "running") {
        pollEvent.set({
          disposition: "provider_running",
          finalStatus: "running",
          providerStatus: task.status,
        });
        const [updated] = await db
          .update(media)
          .set({ updatedAt: new Date() })
          .where(and(eq(media.id, mediaRow.id), eq(media.userId, ctx.user)))
          .returning();
        return signMediaRow(updated ?? mediaRow);
      }

      const refundReservedUsage = async () => {
        const [existingUsage] = await db
          .select({ id: generationUsage.id })
          .from(generationUsage)
          .where(
            and(
              eq(generationUsage.userId, ctx.user),
              eq(generationUsage.mediaId, mediaRow.id),
              eq(generationUsage.status, "reserved"),
            ),
          )
          .orderBy(desc(generationUsage.createdAt))
          .limit(1);
        if (!existingUsage) return;
        await markUsageStatus(existingUsage.id, "refunded").catch((err) =>
          console.error(
            "[pollMediaGeneration] failed to refund video usage:",
            err,
          ),
        );
      };

      if (task.status === "failed" || task.status === "cancelled") {
        const message = task.error?.message ?? `Modelark task ${task.status}`;
        pollEvent
          .fail(new Error(message), "provider_poll")
          .set({
            disposition: "provider_terminal_failure",
            finalStatus: "failed",
            providerStatus: task.status,
          });
        const [updated] = await db
          .update(media)
          .set({
            status: "failed",
            error: message,
            updatedAt: new Date(),
          })
          .where(and(eq(media.id, mediaRow.id), eq(media.userId, ctx.user)))
          .returning();
        await refundReservedUsage();
        await getPostHogClient().captureImmediate({
          distinctId: ctx.user,
          event: "video_generation_failed",
          properties: {
            media_id: mediaRow.id,
            model: mediaRow.model,
            task_id: task.taskId,
            error_snippet: redactErrorMessage(message),
          },
        });
        return signMediaRow(updated ?? mediaRow);
      }

      // task.status === "succeeded"
      if (!task.videoUrl) {
        pollEvent
          .fail(
            new Error("Modelark task succeeded but returned no video URL"),
            "provider_poll",
          )
          .set({
            disposition: "provider_response_invalid",
            finalStatus: "failed",
          });
        const [updated] = await db
          .update(media)
          .set({
            status: "failed",
            error: "Modelark task succeeded but returned no video URL",
            updatedAt: new Date(),
          })
          .where(and(eq(media.id, mediaRow.id), eq(media.userId, ctx.user)))
          .returning();
        await refundReservedUsage();
        return signMediaRow(updated ?? mediaRow);
      }

      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(
          () => controller.abort(),
          VIDEO_DOWNLOAD_TIMEOUT_MS,
        );
        let buf: Buffer;
        try {
          const videoResp = await fetch(task.videoUrl, {
            signal: controller.signal,
          });
          if (!videoResp.ok) {
            throw new Error(
              `Failed to download video from Modelark: ${videoResp.status}`,
            );
          }
          buf = Buffer.from(await videoResp.arrayBuffer());
        } catch (err) {
          if (err instanceof DOMException && err.name === "AbortError") {
            throw new Error("Video download timed out");
          }
          throw err;
        } finally {
          clearTimeout(timeoutId);
        }

        const file = new UTFile(
          [new Uint8Array(buf)],
          `${mediaRow.id}.mp4`,
          { type: "video/mp4" },
        );
        const uploaded = await utapi.uploadFiles(file, { acl: "private" });
        if (uploaded.error || !uploaded.data) {
          throw new Error(
            `UploadThing upload failed: ${
              uploaded.error?.message ?? "unknown error"
            }`,
          );
        }

        const durationSeconds = mediaRow.durationMs
          ? mediaRow.durationMs / 1000
          : 5;

        const [reservedUsage] = await db
          .select({ id: generationUsage.id })
          .from(generationUsage)
          .where(
            and(
              eq(generationUsage.userId, ctx.user),
              eq(generationUsage.mediaId, mediaRow.id),
              eq(generationUsage.status, "reserved"),
            ),
          )
          .orderBy(desc(generationUsage.createdAt))
          .limit(1);

        await recordGenerationCostEvent({
          userId: ctx.user,
          mediaId: mediaRow.id,
          usageId: reservedUsage?.id,
          provider: "modelark",
          providerRequestId: task.taskId,
          model: mediaRow.model,
          providerModel: task.providerModel || null,
          operation: "video_generation",
          usageRaw: task.usageRaw,
          fallbackContext: {
            duration: durationSeconds,
            videoResolution: task.resolution,
          },
        }).catch((err) =>
          console.error(
            "[pollMediaGeneration] failed to record video cost:",
            err,
          ),
        );

        const [updated] = await db
          .update(media)
          .set({
            status: "succeeded",
            url: uploaded.data.ufsUrl,
            key: uploaded.data.key,
            mimeType: "video/mp4",
            error: null,
            updatedAt: new Date(),
          })
          .where(and(eq(media.id, mediaRow.id), eq(media.userId, ctx.user)))
          .returning();

        const didConsume = reservedUsage
          ? await markUsageStatus(reservedUsage.id, "consumed").catch((err) => {
              console.error(
                "[pollMediaGeneration] failed to consume video usage:",
                err,
              );
              return false;
            })
          : false;

        await getPostHogClient().captureImmediate({
          distinctId: ctx.user,
          event: "video_generation_succeeded",
          properties: {
            media_id: mediaRow.id,
            model: mediaRow.model,
            task_id: task.taskId,
            provider: "modelark",
          },
        });

        pollEvent.set({
          disposition: "finalized",
          finalStatus: "succeeded",
          providerStatus: task.status,
          usageId: reservedUsage?.id ?? null,
          usageStatus: didConsume ? "consumed" : "missing",
        });
        return signMediaRow(updated ?? mediaRow);
      } catch (err) {
        pollEvent.fail(err, "finalization").set({
          disposition: "finalization_failure",
          finalStatus: "failed",
        });
        console.error("[pollMediaGeneration] finalization failed:", err);
        const message = err instanceof Error ? err.message : String(err);
        const [updated] = await db
          .update(media)
          .set({
            status: "failed",
            error: message,
            updatedAt: new Date(),
          })
          .where(and(eq(media.id, mediaRow.id), eq(media.userId, ctx.user)))
          .returning();
        await refundReservedUsage();
        return signMediaRow(updated ?? mediaRow);
      }
      } catch (error) {
        pollEvent.fail(error);
        throw error;
      } finally {
        try {
          await pollEvent.emit();
        } catch (emitError) {
          console.error(
            "[pollMediaGeneration] failed to emit poll event:",
            emitError,
          );
        }
      }
    }),
});
