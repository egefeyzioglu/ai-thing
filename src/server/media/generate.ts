import { TRPCError } from "@trpc/server";
import { and, eq, inArray } from "drizzle-orm";
import { extensionFor } from "src/lib/utils";

import { env } from "src/env";
import { db } from "src/server/db";
import {
  referenceImages,
  type ReferenceImage,
  type GenerationCostEventOperation,
} from "src/server/db/schema";
import {
  generateSeedreamImage,
  resolveSeedreamSize,
  type SeedreamSlug,
} from "src/server/media/seedream";
import { prepareSeedreamReferenceImage } from "src/server/media/seedream-reference";
import { signUploadThingUrl, utapi, UTFile } from "src/server/uploadthing";
type ResponsesApiOutputItem = {
  id?: string;
  type: string;
  result?: string;
  status?: string;
  usage?: unknown;
  [key: string]: unknown;
};

type ResponsesApiResponse = {
  id?: string;
  model?: string;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    total_tokens?: number;
    input_tokens_details?: {
      cached_tokens?: number;
    };
    output_tokens_details?: {
      reasoning_tokens?: number;
    };
  };
  output?: ResponsesApiOutputItem[];
  error?: { message?: string };
};

type OpenAIImagesApiResponse = {
  id?: string;
  created?: number;
  model?: string;
  usage?: {
    input_tokens?: number;
    input_tokens_details?: {
      image_tokens?: number;
      text_tokens?: number;
    };
    output_tokens?: number;
    total_tokens?: number;
  };
  data?: { b64_json?: string }[];
  error?: { message?: string };
};

type GeminiInlineData = {
  mimeType?: string;
  data?: string;
};

type GeminiPart = {
  text?: string;
  inlineData?: GeminiInlineData;
  inline_data?: GeminiInlineData;
};

type GeminiModalityTokenCount = {
  modality?: string;
  tokenCount?: number;
};

type GeminiUsageMetadata = {
  promptTokenCount?: number;
  cachedContentTokenCount?: number;
  candidatesTokenCount?: number;
  toolUsePromptTokenCount?: number;
  thoughtsTokenCount?: number;
  totalTokenCount?: number;
  promptTokensDetails?: GeminiModalityTokenCount[];
  cacheTokensDetails?: GeminiModalityTokenCount[];
  candidatesTokensDetails?: GeminiModalityTokenCount[];
  toolUsePromptTokensDetails?: GeminiModalityTokenCount[];
  serviceTier?: string;
};

type GeminiResponse = {
  responseId?: string;
  modelVersion?: string;
  candidates?: { content?: { parts?: GeminiPart[] } }[];
  usageMetadata?: GeminiUsageMetadata;
  error?: { message?: string };
};

type GeneratedImage = {
  base64: string;
  mimeType: string;
  cost: {
    provider: "openai" | "gemini" | "modelark";
    providerRequestId?: string | null;
    providerModel?: string | null;
    operation: GenerationCostEventOperation;
    usageRaw: unknown;
    fallbackContext?: GenerationCostFallbackContext;
  };
};

type GenerationCostFallbackContext = {
  resolution?: string | null;
  aspectRatio?: string | null;
  outputImageCount?: number;
  referenceImageCount?: number;
  size?: string | null;
  quality?: string | null;
  background?: string | null;
  negativePrompt?: string | null;
  seed?: string | null;
  thinking?: string | null;
};

function advancedCostContext(
  advanced?: AdvancedSettings,
): Pick<
  GenerationCostFallbackContext,
  "quality" | "background" | "negativePrompt" | "seed" | "thinking"
> {
  return {
    quality: advanced?.quality ?? "auto",
    background: advanced?.background ?? "auto",
    negativePrompt: advanced?.negativePrompt ?? null,
    seed: advanced?.seed ?? null,
    thinking: advanced?.thinking ?? "auto",
  };
}

const OPENAI_IMAGE_MAX_EDGE = 3840;
const OPENAI_IMAGE_MIN_PIXELS = 655_360;
const OPENAI_IMAGE_MAX_PIXELS = 8_294_400;

function parseResolutionPreset(resolution?: string): number | undefined {
  switch (resolution) {
    case "512":
      return 512;
    case "1024":
    case "1K":
      return 1024;
    case "2048":
    case "2K":
      return 2048;
    case "4096":
    case "4K":
      return 4096;
    default:
      return undefined;
  }
}

function resolveImageSize(
  resolution?: string,
  aspectRatio?: string,
): string | undefined {
  const parsedResolution = parseResolutionPreset(resolution);
  if (parsedResolution === undefined) {
    return undefined;
  }

  const [rawWidth, rawHeight] = aspectRatio?.split(":") ?? [];
  const parsedWidthRatio = Number(rawWidth);
  const parsedHeightRatio = Number(rawHeight);
  const widthRatio =
    Number.isFinite(parsedWidthRatio) && parsedWidthRatio > 0
      ? parsedWidthRatio
      : 1;
  const heightRatio =
    Number.isFinite(parsedHeightRatio) && parsedHeightRatio > 0
      ? parsedHeightRatio
      : 1;
  const targetScale = parsedResolution / Math.min(widthRatio, heightRatio);
  let width = widthRatio * targetScale;
  let height = heightRatio * targetScale;

  if (Math.max(width, height) > OPENAI_IMAGE_MAX_EDGE) {
    const edgeScale = OPENAI_IMAGE_MAX_EDGE / Math.max(width, height);
    width *= edgeScale;
    height *= edgeScale;
  }

  let pixels = width * height;
  if (pixels > OPENAI_IMAGE_MAX_PIXELS) {
    const pixelScale = Math.sqrt(OPENAI_IMAGE_MAX_PIXELS / pixels);
    width *= pixelScale;
    height *= pixelScale;
  }

  width &= 0xfffffff0;
  height &= 0xfffffff0;

  if (width < 16 || height < 16) {
    console.error("[resolveImageSize] Computed dimensions are too small", {
      resolution,
      aspectRatio,
      width,
      height,
    });
    return undefined;
  }

  pixels = width * height;
  if (pixels < OPENAI_IMAGE_MIN_PIXELS || pixels > OPENAI_IMAGE_MAX_PIXELS) {
    console.error(
      "[resolveImageSize] Computed dimensions violate pixel constraints",
      {
        resolution,
        aspectRatio,
        width,
        height,
        pixels,
      },
    );
    return undefined;
  }

  return `${width}x${height}`;
}

// Gemini-allowed aspect ratios
const GEMINI_ALLOWED_ASPECT_RATIOS = new Set([
  "1:1",
  "1:4",
  "4:1",
  "1:8",
  "8:1",
  "2:3",
  "3:2",
  "3:4",
  "4:3",
  "4:5",
  "5:4",
  "9:16",
  "16:9",
  "21:9",
]);

export async function signMediaRow<T extends { url: string | null }>(
  row: T,
): Promise<T> {
  return {
    ...row,
    url: row.url ? await signUploadThingUrl(row.url) : row.url,
  };
}

export async function loadOwnedReferenceImages(
  userId: string,
  referenceImageIds?: string[],
): Promise<ReferenceImage[]> {
  const dedupedIds = Array.from(new Set(referenceImageIds ?? []));
  if (dedupedIds.length === 0) return [];

  const ownedReferenceImages = await db
    .select()
    .from(referenceImages)
    .where(
      and(
        eq(referenceImages.userId, userId),
        inArray(referenceImages.id, dedupedIds),
      ),
    );

  if (ownedReferenceImages.length !== dedupedIds.length) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "One or more reference images do not belong to the current user",
    });
  }

  return Promise.all(ownedReferenceImages.map((image) => signMediaRow(image)));
}

type InlineImage = { url: string; mimeType: string };
type References = string[] | { inline: InlineImage[] };
function resolveReferences(userId: string, refs?: References) {
  return refs && "inline" in refs
    ? refs.inline
    : loadOwnedReferenceImages(userId, refs);
}

async function generateImageOpenAIResponses(
  userId: string,
  prompt: string,
  referenceImageIds?: References,
  resolution?: string,
  aspectRatio?: string,
  advanced?: AdvancedSettings,
  signal?: AbortSignal,
): Promise<GeneratedImage> {
  const ownedReferenceImages = await resolveReferences(
    userId,
    referenceImageIds,
  );
  const modelInputs = [
    {
      type: "input_text",
      text: `Generate an image for the following user prompt: ${prompt}`,
    },
    ...ownedReferenceImages.map((image) => ({
      type: "input_image",
      image_url: image.url,
    })),
  ];
  const size = resolveImageSize(resolution, aspectRatio) ?? "auto";

  const imageTool: Record<string, unknown> = {
    type: "image_generation",
    size,
    output_format: "png",
  };
  if (advanced?.quality) imageTool.quality = advanced.quality;
  if (advanced?.background) imageTool.background = advanced.background;

  const body = JSON.stringify({
    model: "gpt-5.4-mini",
    input: [
      {
        role: "user",
        content: [...modelInputs],
      },
    ],
    tools: [imageTool],
  });

  const res = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${env.OPENAI_API_KEY}`,
    },
    // TODO: Make this typesafe
    body: body,
    signal,
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`OpenAI API error (${res.status}): ${text}`);
  }

  const data = (await res.json()) as ResponsesApiResponse;

  const imageCall = data.output?.find(
    (item) => item.type === "image_generation_call" && item.result,
  );

  if (!imageCall?.result) {
    throw new Error("OpenAI response did not contain an image");
  }

  return {
    base64: imageCall.result,
    mimeType: "image/png",
    cost: {
      provider: "openai",
      providerRequestId: data.id ?? imageCall.id ?? null,
      providerModel: data.model ?? "gpt-5.4-mini",
      operation: "responses_image_generation",
      usageRaw: {
        responseUsage: data.usage ?? null,
        imageGenerationCallUsage: imageCall.usage ?? null,
      },
      fallbackContext: {
        size,
        ...advancedCostContext(advanced),
      },
    },
  };
}

const OPENAI_IMAGES_PROVIDER_MODEL = {
  "gpt-image-2": "gpt-image-2-2026-04-21",
  "gpt-image-2.5-flare": "gpt-image-2.5-flare-2026-09-08",
  "gpt-image-2.5-sunburst": "gpt-image-2.5-sunburst-2026-09-08",
} as const;

type OpenAIImagesModelSlug = keyof typeof OPENAI_IMAGES_PROVIDER_MODEL;
type OpenAIImagesProviderModel =
  (typeof OPENAI_IMAGES_PROVIDER_MODEL)[OpenAIImagesModelSlug];

export function requestedOpenAIImagesProviderModel(model: string) {
  return model in OPENAI_IMAGES_PROVIDER_MODEL
    ? OPENAI_IMAGES_PROVIDER_MODEL[model as OpenAIImagesModelSlug]
    : undefined;
}

async function generateImageGptImage2Generations(
  prompt: string,
  model: OpenAIImagesProviderModel,
  size: string,
  advanced?: AdvancedSettings,
  signal?: AbortSignal,
): Promise<GeneratedImage | undefined> {
  const body = JSON.stringify({
    model,
    prompt,
    size,
    output_format: "png",
    ...(advanced?.quality && { quality: advanced.quality }),
    ...(advanced?.background && { background: advanced.background }),
  });
  const res = await fetch("https://api.openai.com/v1/images/generations", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${env.OPENAI_API_KEY}`,
    },
    body,
    signal,
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`OpenAI Images API error (${res.status}): ${text}`);
  }

  const data = (await res.json()) as OpenAIImagesApiResponse;
  const imageBase64 = data.data?.[0]?.b64_json;

  if (!imageBase64) {
    return undefined;
  }

  return {
    base64: imageBase64,
    mimeType: "image/png",
    cost: {
      provider: "openai",
      providerRequestId: data.id ?? null,
      providerModel: data.model ?? model,
      operation: "image_generation",
      usageRaw: data.usage ?? null,
      fallbackContext: {
        size,
        ...advancedCostContext(advanced),
      },
    },
  };
}

async function generateImageGptImage2Edits(
  prompt: string,
  model: OpenAIImagesProviderModel,
  size: string,
  referenceImages: Pick<ReferenceImage, "url">[],
  advanced?: AdvancedSettings,
  signal?: AbortSignal,
): Promise<GeneratedImage | undefined> {
  const body = JSON.stringify({
    model,
    prompt,
    images: referenceImages.map((image) => ({
      image_url: image.url,
    })),
    size,
    output_format: "png",
    ...(advanced?.quality && { quality: advanced.quality }),
    ...(advanced?.background && { background: advanced.background }),
  });
  const res = await fetch("https://api.openai.com/v1/images/edits", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${env.OPENAI_API_KEY}`,
    },
    body,
    signal,
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`OpenAI Images API error (${res.status}): ${text}`);
  }

  const data = (await res.json()) as OpenAIImagesApiResponse;
  const imageBase64 = data.data?.[0]?.b64_json;

  if (!imageBase64) {
    return undefined;
  }

  return {
    base64: imageBase64,
    mimeType: "image/png",
    cost: {
      provider: "openai",
      providerRequestId: data.id ?? null,
      providerModel: data.model ?? model,
      operation: "image_edit",
      usageRaw: data.usage ?? null,
      fallbackContext: {
        size,
        ...advancedCostContext(advanced),
      },
    },
  };
}

async function generateImageGptImage2(
  model: OpenAIImagesModelSlug,
  userId: string,
  prompt: string,
  referenceImageIds?: References,
  resolution?: string,
  aspectRatio?: string,
  advanced?: AdvancedSettings,
  signal?: AbortSignal,
): Promise<GeneratedImage> {
  const ownedReferenceImages = await resolveReferences(
    userId,
    referenceImageIds,
  );
  const size = resolveImageSize(resolution, aspectRatio) ?? "auto";

  const providerModel = OPENAI_IMAGES_PROVIDER_MODEL[model];
  const image = await (ownedReferenceImages.length > 0
    ? generateImageGptImage2Edits(
        prompt,
        providerModel,
        size,
        ownedReferenceImages,
        advanced,
        signal,
      )
    : generateImageGptImage2Generations(
        prompt,
        providerModel,
        size,
        advanced,
        signal,
      ));

  if (!image) {
    throw new Error("OpenAI Images API response did not contain an image");
  }

  return image;
}

async function generateImageGeminiModel(
  model: [
    "gemini-2.5-flash-image",
    "gemini-3.1-flash-image-preview",
    "gemini-3-pro-image-preview",
  ][number],
  userId: string,
  prompt: string,
  referenceImageIds?: References,
  resolution?: string,
  aspectRatio?: string,
  advanced?: AdvancedSettings,
  signal?: AbortSignal,
): Promise<GeneratedImage> {
  const ownedReferenceImages = await resolveReferences(
    userId,
    referenceImageIds,
  );
  const referenceImageInputs = (
    await Promise.all(
      ownedReferenceImages.map(async (image) => {
        if (!image?.url) return undefined;
        const imageBytes = await (await fetch(image.url, { signal })).bytes();
        return {
          b64: Buffer.from(imageBytes).toString("base64"),
          mimeType: image.mimeType,
        };
      }),
    )
  ).filter((x): x is { b64: string; mimeType: string } => x !== undefined);
  const negativePrompt = advanced?.negativePrompt?.trim();
  const promptWithNegatives = negativePrompt
    ? `${prompt}\n\nAvoid the following in the image: ${negativePrompt}`
    : prompt;
  const modelInputs = [
    ...referenceImageInputs.map((image) => ({
      inline_data: {
        mime_type: image.mimeType,
        data: image.b64,
      },
    })),
    {
      text:
        "Generate an image based on the following user input:" +
        promptWithNegatives,
    },
  ];
  // Map resolution to Gemini imageSize
  let imageSize: string | undefined;
  const parsedResolution = parseResolutionPreset(resolution);
  if (parsedResolution) {
    if (parsedResolution <= 512) imageSize = "512";
    else if (parsedResolution <= 1024) imageSize = "1K";
    else if (parsedResolution <= 2048) imageSize = "2K";
    else imageSize = "4K";
  }

  // Validate aspectRatio against Gemini's whitelist
  if (aspectRatio && !GEMINI_ALLOWED_ASPECT_RATIOS.has(aspectRatio)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `Invalid aspect ratio "${aspectRatio}". Allowed values: ${[...GEMINI_ALLOWED_ASPECT_RATIOS].join(", ")}`,
    });
  }

  const requestBody: Record<string, unknown> = {
    contents: [{ parts: [...modelInputs] }],
  };

  const parsedSeed =
    advanced?.seed && /^\d+$/.test(advanced.seed)
      ? Number(advanced.seed)
      : undefined;
  const isGemini3 = model.startsWith("gemini-3");
  let thinkingConfig: Record<string, unknown> | undefined;
  if (isGemini3 && advanced?.thinking && advanced.thinking !== "auto") {
    if (advanced.thinking === "off") {
      thinkingConfig = { thinkingBudget: 0 };
    } else {
      thinkingConfig = { thinkingLevel: advanced.thinking };
    }
  }

  requestBody.generationConfig = {
    responseModalities: ["IMAGE"],
    ...((imageSize != null || aspectRatio != null) && {
      imageConfig: {
        ...(imageSize && { imageSize }),
        ...(aspectRatio && { aspectRatio }),
      },
    }),
    ...(parsedSeed !== undefined && { seed: parsedSeed }),
    ...(thinkingConfig && { thinkingConfig }),
  };

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${env.GEMINI_API_KEY}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(requestBody),
      signal,
    },
  );

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Gemini API error (${res.status}): ${text}`);
  }

  const data = (await res.json()) as GeminiResponse;

  const parts = data.candidates?.[0]?.content?.parts ?? [];
  const inline = parts
    .map((p) => p.inlineData ?? p.inline_data)
    .find((d): d is GeminiInlineData => !!d?.data);

  if (!inline?.data) {
    throw new Error("Gemini response did not contain an image");
  }

  return {
    base64: inline.data,
    mimeType: inline.mimeType ?? "image/png",
    cost: {
      provider: "gemini",
      providerRequestId: data.responseId ?? null,
      providerModel: data.modelVersion ?? model,
      operation: "image_generation",
      usageRaw: data.usageMetadata ?? null,
      fallbackContext: advancedCostContext(advanced),
    },
  };
}

async function generateImageSeedream(
  model: SeedreamSlug,
  userId: string,
  prompt: string,
  referenceImageIds?: References,
  resolution?: string,
  aspectRatio?: string,
  signal?: AbortSignal,
): Promise<GeneratedImage> {
  const ownedReferenceImages = await resolveReferences(
    userId,
    referenceImageIds,
  );
  const preparedReferenceImages = await Promise.all(
    ownedReferenceImages.map((image) =>
      "id" in image
        ? prepareSeedreamReferenceImage({ image, userId, signal })
        : Promise.resolve(image),
    ),
  );
  const imageUrls = preparedReferenceImages.map((image) => image.url);
  const size = resolveSeedreamSize(model, resolution, aspectRatio);
  const generated = await generateSeedreamImage({
    slug: model,
    prompt,
    imageUrls,
    size,
    signal,
  });

  return {
    base64: generated.base64,
    mimeType: generated.mimeType,
    cost: {
      provider: "modelark",
      providerRequestId: generated.providerRequestId,
      providerModel: generated.providerModel,
      operation: imageUrls.length > 0 ? "image_edit" : "image_generation",
      usageRaw: generated.usageRaw,
      fallbackContext: { size, referenceImageCount: imageUrls.length },
    },
  };
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const buf = Buffer.from(b64, "base64");
  const out = new Uint8Array(new ArrayBuffer(buf.byteLength));
  out.set(buf);
  return out;
}

export async function uploadGeneratedImage(args: {
  mediaId: string;
  generated: GeneratedImage;
}): Promise<{ url: string; key: string }> {
  const ext = extensionFor(args.generated.mimeType);
  const file = new UTFile(
    [base64ToBytes(args.generated.base64)],
    `${args.mediaId}.${ext}`,
    { type: args.generated.mimeType },
  );

  const uploaded = await utapi.uploadFiles(file, { acl: "private" });

  if (uploaded.error || !uploaded.data) {
    throw new Error(
      `UploadThing upload failed: ${uploaded.error?.message ?? "unknown error"}`,
    );
  }

  return { url: uploaded.data.ufsUrl, key: uploaded.data.key };
}

type AdvancedSettings = {
  quality?: string | null;
  background?: string | null;
  negativePrompt?: string | null;
  seed?: string | null;
  thinking?: string | null;
};

export async function generateForModel(
  model: string,
  userId: string,
  prompt: string,
  referenceImageIds?: References,
  resolution?: string,
  aspectRatio?: string,
  advanced?: AdvancedSettings,
  signal?: AbortSignal,
): Promise<GeneratedImage> {
  switch (model) {
    case "gpt-image-2":
    case "gpt-image-2.5-flare":
    case "gpt-image-2.5-sunburst":
      return generateImageGptImage2(
        model,
        userId,
        prompt,
        referenceImageIds,
        resolution,
        aspectRatio,
        advanced,
        signal,
      );
    case "gpt-5.4-mini":
      return generateImageOpenAIResponses(
        userId,
        prompt,
        referenceImageIds,
        resolution,
        aspectRatio,
        advanced,
        signal,
      );
    case "gemini-2.5-flash-image":
    case "gemini-3.1-flash-image-preview":
    case "gemini-3-pro-image-preview":
      return generateImageGeminiModel(
        model,
        userId,
        prompt,
        referenceImageIds,
        resolution,
        aspectRatio,
        advanced,
        signal,
      );
    case "dola-seedream-5-0-lite":
    case "dola-seedream-5-0-pro":
      return generateImageSeedream(
        model,
        userId,
        prompt,
        referenceImageIds,
        resolution,
        aspectRatio,
        signal,
      );
    default:
      throw new Error(`Unsupported model: ${model}`);
  }
}
