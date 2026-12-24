import { useAtomRefresh } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { ensureLocalApi } from "../../localApi";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  IMAGE_PROVIDER_KEYS,
  type ImagesAccountInput,
  type ImagesAccountResult,
  type ImageProviderKey,
} from "@t3tools/contracts/images";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import { imagesEnvironment } from "~/state/images";
import { useAtomCommand } from "~/state/use-atom-command";
import { useImageModels } from "../images/useImageAssetUrl";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { useSearchableSetting } from "./settingsSearch";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const labels = {
  GEMINI_API_KEY: "Google Gemini",
  OPENAI_API_KEY: "OpenAI",
  ARK_API_KEY: "BytePlus ModelArk (Seedream)",
} satisfies Record<ImageProviderKey, string>;

export function ImageKeySettings({
  environmentId,
  readOnly,
}: {
  environmentId: EnvironmentId;
  readOnly: boolean;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const setting = useSearchableSetting();
  const { data, error } = useImageModels(environmentId);
  const refresh = useAtomRefresh(imagesEnvironment.models({ environmentId, input: {} }));
  const update = useAtomCommand(imagesEnvironment.setProviderKey, {
    reportFailure: false,
    reportDefect: false,
  });
  const [editing, setEditing] = useState<ImageProviderKey | null>(null);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  const changeAccount = useAtomCommand(imagesEnvironment.account, {
    reportFailure: false,
    reportDefect: false,
  });
  const [device, setDevice] = useState<ImagesAccountResult | null>(null);
  const [accountError, setAccountError] = useState<string | null>(null);
  async function change(action: ImagesAccountInput["action"]) {
    setAccountError(null);
    setPending(true);
    const result = await changeAccount({ environmentId, input: { action } });
    setPending(false);
    if (result._tag === "Failure") {
      const cause = squashAtomCommandFailure(result);
      setAccountError(cause instanceof Error ? cause.message : gt`Could not update your account.`);
      return;
    }
    setDevice(result.value.code ? result.value : null);
    refresh();
  }
  const hosted = data?.billing === "hosted";
  const account = data?.account;
  async function save(key: ImageProviderKey, value: string | null) {
    setPending(true);
    setFailed(false);
    const result = await update({ environmentId, input: { key, value } });
    setPending(false);
    if (result._tag === "Failure") {
      setFailed(true);
      return;
    }
    setEditing(null);
    refresh();
  }

  return (
    <SettingsSection {...setting("image-provider-keys")}>
      {data?.billing && (
        <>
          <SettingsRow
            title={gt`AI Thing account`}
            description={
              data.originChanged
                ? gt`The image service URL changed. Restore the previous URL to sign out, or use personal keys.`
                : account
                  ? gt`${{ remaining: account.remaining }} of ${{ limit: account.limit }} credits left · Resets ${{ date: formatDateTimeTimestamp(account.reset, timestampFormat) }}`
                  : data.connected
                    ? gt`Balance unavailable. Reconnect or try again.`
                    : gt`Use your web account’s credits for images and edits.`
            }
            control={
              readOnly ? null : (
                <div className="flex gap-2">
                  {data.connected && (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={pending}
                      onClick={() => refresh()}
                    >
                      <T>Refresh</T>
                    </Button>
                  )}
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={pending || data.originChanged}
                    onClick={() => void change(data.connected || device ? "disconnect" : "start")}
                  >
                    {data.connected ? gt`Sign out` : device ? gt`Cancel` : gt`Sign in to AI Thing`}
                  </Button>
                </div>
              )
            }
          />
          {device?.url && !readOnly && (
            <div className="space-y-2 px-4 py-3 text-sm">
              <p>
                <T>
                  Enter this code in your browser, then finish here to use credits across this
                  environment.
                </T>
              </p>
              <code className="select-all font-mono">{device.code}</code>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  size="xs"
                  onClick={() => void ensureLocalApi().shell.openExternal(device.url!)}
                >
                  <T>Open sign-in page</T>
                </Button>
                <Button size="xs" disabled={pending} onClick={() => void change("confirm")}>
                  <T>Finish and use credits</T>
                </Button>
              </div>
            </div>
          )}
          <SettingsRow
            title={gt`Generate using`}
            description={
              hosted
                ? gt`AI Thing credits · Prompts and references go through AI Thing. Anyone who can run agents here can spend credits.`
                : gt`Personal API keys · This environment sends requests directly to image providers.`
            }
            control={
              readOnly || (!data.connected && !hosted) ? null : (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={pending}
                  onClick={() => void change(hosted ? "personal" : "hosted")}
                >
                  {hosted ? gt`Use personal keys` : gt`Use AI Thing credits`}
                </Button>
              )
            }
          />
          {accountError && (
            <p role="alert" className="px-4 py-2 text-sm text-destructive">
              {accountError}
            </p>
          )}
        </>
      )}
      <p className="px-4 py-3 text-xs text-muted-foreground">
        <T>
          Personal keys apply across this environment. Removing a saved key restores any key
          supplied by the server.
        </T>
      </p>
      {error || failed ? (
        <p role="alert" className="px-4 py-2 text-sm text-destructive">
          {error
            ? gt`Could not load image key status.`
            : gt`Could not update the API key. Check the value and your permissions.`}
        </p>
      ) : null}
      {!data && !error ? (
        <p className="px-4 py-3">
          <T>Loading key status…</T>
        </p>
      ) : null}
      {data && !data.savedKeys ? (
        <p className="px-4 py-3">
          <T>Update AI Thing on this environment to manage image keys.</T>
        </p>
      ) : null}
      {data?.savedKeys &&
        IMAGE_PROVIDER_KEYS.map((key) => {
          const saved = data.savedKeys?.includes(key);
          const available =
            data.personalKeys?.includes(key) ??
            data.models.some((model) => model.key === key && model.available);
          return (
            <SettingsRow
              key={key}
              title={labels[key]}
              description={key}
              status={saved ? gt`Saved` : available ? gt`From environment` : gt`Not configured`}
              control={
                readOnly ? null : editing === key ? (
                  <form
                    className="flex flex-wrap items-center gap-2"
                    onSubmit={(event) => {
                      event.preventDefault();
                      const input = event.currentTarget.elements.namedItem("token");
                      if (!(input instanceof HTMLInputElement) || pending) return;
                      const value = input.value.trim();
                      input.value = "";
                      void save(key, value);
                    }}
                  >
                    <Input
                      type="password"
                      name="token"
                      aria-label={gt`${{ provider: labels[key] }} API key`}
                      autoComplete="new-password"
                      required
                      pattern="[!-~]+"
                      disabled={pending}
                    />
                    <Button type="submit" size="xs" disabled={pending}>
                      <T>Save</T>
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={pending}
                      onClick={() => {
                        setEditing(null);
                        setFailed(false);
                      }}
                    >
                      <T>Cancel</T>
                    </Button>
                  </form>
                ) : (
                  <div className="flex gap-2">
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={pending}
                      onClick={() => {
                        setEditing(key);
                        setFailed(false);
                      }}
                    >
                      {saved ? gt`Replace` : gt`Add key`}
                    </Button>
                    {saved ? (
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={pending}
                        onClick={() => void save(key, null)}
                      >
                        <T>Remove</T>
                      </Button>
                    ) : null}
                  </div>
                )
              }
            />
          );
        })}
    </SettingsSection>
  );
}
