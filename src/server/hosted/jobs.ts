import { createHash } from "node:crypto";
import { and, eq, gt, inArray, isNotNull, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { MONTHLY_CREDIT_LIMIT, getMonthlyUsageWindow } from "src/lib/credits";
import { db } from "src/server/db";
import {
  imageJobs as jobs,
  generationUsage as usage,
  imageDevices,
  observabilityRateLimits,
} from "src/server/db/schema";
import {
  calculateUsageRowCredits,
  createReservedUsage,
  getUsedCredits,
  lockUserUsage,
} from "src/server/usage";
import { recordGenerationCostEvent } from "src/server/generation-costs";
import {
  generateForModel,
  uploadGeneratedImage,
} from "src/server/media/generate";
import { utapi } from "src/server/uploadthing";
import { hash } from "./devices";

const ratios = ["1:1", "4:3", "3:4", "16:9", "9:16"];
const gemini = [...ratios, "2:3", "3:2", "4:5", "5:4", "21:9"];
const sizes = ["1K", "2K", "4K"];
const catalog = [
  ["gemini-2.5-flash-image", ["1K"], gemini],
  ["gemini-3.1-flash-image-preview", sizes, gemini],
  ["gemini-3-pro-image-preview", sizes, gemini],
  ["gpt-image-2", sizes, ["1:1", "3:2", "2:3"]],
  ["dola-seedream-5-0-lite", ["2K", "4K"], ratios],
  ["dola-seedream-5-0-pro", ["1K", "2K"], ratios],
] as const;

export const prices: Record<string, number> = {};
for (const [model, resolutions, aspects] of catalog) {
  for (const resolution of resolutions)
    for (const aspectRatio of aspects) {
      for (let n = 0; n <= 6; n++) {
        prices[[model, resolution, aspectRatio, n].join("/")] =
          calculateUsageRowCredits({
            model,
            resolution,
            aspectRatio,
            referenceImageCount: n,
          });
      }
    }
}

export async function account(userId: string) {
  return {
    accountId: createHash("sha256").update("image-account:" + userId).digest("hex"),
    remaining: Math.max(
      0,
      MONTHLY_CREDIT_LIMIT - (await getUsedCredits(db, userId)),
    ),
    limit: MONTHLY_CREDIT_LIMIT,
    reset: getMonthlyUsageWindow().periodEnd,
    prices,
  };
}

export const inputSchema = z
  .object({
    id: z.string().uuid(),
    prompt: z.string().trim().min(1).max(16000),
    model: z.string().max(80),
    resolution: z.string().max(4),
    aspectRatio: z.string().max(6),
    references: z
      .array(
        z
          .string()
          .regex(/^data:image\/(png|webp|jpeg);base64,[a-zA-Z0-9+/]+=*$/),
      )
      .max(6),
    credits: z.number().int().positive(),
  })
  .strict();

export class RequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
const minute = 60000;
export async function submit(
  userId: string,
  input: z.infer<typeof inputSchema>,
) {
  const { id, prompt, model, resolution, aspectRatio, references } = input;
  const credits =
    prices[[model, resolution, aspectRatio, references.length].join("/")];
  if (!credits || credits !== input.credits)
    throw new RequestError(409, "Refresh the model and price.");
  const fingerprint = hash(JSON.stringify(input));
  return db.transaction(async (tx) => {
    await lockUserUsage(tx, userId);
    const [existing] = await tx
      .select({ userId: jobs.userId, fingerprint: jobs.fingerprint })
      .from(jobs)
      .where(eq(jobs.id, id));
    if (existing) {
      if (existing.userId !== userId || existing.fingerprint !== fingerprint)
        throw new RequestError(409, "Duplicate generation ID.");
      return id;
    }
    const recent = await tx
      .select({ status: jobs.status, created: jobs.created })
      .from(jobs)
      .where(
        and(
          eq(jobs.userId, userId),
          gt(jobs.created, new Date(Date.now() - 10 * minute)),
        ),
      );
    if (
      recent.filter((j) => j.status === "queued" || j.status === "running")
        .length >= 3 ||
      recent.filter((j) => j.created.getTime() > Date.now() - minute).length >=
        10
    )
      throw new RequestError(
        429,
        "Too many image requests. Try again shortly.",
      );
    if ((await getUsedCredits(tx, userId)) + credits > MONTHLY_CREDIT_LIMIT)
      throw new RequestError(402, "Insufficient credits.");
    // Serialize the service-wide budget check with the reservation.
    await tx.execute(sql`select pg_advisory_xact_lock(34827522)`);
    const [total] = await tx
      .select({ sum: sql<number>`coalesce(sum(${usage.credits}),0)` })
      .from(jobs)
      .innerJoin(usage, eq(jobs.usageId, usage.id))
      .where(gt(jobs.created, new Date(Date.now() - 86400000)));
    const cap = Number(process.env.HOSTED_DAILY_CREDITS ?? 10000);
    if (!Number.isSafeInteger(cap) || Number(total?.sum) + credits > cap)
      throw new RequestError(429, "Hosted daily limit reached.");
    const reservation = await createReservedUsage(tx, {
      userId,
      model,
      resolution,
      aspectRatio,
      credits,
    });
    await tx.insert(jobs).values({
      id,
      userId,
      usageId: reservation.id,
      fingerprint,
      payload: { prompt, references },
    });
    return id;
  });
}

export async function finish(
  id: string,
  status: "cancelled" | "failed" | "completed",
  key?: string,
  providerModel?: string | null,
) {
  return db.transaction(async (tx) => {
    const [job] = await tx
      .update(jobs)
      .set({ status, key, providerModel, payload: null, updated: new Date() })
      .where(
        and(
          eq(jobs.id, id),
          status === "cancelled"
            ? eq(jobs.status, "queued")
            : inArray(jobs.status, ["queued", "running"]),
        ),
      )
      .returning({ usageId: jobs.usageId });
    if (!job) return false;
    const changed = await tx
      .update(usage)
      .set({
        status: status === "completed" ? "consumed" : "refunded",
        updatedAt: new Date(),
      })
      .where(and(eq(usage.id, job.usageId), eq(usage.status, "reserved")))
      .returning({ id: usage.id });
    if (!changed.length) throw new Error("Missing image reservation");
    return true;
  });
}

export async function runJob(id: string) {
  const [job] = await db
    .update(jobs)
    .set({ status: "running", updated: new Date() })
    .where(and(eq(jobs.id, id), eq(jobs.status, "queued")))
    .returning();
  if (!job) return;
  try {
    const [row] = await db
      .select()
      .from(usage)
      .where(eq(usage.id, job.usageId));
    if (!row || !job.payload) throw new Error("Missing input");
    const { prompt, references } = job.payload;
    const inline = references.map((url) => ({
      url,
      mimeType: url.slice(5, url.indexOf(";")),
    }));
    const generated = await generateForModel(
      row.model,
      job.userId,
      prompt,
      { inline },
      row.resolution ?? undefined,
      row.aspectRatio ?? undefined,
      undefined,
      AbortSignal.timeout(240000),
    );
    const { cost } = generated;
    await recordGenerationCostEvent({
      ...cost,
      userId: job.userId,
      usageId: row.id,
      model: row.model,
      fallbackContext: {
        ...cost.fallbackContext,
        resolution: row.resolution,
        aspectRatio: row.aspectRatio,
        outputImageCount: 1,
        referenceImageCount: references.length,
      },
    }).catch(() => console.error("Cost recording failed", id));
    const { key } = await uploadGeneratedImage({ mediaId: id, generated });
    if (!(await finish(id, "completed", key, cost.providerModel)))
      await utapi.deleteFiles(key);
  } catch {
    console.error("Hosted image job failed", id);
    await finish(id, "failed");
  }
}

export async function release(id: string, key: string) {
  const { success } = await utapi.deleteFiles(key);
  if (success)
    await db
      .update(jobs)
      .set({ key: null })
      .where(and(eq(jobs.id, id), eq(jobs.key, key)));
}

export async function recover() {
  await db
    .delete(observabilityRateLimits)
    .where(
      and(
        sql`${observabilityRateLimits.key} like 'image-device:%'`,
        lt(
          observabilityRateLimits.windowStartedAt,
          new Date(Date.now() - 86400000),
        ),
      ),
    );
  await db.delete(imageDevices).where(lt(imageDevices.expires, new Date()));
  const stale = await db
    .select({ id: jobs.id })
    .from(jobs)
    .where(
      and(
        inArray(jobs.status, ["running", "queued"]),
        lt(jobs.created, new Date(Date.now() - 7 * minute)),
      ),
    );
  for (const job of stale) await finish(job.id, "failed");
  const expired = await db
    .select({ id: jobs.id, key: jobs.key })
    .from(jobs)
    .where(
      and(
        isNotNull(jobs.key),
        lt(jobs.updated, new Date(Date.now() - 86400000)),
      ),
    );
  for (const job of expired) if (job.key) await release(job.id, job.key);
}

export async function statusFor(
  id: string,
  userId: string,
  action: string,
): Promise<{
  id: string;
  status: string;
  url?: string;
  providerModel?: string | null;
}> {
  const [job] = await db
    .select({
      status: jobs.status,
      key: jobs.key,
      providerModel: jobs.providerModel,
      created: jobs.created,
    })
    .from(jobs)
    .where(and(eq(jobs.id, id), eq(jobs.userId, userId)));
  if (!job) throw new RequestError(404, "Unknown generation.");
  if (action === "DELETE") {
    if (job.key) await release(id, job.key);
    else if (
      !(await finish(id, "cancelled")) &&
      (job.status === "queued" || job.status === "running")
    )
      throw new RequestError(409, "Generation already started.");
    return { id, status: "removed" };
  }
  if (
    (job.status === "running" || job.status === "queued") &&
    Date.now() - job.created.getTime() > 7 * minute
  ) {
    await finish(id, "failed");
    return statusFor(id, userId, action);
  }
  const url = job.key
    ? (await utapi.generateSignedURL(job.key, { expiresIn: "5 minutes" }))
        .ufsUrl
    : undefined;
  return { id, status: job.status, url, providerModel: job.providerModel };
}
