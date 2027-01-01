import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import "~/components/ChatView";
import {
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  answerRpc,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { openApp } from "../../test/openApp";

// The socket is the only fake layer.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

it.each(["chat", "settings"])(
  "retries an expired Codex sign-in directly in %s",
  async (surface) => {
    await page.viewport(1040, 720);
    const thread = { ...threadWithHistory("layout", 1), title: "Sidebar layout" };
    const codex = {
      ...CODEX_PROVIDER,
      status: "error",
      auth: { status: "unauthenticated" },
      setup: { canAuthenticate: true, canInstall: true },
    };
    using _environment = installFakeEnvironment([thread], {
      providers: [codex, CLAUDE_PROVIDER],
    });
    const message = "Sign-in timed out. Start again to get a new device code.";
    const failed = {
      instanceId: codex.instanceId,
      phase: "failed",
      flowId: "expired",
      message,
      authorizationUrl: null,
      expiresAt: null,
    };
    const waiting = {
      ...failed,
      phase: "waiting",
      flowId: "retry",
      message: null,
      interaction: {
        type: "deviceCode",
        id: "code",
        url: "https://auth.openai.com/codex/device",
        userCode: "NEW-CODE",
      },
    };
    const retry = Promise.withResolvers<typeof waiting>();
    using _auth = answerRpc(WS_METHODS.providerAuthSubscribe, () =>
      Stream.make(failed).pipe(
        Stream.concat(Stream.fromEffect(Effect.promise(() => retry.promise))),
        Stream.concat(Stream.never),
      ),
    );
    using _start = answerRpc(WS_METHODS.providerAuthStart, (input: { instanceId: string }) =>
      Effect.sync(() => {
        if (input.instanceId === codex.instanceId) retry.resolve(waiting);
        return waiting;
      }),
    );
    const path =
      surface === "chat"
        ? `/${ENVIRONMENT_ID}/${thread.id}`
        : `/settings/providers?environmentId=${ENVIRONMENT_ID}&instanceId=codex`;
    await using app = await openApp(path);
    await expect.element(page.getByText(message)).toBeVisible();
    const button = page.getByRole("button", { name: "Retry sign-in" });
    await expect.element(button).toBeInViewport();
    await button.click();
    await expect.element(page.getByText("NEW-CODE")).toBeVisible();
    expect(document.body.innerText).not.toContain(message);
    expect(app.router.state.location.pathname).toBe(path.split("?")[0]);
  },
);
