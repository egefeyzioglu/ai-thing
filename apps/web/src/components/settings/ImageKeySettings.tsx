import { useAtomRefresh } from "@effect/atom-react";
import { IMAGE_PROVIDER_KEYS, type EnvironmentId, type ImageProviderKey } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useState } from "react";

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
      <p className="px-4 pt-3 text-xs text-muted-foreground">
        <T>
          Image tools and the Images panel use these keys across this environment. Removing a saved
          key restores any key supplied by the server environment.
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
          const available = data.models.some((model) => model.key === key && model.available);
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
