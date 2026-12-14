import { assert, it } from "@effect/vitest";
import { buildTriageSeedPrompt, TRIAGE_PLAYBOOK } from "./triagePrompt.ts";

it("includes the bundled playbook and machine context for a CLI triage session", () => {
  const prompt = buildTriageSeedPrompt({
    contextFilePath: "/tmp/triage context.md",
    entry: { kind: "cli", cliVersion: "1.0", launchedAs: "t3" },
  });
  assert.include(prompt, "/tmp/triage context.md");
  assert.include(prompt, "asking the user what went wrong");
  assert.isTrue(prompt.endsWith(TRIAGE_PLAYBOOK));
});
