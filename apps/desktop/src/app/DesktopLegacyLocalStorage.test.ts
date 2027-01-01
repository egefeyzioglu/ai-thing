import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopLegacyLocalStorage from "./DesktopLegacyLocalStorage.ts";

const varint = (value: number): number[] =>
  value < 0x80 ? [value] : [(value & 0x7f) | 0x80, ...varint(value >>> 7)];
const fixed32 = (value: number) => [0, 8, 16, 24].map((shift) => (value >>> shift) & 0xff);
const lengthPrefixed = (bytes: ReadonlyArray<number>) => [...varint(bytes.length), ...bytes];
const latin1 = (text: string) => [...Buffer.from(text, "latin1")];

/** LevelDB's masked CRC-32C. */
function maskedCrc(bytes: ReadonlyArray<number>) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0x82f63b78 : crc >>> 1;
  }
  crc = (crc ^ 0xffffffff) >>> 0;
  return (((crc >>> 15) | (crc << 17)) + 0xa282ead8) >>> 0;
}

/** One full record of a LevelDB log or MANIFEST file. */
const logRecord = (payload: ReadonlyArray<number>) =>
  Uint8Array.from([
    ...fixed32(maskedCrc([1, ...payload])),
    payload.length & 0xff,
    payload.length >>> 8,
    1,
    ...payload,
  ]);

/** Writes the Local Storage database Chromium leaves behind for `items`, keyed by origin. */
const writeLocalStorage = Effect.fn("test.writeLocalStorage")(function* (
  profile: string,
  items: Readonly<Record<string, Readonly<Record<string, string>>>>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = path.join(profile, "Local Storage", "leveldb");
  const entries = Object.entries(items).flatMap(([origin, values]) =>
    Object.entries(values).map(([key, value]) => [
      1,
      ...lengthPrefixed([...latin1(`_${origin}\u0000`), 1, ...latin1(key)]),
      ...lengthPrefixed([1, ...latin1(value)]),
    ]),
  );
  yield* fs.makeDirectory(directory, { recursive: true });
  yield* fs.writeFileString(path.join(directory, "CURRENT"), "MANIFEST-000001\n");
  // Log number 3, next file 4, last sequence 0.
  yield* fs.writeFile(path.join(directory, "MANIFEST-000001"), logRecord([2, 3, 3, 4, 4, 0]));
  yield* fs.writeFile(
    path.join(directory, "000003.log"),
    logRecord([...fixed32(1), ...fixed32(0), ...fixed32(entries.length), ...entries.flat()]),
  );
});

/** One app launch: what the preload is handed, and its report that the merge finished. */
const launch = Effect.fn("test.launch")(function* (userData: string) {
  return yield* Effect.gen(function* () {
    const legacy = yield* DesktopLegacyLocalStorage.DesktopLegacyLocalStorage;
    yield* legacy.load(userData);
    const items = Option.getOrNull(yield* legacy.take);
    if (items !== null) yield* legacy.complete;
    return items;
  }).pipe(
    Effect.provide(
      DesktopLegacyLocalStorage.layer.pipe(
        Layer.provide(
          Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
            isDevelopment: false,
          } as DesktopEnvironment.DesktopEnvironment["Service"]),
        ),
      ),
    ),
  );
});

it.layer(NodeServices.layer)("DesktopLegacyLocalStorage", (it) => {
  const setup = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const appData = yield* fs.makeTempDirectoryScoped();
    return {
      appData,
      userData: path.join(appData, "ai-thing-v2"),
    };
  });

  describe("load", () => {
    it.effect("imports what this profile saved under the t3code scheme, once", () =>
      Effect.gen(function* () {
        const { userData } = yield* setup;
        yield* writeLocalStorage(userData, {
          "t3code://app": { "t3code:theme": "dark" },
          "https://example.com": { "t3code:theme": "other" },
        });
        assert.deepEqual(yield* launch(userData), { "t3code:theme": "dark" });
        assert.isNull(yield* launch(userData));
      }),
    );

    it.effect("never reads T3 Code's profiles", () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const { appData, userData } = yield* setup;
        yield* writeLocalStorage(userData, { "aithing://app": { "t3code:theme": "dark" } });
        for (const profile of ["t3code", "t3code-v2", "T3 Code (Alpha)"]) {
          yield* writeLocalStorage(path.join(appData, profile), {
            "t3code://app": { "t3code:theme": "light" },
          });
        }
        assert.isNull(yield* launch(userData));
      }),
    );

    it.effect("retries on the next launch when the database cannot be read", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { userData } = yield* setup;
        yield* writeLocalStorage(userData, { "t3code://app": { "t3code:theme": "dark" } });
        const current = path.join(userData, "Local Storage", "leveldb", "CURRENT");
        yield* fs.writeFileString(current, "");
        assert.isNull(yield* launch(userData));
        yield* fs.writeFileString(current, "MANIFEST-000001\n");
        assert.deepEqual(yield* launch(userData), { "t3code:theme": "dark" });
      }),
    );
  });
});
