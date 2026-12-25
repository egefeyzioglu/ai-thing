import { describe, expect, it } from "vite-plus/test";

import {
  moveThreadDetailsBlock,
  resolveThreadDetailsOrder,
  resolveThreadDetailsVisibility,
  THREAD_DETAILS_ITEMS,
} from "./threadDetailsItems";

describe("thread details items", () => {
  it.each([
    {
      legacy: true,
      items: { usage: false },
      usage: false,
      context: true,
    },
    {
      legacy: false,
      items: { usage: true, retired: false, gitActions: false },
      usage: true,
      context: false,
      repositories: false,
    },
  ])("resolves Usage and Context from overrides and the retired Labs flag: %o", (row) => {
    const visibility = resolveThreadDetailsVisibility({
      threadDetailsItems: row.items,
      threadDetailsUsageEnabled: row.legacy,
    });
    expect(visibility.usage).toBe(row.usage);
    expect(visibility.context).toBe(row.context);
    expect(visibility.servers).toBe(false);
    expect(visibility.gitActions).toBe(false);
    expect(visibility.workspace).toBe(false);
    expect(visibility.repositories).toBe(false);
  });

  it("keeps coding tools out of thread details even with saved overrides", () => {
    const visibility = resolveThreadDetailsVisibility({
      threadDetailsItems: { scripts: true, branch: true, servers: true, repositories: true },
      threadDetailsUsageEnabled: false,
    });
    expect(visibility).toMatchObject({
      scripts: true,
      openIn: true,
      branch: false,
      servers: false,
      repositories: false,
      environment: true,
    });
    expect(THREAD_DETAILS_ITEMS.map((item) => item.id)).toContain("scripts");
  });

  it("respects saved preferences to hide folder access and actions", () => {
    expect(
      resolveThreadDetailsVisibility({
        threadDetailsItems: { openIn: false, scripts: false },
        threadDetailsUsageEnabled: false,
      }),
    ).toMatchObject({ openIn: false, scripts: false });
  });

  it("orders blocks from the saved list, keeping unknown ids out and missing ones near their default neighbor", () => {
    expect(
      resolveThreadDetailsOrder({
        threadDetailsOrder: ["relationships", "retired", "environment", "branch", "relationships"],
      }),
    ).toEqual([
      "relationships",
      "tasks",
      "usage",
      "context",
      "machineLoad",
      "environment",
      "workspace",
      "openIn",
      "scripts",
      "branch",
      "git",
      "repositories",
      "servers",
      "automations",
    ]);
  });

  it("saves an order equal to the default as empty", () => {
    const order = resolveThreadDetailsOrder({ threadDetailsOrder: [] });
    const moved = moveThreadDetailsBlock(order, "usage", "environment");
    expect(moved[0]).toBe("usage");
    expect(
      moveThreadDetailsBlock(
        resolveThreadDetailsOrder({ threadDetailsOrder: moved }),
        "usage",
        "tasks",
      ),
    ).toEqual([]);
    expect(moveThreadDetailsBlock(order, "environment", "workspace").slice(0, 2)).toEqual([
      "workspace",
      "environment",
    ]);
  });
});
