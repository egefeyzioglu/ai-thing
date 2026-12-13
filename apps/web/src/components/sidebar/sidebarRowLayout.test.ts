import { expect, it } from "vite-plus/test";
import { resolveSidebarRowLayout, storedSidebarRowLayout } from "./sidebarRowLayout";

it("keeps media project rows free of coding badges when restoring a saved layout", () => {
  const layout = resolveSidebarRowLayout({
    top: ["branch", "time"],
    middle: ["title:wrap", "pullRequest"],
    bottom: ["terminals", "issues", "environment:wide"],
  });
  expect(layout.middle.map((token) => token.id)).toEqual(["title"]);
  expect(layout.middle[0]?.form).toBe("wrap");
  expect(layout.bottom.map((token) => token.id)).toContain("environment");
  expect([...layout.top, ...layout.bottom].map((token) => token.id)).not.toEqual(
    expect.arrayContaining(["branch"]),
  );
  expect(storedSidebarRowLayout(resolveSidebarRowLayout({}))).toEqual({});
});
