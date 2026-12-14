import { Button } from "~/components/ui/button";
import { Tooltip, TooltipTrigger, TooltipPopup } from "~/components/ui/tooltip";
import {
  ExpandIcon,
  LayersIcon,
  MaximizeIcon,
  MinimizeIcon,
  PauseIcon,
  PlayIcon,
  Settings2Icon,
} from "lucide-react";
import { T, useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { disposeModel, loadModel, type ModelSource } from "./modelLoader";
import { mountModel } from "./modelScene";

type ModelViewerProps = ModelSource & { onRetry?: () => void; blender?: boolean };
type Scene = ReturnType<typeof mountModel>;

export function ModelViewer(props: ModelViewerProps) {
  const [attempt, retry] = useState(0);
  return (
    <Viewer
      key={JSON.stringify([props.src, props.name, attempt])}
      {...props}
      onRetry={() => {
        retry((value) => value + 1);
        props.onRetry?.();
      }}
    />
  );
}

function Viewer({ src, name, resolveAsset, onRetry, blender }: ModelViewerProps) {
  const gt = useGT();
  const container = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const scrubber = useRef<HTMLInputElement>(null);
  const [scene, setScene] = useState<Scene>();
  const [error, setError] = useState(false);
  const [panel, setPanel] = useState<"scene" | "settings" | null>(null);
  const [playing, setPlaying] = useState(false);
  const [clip, setClip] = useState(0);
  const [camera, setCamera] = useState(0);
  const [fullscreen, setFullscreen] = useState(false);
  const getResolver = useEffectEvent(() => resolveAsset);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Owns the WebGL scene and fullscreen listeners for this canvas until unmount.
  useEffect(() => {
    const controller = new AbortController();
    const element = canvas.current;
    if (!element) return;
    let mounted: Scene | undefined;
    let model: Awaited<ReturnType<typeof loadModel>> | undefined;
    const asset = getResolver();
    const fail = () => {
      if (controller.signal.aborted) return;
      controller.abort();
      mounted?.dispose();
      mounted = undefined;
      if (model) disposeModel(model);
      model = undefined;
      setError(true);
    };
    const timeout = window.setTimeout(fail, 120_000);
    element.addEventListener("webglcontextlost", fail);
    const syncFullscreen = () => setFullscreen(document.fullscreenElement === container.current);
    document.addEventListener("fullscreenchange", syncFullscreen);
    void loadModel({ src, name, ...(asset && { resolveAsset: asset }) }, controller.signal)
      .then((root) => {
        if (controller.signal.aborted) {
          disposeModel(root);
          return;
        }
        model = root;
        mounted = mountModel(element, root, (time) => {
          if (scrubber.current) scrubber.current.value = String(time);
        });
        setScene(mounted);
      })
      .catch(fail)
      .finally(() => window.clearTimeout(timeout));
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
      document.removeEventListener("fullscreenchange", syncFullscreen);
      element.removeEventListener("webglcontextlost", fail);
      mounted?.dispose();
      if (model) disposeModel(model);
    };
  }, [src, name]);
  const animation = scene?.clips[clip];
  const select = "min-w-0 max-w-full rounded border bg-background px-1 py-1";
  return (
    <div
      ref={container}
      className="relative flex h-full min-h-0 w-full min-w-0 flex-1 flex-col bg-background text-xs text-foreground"
    >
      {error ? (
        <div role="alert" className="m-auto p-4 text-center">
          {blender
            ? gt`Couldn’t load the scene. Check that Blender is on the project machine’s PATH and WebGL is available.`
            : gt`Couldn’t display this model. Check the file, its resources and WebGL support.`}
          <button type="button" className="mx-auto mt-2 block underline" onClick={onRetry}>
            <T>Retry</T>
          </button>
        </div>
      ) : (
        <>
          {scene && (
            <div className="flex flex-wrap items-center gap-1 border-b p-1">
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      type="button"
                      aria-label={gt`Fit model`}
                      onClick={() => {
                        scene.fit();
                        setCamera(0);
                      }}
                    >
                      <ExpandIcon size={15} />
                    </Button>
                  }
                />
                <TooltipPopup>{gt`Fit model`}</TooltipPopup>
              </Tooltip>
              <select
                aria-label={gt`Shading`}
                className={select}
                onChange={(event) => scene.shading(event.currentTarget.selectedIndex)}
              >
                <option>{gt`Textured`}</option>
                <option>{gt`Solid`}</option>
                <option>{gt`Wireframe`}</option>
              </select>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      type="button"
                      aria-label={gt`Scene hierarchy`}
                      aria-pressed={panel === "scene"}
                      onClick={() => setPanel(panel === "scene" ? null : "scene")}
                    >
                      <LayersIcon size={15} />
                    </Button>
                  }
                />
                <TooltipPopup>{gt`Scene hierarchy`}</TooltipPopup>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      type="button"
                      aria-label={gt`View settings`}
                      aria-pressed={panel === "settings"}
                      onClick={() => setPanel(panel === "settings" ? null : "settings")}
                    >
                      <Settings2Icon size={15} />
                    </Button>
                  }
                />
                <TooltipPopup>{gt`View settings`}</TooltipPopup>
              </Tooltip>
              {document.fullscreenEnabled && (
                <div className="ml-auto">
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          type="button"
                          aria-label={fullscreen ? gt`Exit fullscreen` : gt`Fullscreen`}
                          onClick={() => {
                            void (
                              fullscreen
                                ? document.exitFullscreen()
                                : container.current?.requestFullscreen()
                            )?.catch(() => undefined);
                          }}
                        >
                          {fullscreen ? <MinimizeIcon size={15} /> : <MaximizeIcon size={15} />}
                        </Button>
                      }
                    />
                    <TooltipPopup>{fullscreen ? gt`Exit fullscreen` : gt`Fullscreen`}</TooltipPopup>
                  </Tooltip>
                </div>
              )}
            </div>
          )}
          <div className="relative min-h-0 flex-1">
            <Tooltip>
              <TooltipTrigger
                render={
                  <canvas ref={canvas} aria-label={name} className="absolute inset-0 size-full" />
                }
              />
              <TooltipPopup>{gt`Drag to orbit · Right-drag to pan · Scroll to zoom`}</TooltipPopup>
            </Tooltip>
            {!scene && (
              <div role="status" className="absolute inset-0 grid place-items-center">
                <T>Loading model…</T>
              </div>
            )}
            {scene && (
              <>
                <div
                  hidden={panel !== "settings"}
                  className="absolute top-2 right-2 max-h-[90%] w-52 max-w-[95%] overflow-auto rounded-lg border bg-popover p-3 shadow-lg"
                >
                  <label className="mb-2 grid gap-1">
                    <T>Lighting</T>
                    <select
                      className={select}
                      onChange={(event) => scene.light(event.currentTarget.selectedIndex)}
                    >
                      <option>{gt`Studio`}</option>
                      <option>{gt`Soft`}</option>
                      <option>{gt`Contrast`}</option>
                      {scene.hasSceneLights && <option>{gt`Scene`}</option>}
                    </select>
                  </label>
                  <label className="grid gap-1">
                    <T>Background</T>
                    <select
                      className={select}
                      onChange={(event) => scene.background(event.target.value)}
                    >
                      <option value="#242830">{gt`Slate`}</option>
                      <option value="#f3f4f6">{gt`Light`}</option>
                      <option value="#090a0d">{gt`Dark`}</option>
                    </select>
                  </label>
                  {scene.cameras.length > 1 && (
                    <label className="mt-2 grid gap-1">
                      <T>Camera</T>
                      <select
                        className={select}
                        value={camera}
                        onChange={(event) => {
                          setCamera(event.target.selectedIndex);
                          scene.selectCamera(event.target.selectedIndex);
                        }}
                      >
                        {scene.cameras.map((item, i) => (
                          <option key={item.uuid} value={i}>
                            {i === 0 ? gt`Orbit` : item.name || "Camera " + i}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
                {panel === "scene" && (
                  <div className="absolute top-2 left-2 max-h-[90%] w-56 max-w-[95%] overflow-auto rounded-lg border bg-popover p-2 shadow-lg">
                    {scene.nodes.map(({ object, depth }) => (
                      <label
                        key={object.uuid}
                        className="flex items-center gap-2 py-1"
                        style={{ paddingLeft: Math.min(depth, 10) * 10 }}
                      >
                        <input
                          type="checkbox"
                          defaultChecked={object.visible}
                          onChange={(event) => {
                            object.visible = event.target.checked;
                            scene.invalidate();
                          }}
                        />
                        <span className="truncate">{object.name || object.type}</span>
                      </label>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
          {scene && animation && (
            <div className="flex flex-wrap items-center gap-2 border-t p-1">
              <Button
                variant="ghost"
                size="icon-sm"
                type="button"
                aria-label={playing ? gt`Pause` : gt`Play`}
                onClick={() => {
                  scene.play(!playing);
                  setPlaying(!playing);
                }}
              >
                {playing ? <PauseIcon size={15} /> : <PlayIcon size={15} />}
              </Button>
              <select
                aria-label={gt`Animation`}
                className={select + " w-24"}
                onChange={(event) => {
                  setClip(event.target.selectedIndex);
                  scene.clip(event.target.selectedIndex);
                }}
              >
                {scene.clips.map((item, i) => (
                  <option key={item.uuid}>{item.name || "Clip " + (i + 1)}</option>
                ))}
              </select>
              <input
                aria-label={gt`Animation time`}
                ref={scrubber}
                type="range"
                min={0}
                max={animation.duration}
                step="any"
                defaultValue={0}
                className="min-w-16 flex-1"
                onChange={(event) => scene.seek(event.target.valueAsNumber)}
              />
            </div>
          )}
        </>
      )}
    </div>
  );
}
