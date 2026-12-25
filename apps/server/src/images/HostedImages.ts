import {
  HostedImageAccount,
  ImagesError,
  type ImagesAccountInput,
  type ImagesAccountResult,
} from "@t3tools/contracts/images";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Secrets from "../auth/ServerSecretStore.ts";
import type { GenArgs } from "./ImageProviders.ts";
import sharp from "sharp";

const encodeBody = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const completion = Schema.fromJsonString(
  Schema.Struct({
    path: Schema.String,
    n: Schema.Int,
    sha256: Schema.String,
    created: Schema.Boolean,
  }),
);
const receipt = Schema.fromJsonString(
  Schema.Struct({ id: Schema.String, destination: Schema.String, credits: Schema.Number }),
);
const decodeReceipt = Schema.decodeEffect(receipt);
const encodeReceipt = Schema.encodeEffect(receipt);
const device = Schema.Struct({ token: Schema.String, code: Schema.String });
const job = Schema.Struct({
  status: Schema.String,
  url: Schema.optionalKey(Schema.String),
  providerModel: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
const config = Schema.Struct({
  origin: Schema.String,
  billing: Schema.Literals(["personal", "hosted"]),
  token: Schema.optionalKey(Schema.String),
  pending: Schema.optionalKey(Schema.String),
});
const error = (message: string) => new ImagesError({ message });
const offline = () =>
  error("AI Thing image service unavailable. Check your connection and try again.");
const storageError = () => error("Cannot access image account settings.");

function serviceOrigin() {
  const value = process.env.AITHING_IMAGE_ORIGIN ?? "https://ai-thing.efeyzee.dev";
  const url = URL.parse(value);
  if (
    !url ||
    (url.protocol !== "https:" &&
      !(url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname)))
  )
    return "https://ai-thing.efeyzee.dev";
  return url.origin;
}

async function fetchImageService(url: string | URL, init: RequestInit) {
  // oxlint-disable-next-line effecttsgo/global-fetch -- Reject redirects before sending a device credential and combine native abort signals.
  return fetch(url, { ...init, redirect: "error" });
}

export const make = Effect.gen(function* () {
  const secrets = yield* Secrets.ServerSecretStore;
  const lock = yield* Semaphore.make(1);
  const origin = serviceOrigin();
  const name = "images-account";
  const read: Effect.Effect<typeof config.Type, ImagesError> = Effect.gen(function* () {
    const value = yield* secrets.get(name);
    if (Option.isNone(value)) return { origin, billing: "personal" as const };
    const saved = yield* Schema.decodeEffect(Schema.fromJsonString(config))(
      Buffer.from(value.value).toString(),
    );
    return saved;
  }).pipe(Effect.mapError(storageError));
  function request(path: string, token?: string, method = "GET", body?: string) {
    return Effect.tryPromise({
      try: (signal) =>
        fetchImageService(origin + "/api/v1/" + path, {
          method,
          headers: {
            ...(token ? { Authorization: "Bearer " + token } : {}),
            "Content-Type": "application/json",
          },
          ...(body ? { body } : {}),
          redirect: "error",
          signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
        }),
      catch: offline,
    });
  }
  function json<T>(schema: Schema.Decoder<T>, response: Response) {
    if (!response.ok) {
      const reason: Record<number, string> = {
        401: "Sign in to AI Thing again.",
        402: "Insufficient AI Thing credits. Switch to personal keys in Settings → Secrets.",
        403: "Finish connecting in your browser first.",
        409: "Refresh image pricing and try again.",
        413: "Reference images are too large.",
        429: "AI Thing generation limit reached. Try again later.",
      };
      return Effect.fail(error(reason[response.status] ?? "AI Thing image service unavailable."));
    }
    return Effect.tryPromise({ try: () => response.json(), catch: offline }).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(schema)),
      Effect.mapError(offline),
    );
  }
  const balance = (token: string) =>
    request("account", token).pipe(Effect.flatMap((r) => json(HostedImageAccount, r)));
  const account = Effect.fn("HostedImages.account")(function* (
    input: ImagesAccountInput,
  ): Effect.fn.Return<ImagesAccountResult, ImagesError> {
    return yield* lock.withPermits(1)(
      Effect.gen(function* () {
        const state = yield* read;
        const save = (value: typeof config.Type) =>
          secrets.set(name, Buffer.from(JSON.stringify(value))).pipe(Effect.mapError(storageError));
        if (
          state.origin !== origin &&
          (state.token || state.pending) &&
          input.action !== "personal"
        )
          return yield* error("Restore the previous image service URL to manage this account.");
        const revoke = Effect.gen(function* () {
          const token = state.token ?? state.pending;
          if (!token) return;
          const response = yield* request("auth/revoke", token, "POST");
          if (!response.ok && response.status !== 401) return yield* offline();
        });
        switch (input.action) {
          case "start": {
            if (state.token) return yield* error("Sign out before connecting another account.");
            yield* revoke;
            const { token, code } = yield* json(
              device,
              yield* request("auth/device", undefined, "POST"),
            );
            yield* save({ origin, billing: state.billing, pending: token });
            return { url: origin + "/connect", code: code.match(/.{4}/g)?.join("-") ?? code };
          }
          case "confirm": {
            if (!state.pending) return yield* error("Start sign-in again.");
            yield* balance(state.pending);
            yield* save({ origin, billing: "hosted", token: state.pending });
            break;
          }
          case "disconnect":
            yield* revoke;
            yield* save({ origin, billing: state.billing });
            break;
          case "hosted":
            if (!state.token) return yield* error("Connect an account first.");
            yield* balance(state.token);
            yield* save({ ...state, billing: "hosted" });
            break;
          case "personal":
            yield* save({ ...state, billing: "personal" });
            break;
        }
        return {};
      }),
    );
  });
  const inFlight = new Set<string>();
  const hash = Effect.fn("HostedImages.hash")(function* (identity: string) {
    const digest = yield* Effect.tryPromise({
      try: () => crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity)),
      catch: storageError,
    });
    return Buffer.from(digest).toString("hex");
  });
  const acquire = Effect.fn("HostedImages.acquire")(function* (key: string) {
    // Keep ownership through the local version commit and acknowledgement, including interruption.
    const acquired = yield* Effect.acquireRelease(
      Effect.sync(() => {
        if (inFlight.has(key)) return false;
        inFlight.add(key);
        return true;
      }),
      (owned) =>
        Effect.sync(() => {
          if (owned) inFlight.delete(key);
        }),
    );
    if (!acquired) return yield* error("An identical hosted image is already in progress.");
  });
  // A transport retry reuses the caller's ID. Keep only the immutable local reference, never the prompt.
  const invocation = Effect.fn("HostedImages.invocation")(function* (
    accountId: string,
    root: string,
    id: string,
  ) {
    const identity = yield* encodeBody([origin, accountId, root, id]).pipe(
      Effect.mapError(storageError),
    );
    const key = "image-result-" + (yield* hash(identity));
    yield* acquire(key);
    const value = yield* secrets.get(key).pipe(Effect.mapError(storageError));
    const saved = Option.isSome(value)
      ? yield* Schema.decodeEffect(completion)(Buffer.from(value.value).toString()).pipe(
          Effect.mapError(storageError),
        )
      : undefined;
    return {
      saved,
      record: (result: typeof completion.Type) =>
        Schema.encodeEffect(completion)(result).pipe(
          Effect.flatMap((encoded) => secrets.set(key, Buffer.from(encoded))),
          Effect.mapError(storageError),
        ),
    };
  });
  const slots = yield* Semaphore.make(3);
  const generate = Effect.fn("HostedImages.generate")(function* (
    args: Omit<GenArgs, "env">,
    token: string,
    accountInfo: typeof HostedImageAccount.Type,
    scope: readonly string[],
    destination: string,
    quote?: number,
  ) {
    const { model, prompt, resolution, aspectRatio, refs } = args;
    const references: string[] = [];
    for (const ref of refs) {
      const bytes = yield* Effect.tryPromise({
        try: async () => {
          const max = Math.floor(2950000 / refs.length);
          const image = sharp(ref.bytes, { limitInputPixels: 64000000 });
          const metadata = await image.metadata();
          if (ref.bytes.length <= max && ["jpeg", "png", "webp"].includes(metadata.format))
            return "data:image/" + metadata.format + ";base64," + ref.bytes.toString("base64");
          const compressed = await image
            .rotate()
            .resize({ width: 2048, height: 2048, fit: "inside", withoutEnlargement: true })
            .webp({ quality: 85 })
            .toBuffer();
          return "data:image/webp;base64," + compressed.toString("base64");
        },
        catch: () => error("Invalid or oversized reference image."),
      });
      references.push(bytes);
    }
    // An interrupted delivery must retry the same paid job, even with no remaining credits.
    // Hash the stable request, excluding auto-generated filenames, and retain no prompt or images.
    const identity = yield* encodeBody([
      origin,
      accountInfo.accountId,
      scope,
      model,
      prompt,
      resolution,
      aspectRatio,
      references,
    ]).pipe(Effect.mapError(storageError));
    const key = "image-job-" + (yield* hash(identity));
    yield* acquire(key);
    const previous = yield* secrets.get(key).pipe(Effect.mapError(storageError));
    const pending = Option.isSome(previous)
      ? yield* decodeReceipt(Buffer.from(previous.value).toString()).pipe(
          Effect.mapError(storageError),
        )
      : undefined;
    const id = pending?.id ?? SecureRandom.uuidV4Unsafe();
    const path = "generations/" + id;
    const clear = secrets.remove(key).pipe(Effect.mapError(storageError));
    let first = pending ? yield* request(path, token) : undefined;
    let paid = pending?.credits;
    if (!first || first.status === 404) {
      const { prices, remaining } = accountInfo;
      const credits = prices[[model, resolution, aspectRatio, refs.length].join("/")];
      if (!credits || (quote !== undefined && credits !== quote))
        return yield* error(
          "Unsupported image options or changed price. Refresh models and try again.",
        );
      if (remaining < credits)
        return yield* error(
          "Insufficient AI Thing credits. Switch to personal keys in Settings → Secrets.",
        );
      paid = credits;
      const body = yield* encodeBody({
        id,
        model,
        prompt,
        resolution,
        aspectRatio,
        credits,
        references,
      }).pipe(Effect.mapError(offline));
      if (Buffer.byteLength(body) > 4200000)
        return yield* error("References are too large. Use smaller images or fewer references.");
      const encoded = yield* encodeReceipt({
        id,
        destination: pending?.destination ?? destination,
        credits,
      }).pipe(Effect.mapError(storageError));
      yield* secrets.set(key, Buffer.from(encoded)).pipe(Effect.mapError(storageError));
      const submission = yield* request("generations", token, "POST", body).pipe(
        Effect.retry({ times: 1 }),
      );
      // A retry can be rejected after the first POST committed. Only a terminal job clears a receipt.
      if (!submission.ok) {
        first = yield* request(path, token);
        if (!first.ok) return yield* json(Schema.Never, submission);
      } else {
        yield* json(Schema.Struct({ id: Schema.String }), submission);
      }
    }
    if (paid === undefined) return yield* storageError();
    for (let attempt = 0; attempt < 160; attempt++) {
      const state = yield* json(
        job,
        attempt === 0 && first && first.status !== 404
          ? first
          : yield* request(path, token).pipe(Effect.retry({ times: 2, delay: "1 second" })),
      );
      if (state.status === "queued" || state.status === "running") {
        yield* Effect.sleep("2 seconds");
        continue;
      }
      if (state.status !== "completed" || !state.url) {
        yield* clear;
        return yield* error(
          state.status === "completed"
            ? "The previous image download has expired. Run again for a new generation."
            : "Image generation failed or was cancelled.",
        );
      }
      const url = URL.parse(state.url);
      if (
        !url ||
        url.protocol !== "https:" ||
        !(
          url.hostname.endsWith(".ufs.sh") ||
          url.hostname === "ufs.sh" ||
          url.hostname === "utfs.io"
        )
      )
        return yield* offline();
      const bytes = yield* Effect.tryPromise({
        try: async (signal) => {
          const response = await fetchImageService(url, {
            redirect: "error",
            signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
          });
          if (!response.ok) throw offline();
          return Buffer.from(await response.arrayBuffer());
        },
        catch: offline,
      }).pipe(Effect.retry({ times: 2, delay: "1 second" }));
      return {
        bytes,
        credits: paid,
        destination: pending?.destination ?? destination,
        providerModel: state.providerModel ?? model,
        providerRequestId: id,
        ack: clear.pipe(Effect.andThen(request(path, token, "DELETE")), Effect.ignore),
      };
    }
    return yield* error("Image generation timed out.");
  });
  return {
    account,
    invocation,
    read: read.pipe(
      Effect.map((state) => ({
        billing: state.billing,
        token: state.origin === origin ? state.token : undefined,
        originChanged: state.origin !== origin && !!(state.token || state.pending),
      })),
    ),
    balance,
    generate: (...args: Parameters<typeof generate>) => slots.withPermits(1)(generate(...args)),
  };
});
