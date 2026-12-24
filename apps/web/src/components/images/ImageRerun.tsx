import * as SecureRandom from "effect/crypto/SecureRandom";
import { useAtomRefresh } from "@effect/atom-react";
import { useGT, T } from "gt-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ImageModelInfo, ImageResolution, ImageVersion } from "@t3tools/contracts/images";
import { Play } from "lucide-react";
import { useRef, useState } from "react";

import { imagesEnvironment } from "~/state/images";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Spinner } from "~/components/ui/spinner";
import { Textarea } from "~/components/ui/textarea";

import { closestAspectRatio, useImageModels } from "./useImageAssetUrl";

const RESOLUTIONS: ReadonlyArray<ImageResolution> = ["1K", "2K", "4K"];
const isResolution = (value: string | undefined): value is ImageResolution =>
  value !== undefined && (RESOLUTIONS as ReadonlyArray<string>).includes(value);

function defaultModel(models: ReadonlyArray<ImageModelInfo>, preferred: string | undefined) {
  return (
    models.find((model) => model.id === preferred && model.available) ??
    models.find((model) => model.isDefault && model.available) ??
    models.find((model) => model.available) ??
    models[0]
  );
}

export interface ImageRerunProps {
  environmentId: EnvironmentId;
  cwd: string;
  threadId: string | null;
  path: string;
  /** The version whose prompt and settings seed the form. */
  version: ImageVersion | null;
  width: number | undefined;
  height: number | undefined;
}

/** Manual regeneration from the inspected version, no agent involved. Key it on the version so the form reseeds. */
export function ImageRerun({
  environmentId,
  cwd,
  threadId,
  path,
  version,
  width,
  height,
}: ImageRerunProps) {
  const gt = useGT();
  const models = useImageModels(environmentId);
  const list = models.data?.models ?? [];
  const generate = useAtomCommand(imagesEnvironment.generate, {
    reportFailure: false,
  });

  const seedKey = version ? `${path}@${version.n}` : path;
  const [prompt, setPrompt] = useState(version?.source.prompt ?? "");
  const [modelId, setModelId] = useState<string | null>(null);
  const [aspectRatio, setAspectRatio] = useState<string | null>(null);
  const [resolution, setResolution] = useState<ImageResolution | null>(null);
  const [overwrite, setOverwrite] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const model = modelId
    ? list.find((entry) => entry.id === modelId)
    : defaultModel(list, version?.source.model);
  const aspectOptions = model?.aspectRatios ?? [];
  const effectiveAspect =
    aspectRatio && aspectOptions.includes(aspectRatio)
      ? aspectRatio
      : version?.source.aspectRatio && aspectOptions.includes(version.source.aspectRatio)
        ? version.source.aspectRatio
        : closestAspectRatio(aspectOptions, width ?? version?.width, height ?? version?.height);
  const resolutionOptions = model?.resolutions ?? [];
  const effectiveResolution =
    resolution && resolutionOptions.includes(resolution)
      ? resolution
      : isResolution(version?.source.resolution) &&
          resolutionOptions.includes(version.source.resolution)
        ? version.source.resolution
        : resolutionOptions[0];
  const costHint =
    model && effectiveResolution !== undefined
      ? model.estimatedCostUsd[effectiveResolution]
      : undefined;

  const refresh = useAtomRefresh(imagesEnvironment.models({ environmentId, input: {} }));
  const billing = models.data?.billing;
  const account = models.data?.account;
  const hosted = billing === "hosted";
  const credits = hosted
    ? account?.prices[[model?.id, effectiveResolution, effectiveAspect, 1].join("/")]
    : undefined;
  const retry = useRef<{ key: string; id: string } | null>(null);
  const run = async () => {
    if (!model || prompt.trim().length === 0 || running) return;
    setRunning(true);
    setError(null);
    setDone(null);
    const key = JSON.stringify([
      environmentId,
      cwd,
      threadId,
      seedKey,
      prompt.trim(),
      model.id,
      effectiveAspect,
      effectiveResolution,
      overwrite,
      billing,
      account?.accountId,
    ]);
    if (retry.current?.key !== key) retry.current = { key, id: SecureRandom.uuidV4Unsafe() };
    const result = await generate({
      environmentId,
      input: {
        cwd,
        invocationId: retry.current.id,
        ...(billing ? { billing } : {}),
        ...(credits !== undefined ? { quotedCredits: credits } : {}),
        prompt: prompt.trim(),
        model: model.id,
        references: [seedKey],
        ...(threadId ? { threadId: ThreadId.make(threadId) } : {}),
        ...(effectiveAspect ? { aspectRatio: effectiveAspect } : {}),
        ...(effectiveResolution ? { resolution: effectiveResolution } : {}),
        ...(overwrite ? { output: path } : {}),
      },
    });
    setRunning(false);
    refresh();
    if (result._tag === "Failure") {
      const cause = squashAtomCommandFailure(result);
      setError(cause instanceof Error ? cause.message : gt`Generation failed.`);
      return;
    }
    retry.current = null;
    setDone(`${result.value.path}@${result.value.version.n}`);
  };

  return (
    <div className="flex flex-col gap-2.5 px-3 pb-3 text-xs">
      <Textarea
        value={prompt}
        onChange={(event) => setPrompt(event.target.value)}
        placeholder={gt`Prompt`}
        rows={4}
        aria-label={gt`Prompt`}
      />
      <div className="grid grid-cols-[72px_1fr] items-center gap-x-2 gap-y-2">
        <span className="text-muted-foreground">
          <T>Model</T>
        </span>
        {models.loading && list.length === 0 ? (
          <Spinner size="xs" tone="muted" />
        ) : (
          <Select
            value={model?.id ?? ""}
            onValueChange={(value) => {
              if (typeof value === "string") {
                setModelId(value);
                setAspectRatio(null);
                setResolution(null);
              }
            }}
          >
            <SelectTrigger size="compact" aria-label={gt`Model`}>
              <SelectValue>{model ? model.id : gt`No model`}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {list.map((entry) => (
                <SelectItem key={entry.id} value={entry.id} disabled={!entry.available}>
                  <span className="flex flex-col">
                    <span>{entry.id}</span>
                    <span className="text-3xs text-muted-foreground">
                      {entry.available
                        ? entry.provider
                        : hosted
                          ? gt`Unavailable`
                          : gt`Set ${{ value1: entry.key }}`}
                    </span>
                  </span>
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        )}
        {model && !model.available ? (
          <>
            <span />
            <span className="text-2xs text-warning-foreground">
              {gt`Sign in or configure personal keys in Settings → Secrets.`}
            </span>
          </>
        ) : null}
        <span className="text-muted-foreground">
          <T>Aspect</T>
        </span>
        <Select
          value={effectiveAspect ?? ""}
          onValueChange={(value) => {
            if (typeof value === "string") setAspectRatio(value);
          }}
          disabled={aspectOptions.length === 0}
        >
          <SelectTrigger size="compact" aria-label={gt`Aspect ratio`}>
            <SelectValue>{effectiveAspect ?? "–"}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {aspectOptions.map((option) => (
              <SelectItem key={option} value={option}>
                {option}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        <span className="text-muted-foreground">
          <T>Resolution</T>
        </span>
        <Select
          value={effectiveResolution ?? ""}
          onValueChange={(value) => {
            if (isResolution(typeof value === "string" ? value : undefined))
              setResolution(value as ImageResolution);
          }}
          disabled={resolutionOptions.length === 0}
        >
          <SelectTrigger size="compact" aria-label={gt`Resolution`}>
            <SelectValue>{effectiveResolution ?? "–"}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {resolutionOptions.map((option) => (
              <SelectItem key={option} value={option}>
                {option}
                {model?.estimatedCostUsd[option] !== undefined
                  ? ` · ~$${model.estimatedCostUsd[option]?.toFixed(2)}`
                  : ""}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
      <label className="flex cursor-pointer items-center gap-2">
        <Checkbox
          checked={overwrite}
          onCheckedChange={(checked) => setOverwrite(checked === true)}
        />
        <T>Overwrite this file as next version</T>
      </label>
      <div className="flex items-center gap-2">
        <Button
          size="xs"
          disabled={
            !model ||
            !model.available ||
            (hosted && credits === undefined) ||
            prompt.trim().length === 0 ||
            running
          }
          onClick={() => void run()}
        >
          {running ? <Spinner /> : <Play aria-hidden />}
          {running ? gt`Running…` : gt`Run`}
        </Button>
        {hosted && (
          <span className="text-2xs text-muted-foreground">
            {credits !== undefined && account
              ? gt`${{ credits }} credits · ${{ remaining: account.remaining }} left`
              : gt`Credits unavailable`}
          </span>
        )}
        {costHint !== undefined ? (
          <span className="text-2xs text-muted-foreground">~${costHint.toFixed(2)}</span>
        ) : null}
        {done ? (
          <span className="truncate font-mono text-2xs text-success-foreground">{done}</span>
        ) : null}
      </div>
      {error ? <p className="text-2xs text-destructive-foreground">{error}</p> : null}
    </div>
  );
}
