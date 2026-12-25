import type { KeybindingCommand } from "@t3tools/contracts/keybindings";

export function isMediaCommand(command: KeybindingCommand) {
  return (
    !/^(terminal|diff|editor|pullRequest)\./.test(command) &&
    command !== "composer.workspace" &&
    command !== "composer.previousWorktree" &&
    command !== "composer.branch"
  );
}
