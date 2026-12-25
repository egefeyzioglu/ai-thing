import { assert, it } from "@effect/vitest";
import type { ProviderReplayTranscript } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { buildRuntimeInstructions } from "@t3tools/provider-core/server/runtimeInstructions";
import { materializeReplayTranscriptRuntimeInstructions } from "./ReplayRuntimeInstructions.ts";

it("preserves recorded feedback and workspace notes across a model switch", () => {
  const driver = ProviderDriverKind.make("acpRegistry");
  const notes =
    buildRuntimeInstructions({ harness: driver, model: "second", agentFeedback: "on-request" }) +
    "\n\n<workspace_folders>\n- App: /app\n- Docs: /docs\n</workspace_folders>";
  const transcript: ProviderReplayTranscript = {
    provider: driver,
    protocol: "acp.ndjson-jsonrpc",
    version: "1",
    scenario: "switch",
    entries: [
      {
        type: "expect_outbound",
        frame: {
          kind: "request",
          method: "session/set_model",
          params: { sessionId: "thread", modelId: "second" },
        },
      },
      {
        type: "expect_outbound",
        frame: {
          kind: "request",
          method: "session/prompt",
          params: {
            sessionId: "thread",
            prompt: [
              { type: "text", text: "Read both folders" },
              { type: "text", text: notes },
            ],
          },
        },
      },
    ],
  };
  const replay = materializeReplayTranscriptRuntimeInstructions(transcript, {
    driver,
    model: "first",
  });
  assert.deepStrictEqual(replay.entries, transcript.entries);
});
