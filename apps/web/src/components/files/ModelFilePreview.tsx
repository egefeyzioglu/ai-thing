import type { AssetResource } from "@t3tools/contracts/assets";
import { AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { workspaceRelativeFilePath } from "@t3tools/shared/path";
import { T, useGT } from "gt-react";
import { lazy, Suspense, useState } from "react";
import { useAssetUrlRefresh, useAssetUrlState } from "~/assets/assetUrls";
import { useEnvironmentScope } from "~/state/session";
import { useComposerDraftStore, type ComposerThreadTarget } from "~/composerDraftStore";
import { toastManager } from "~/components/ui/toast";
import { Button } from "~/components/ui/button";
import { FileSurfaceFailure, FileSurfaceLoading } from "./fileSurfaceChrome";

const ModelViewer = lazy(() =>
  import("./ModelViewer").then(({ ModelViewer }) => ({ default: ModelViewer })),
);

export function ModelFilePreview(props: {
  src: string;
  name: string;
  onRetry: () => void;
  siblings?: boolean;
  composerDraftTarget?: ComposerThreadTarget | undefined;
  sourcePath?: string;
  blender?: boolean;
}) {
  const gt = useGT();
  const target = props.composerDraftTarget;
  function resolveAsset(path: string) {
    const base = new URL(".", props.src);
    const url = new URL(path, base);
    if (!url.href.startsWith(base.href)) throw new Error("Invalid model resource");
    return url.href;
  }
  return (
    <Suspense fallback={<FileSurfaceLoading />}>
      <ModelViewer
        blender={props.blender === true}
        sourcePath={props.sourcePath ?? props.name}
        onAddToChat={
          target
            ? (prompt) => {
                const store = useComposerDraftStore.getState();
                const draft = store.getComposerDraft(target)?.prompt ?? "";
                store.setPrompt(target, draft ? draft + "\n\n" + prompt : prompt);
                toastManager.add({ type: "success", title: gt`Transforms added to chat` });
              }
            : undefined
        }
        src={props.src}
        name={props.name}
        onRetry={props.onRetry}
        {...(props.siblings ? { resolveAsset } : {})}
      />
    </Suspense>
  );
}

export function WorkspaceModelPreview(props: {
  environmentId: EnvironmentId;
  threadRef: ScopedThreadRef;
  draft: boolean;
  composerDraftTarget: ComposerThreadTarget;
  absolutePath: string;
  workspaceRoot: string;
  workspaceMutationId: string | null;
  refreshRevision: number;
}) {
  const gt = useGT();
  const canRunBlender = useEnvironmentScope(props.environmentId, AuthTerminalOperateScope);
  const blender = /\.blend$/i.test(props.absolutePath);
  const [mode, setMode] = useState<"glb" | "render" | null>(null);
  const [retry, setRetry] = useState(0);
  const relative = workspaceRelativeFilePath(props.absolutePath, props.workspaceRoot);
  const conversion = mode ? { blenderPreview: mode } : {};
  const resource: AssetResource | null =
    blender && (!mode || !relative || !canRunBlender)
      ? null
      : props.draft
        ? {
            _tag: "draft-workspace-file",
            cwd: props.workspaceRoot,
            path: relative ?? props.absolutePath,
            ...conversion,
          }
        : relative
          ? {
              _tag: "workspace-file",
              threadId: props.threadRef.threadId,
              path: relative,
              ...conversion,
            }
          : { _tag: "media-file", threadId: props.threadRef.threadId, path: props.absolutePath };
  const asset = useAssetUrlState(props.environmentId, resource, props.workspaceMutationId);
  const refresh = useAssetUrlRefresh(props.environmentId, resource);
  const onRetry = () => {
    setRetry((value) => value + 1);
    void refresh().catch(() => undefined);
  };
  if (blender && !canRunBlender)
    return (
      <FileSurfaceFailure
        message={gt`Blender previews need terminal access on the project machine.`}
      />
    );
  if (blender && !relative)
    return (
      <FileSurfaceFailure message={gt`Open a Blender file inside the project to preview it.`} />
    );
  if (blender && !mode)
    return (
      <div className="m-auto flex max-w-sm flex-col items-center gap-3 p-6 text-center text-xs text-muted-foreground">
        <p>
          <T>
            Preview trusted scenes only. Blender runs on the project machine and can read linked
            files. Automatic Python scripts are disabled.
          </T>
        </p>
        <Button size="sm" onClick={() => setMode("glb")}>
          <T>Load 3D preview</T>
        </Button>
      </div>
    );
  const revision =
    asset._tag === "Success" ? (asset.fileRevision ?? props.workspaceMutationId) : null;
  const src =
    asset._tag === "Success"
      ? asset.url +
        (asset.url.includes("?") ? "&" : "?") +
        new URLSearchParams({
          revision: revision ?? "",
          refresh: String(props.refreshRevision),
          retry: String(retry),
        })
      : null;
  return (
    <>
      {blender && (
        <div className="flex shrink-0 items-center gap-1 border-b p-2">
          <Button
            size="xs"
            variant={mode === "glb" ? "secondary" : "ghost"}
            aria-pressed={mode === "glb"}
            onClick={() => setMode("glb")}
          >
            <T>Interactive</T>
          </Button>
          <Button
            size="xs"
            variant={mode === "render" ? "secondary" : "ghost"}
            aria-pressed={mode === "render"}
            onClick={() => setMode("render")}
          >
            <T>Camera render</T>
          </Button>
        </div>
      )}
      {asset._tag === "Failure" ? (
        <FileSurfaceFailure message={gt`This model is unavailable.`} onRetry={onRetry} />
      ) : !src ? (
        <FileSurfaceLoading />
      ) : mode === "render" ? (
        <CameraRender key={src} src={src} onRetry={onRetry} />
      ) : (
        <ModelFilePreview
          blender={blender}
          composerDraftTarget={props.composerDraftTarget}
          sourcePath={relative ?? props.absolutePath}
          key={src}
          src={src}
          name={blender ? "scene.glb" : props.absolutePath}
          siblings={!blender && relative !== null}
          onRetry={onRetry}
        />
      )}
    </>
  );
}

function CameraRender(props: { src: string; onRetry: () => void }) {
  const gt = useGT();
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  if (state === "error")
    return (
      <FileSurfaceFailure
        message={gt`Could not render the scene. Check that Blender is installed on the project machine and the scene has an active camera.`}
        onRetry={props.onRetry}
      />
    );
  return (
    <div className="relative min-h-0 flex-1">
      {state === "loading" && (
        <div className="absolute inset-0 flex">
          <FileSurfaceLoading />
        </div>
      )}
      <img
        alt={gt`Blender camera render`}
        src={props.src}
        onLoad={() => setState("ready")}
        onError={() => setState("error")}
        className="size-full object-contain"
      />
    </div>
  );
}
