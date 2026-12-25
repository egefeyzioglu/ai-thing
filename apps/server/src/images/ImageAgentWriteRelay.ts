// oxlint-disable effecttsgo/node-builtin-import -- The image store and its fixtures use synchronous Node file operations.
/** Attribute completed file changes before the watcher adopts the same bytes as external edits. */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { IMAGE_STORE_DIR } from "@t3tools/contracts/images";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ImageStore } from "./ImageStore.ts";
import { isVersionable, toRel } from "./VersionStore.ts";

function agentWritesOf(event: OrchestrationV2DomainEvent) {
  if (
    event.type !== "turn-item.updated" ||
    event.payload.type !== "file_change" ||
    event.payload.status !== "completed"
  )
    return [];
  const item = event.payload;
  return item.changes?.length
    ? item.changes
        .filter((change) => change.operation !== "delete")
        .map((change) => ({ path: change.path, tool: "apply_patch" }))
    : [{ path: item.fileName, tool: "Write" }];
}

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagementService;
  const images = yield* ImageStore;

  const record = Effect.fn("ImageAgentWriteRelay.record")(
    function* (event: OrchestrationV2DomainEvent) {
      const writes = agentWritesOf(event);
      if (writes.length === 0) return;
      const cwd = yield* images.threadCwd(event.threadId);
      // Only projects that already use the image store get attributed writes;
      // otherwise an agent editing a README in a code project would create
      // `.aithing` there.
      if (!NodeFS.existsSync(NodePath.join(cwd, IMAGE_STORE_DIR))) return;
      for (const write of writes) {
        const abs = NodePath.isAbsolute(write.path)
          ? write.path
          : NodePath.resolve(cwd, write.path);
        const rel = toRel(cwd, abs);
        if (rel === null || !isVersionable(rel)) continue;
        yield* images.syncExternal(
          cwd,
          rel,
          { kind: "agent_write", tool: write.tool },
          { threadId: event.threadId },
        );
      }
    },
    Effect.ignoreCause({ log: true }),
  );

  yield* Stream.runForEach(threads.streamDomainEvents, record).pipe(
    Effect.ignoreCause({ log: true }),
    Effect.forkScoped,
  );
});

export const layer = Layer.effectDiscard(make);
