import { Input } from "~/components/ui/input";
import { Button } from "~/components/ui/button";
import { Tooltip, TooltipTrigger, TooltipPopup } from "~/components/ui/tooltip";
import {
  ChevronRightIcon,
  ExpandIcon,
  MoveIcon,
  Rotate3dIcon,
  Undo2Icon,
  Redo2Icon,
  XIcon,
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
import { hierarchyRows, selectionRole, displayName } from "./modelSelection";
import { isVisible } from "./modelTransforms";
import { mountModel } from "./modelScene";

type ModelViewerProps = ModelSource & {
  onRetry?: () => void;
  blender?: boolean;
  sourcePath: string;
  onAddToChat?: ((prompt: string) => void) | undefined;
};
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

function Viewer({
  src,
  name,
  resolveAsset,
  onRetry,
  blender,
  sourcePath,
  onAddToChat,
}: ModelViewerProps) {
  const gt = useGT();
  const container = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const scrubber = useRef<HTMLInputElement>(null);
  const [scene, setScene] = useState<Scene>();
  const [error, setError] = useState(false);
  const [panel, setPanel] = useState<"scene" | "settings" | null>(null);
  const [coordinates, setCoordinates] = useState(false);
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
        mounted = mountModel(
          element,
          root,
          (time) => {
            if (scrubber.current) scrubber.current.value = String(time);
          },
          () => {
            // Give memoized inspector children a new snapshot after imperative Three.js edits.
            if (mounted) setScene({ ...mounted, editor: { ...mounted.editor } });
          },
        );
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
  const playing = scene?.playing;
  const edited = Boolean(scene?.editor.history.changed);
  const animation = scene?.clips[clip];
  const select = "min-w-0 max-w-full rounded border bg-background px-1 py-1";
  return (
    <div
      ref={container}
      onKeyDown={(event) => {
        if (
          !scene ||
          event.target instanceof HTMLInputElement ||
          event.target instanceof HTMLSelectElement ||
          event.altKey
        )
          return;
        const key = event.key.toLowerCase();
        if (event.metaKey || event.ctrlKey) {
          if (key !== "z") return;
          scene.editor.step(event.shiftKey);
        } else if (key === "w" || key === "e")
          scene.editor.setMode(key === "w" ? "translate" : "rotate");
        else if (key === "escape" && scene.editor.selected) scene.editor.select();
        else return;
        event.preventDefault();
        event.stopPropagation();
      }}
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
              <Button
                size="xs"
                variant={panel === "scene" ? "secondary" : "ghost"}
                type="button"
                aria-expanded={panel === "scene"}
                onClick={() => setPanel(panel === "scene" ? null : "scene")}
              >
                <LayersIcon size={15} />
                <T>Scene tree</T>
              </Button>
              {(["translate", "rotate"] as const).map((mode) => (
                <Button
                  key={mode}
                  type="button"
                  size="xs"
                  variant={scene.editor.mode === mode ? "secondary" : "ghost"}
                  aria-pressed={scene.editor.mode === mode}
                  aria-keyshortcuts={mode === "translate" ? "W" : "E"}
                  title={mode === "translate" ? gt`Move (W)` : gt`Rotate (E)`}
                  onClick={() => scene.editor.setMode(mode)}
                >
                  {mode === "translate" ? <MoveIcon /> : <Rotate3dIcon />}
                  {mode === "translate" ? gt`Move` : gt`Rotate`}
                </Button>
              ))}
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
                  <canvas
                    tabIndex={0}
                    ref={canvas}
                    aria-label={name}
                    className="absolute inset-0 size-full"
                  />
                }
              />
              <TooltipPopup>{gt`Click to select · Drag to orbit · Right-drag to pan · Scroll to zoom`}</TooltipPopup>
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
                  <SceneHierarchy
                    scene={scene}
                    onSelect={() => {
                      setPanel(null);
                      canvas.current?.focus();
                    }}
                  />
                )}
              </>
            )}
          </div>
          {scene && (
            <div className="max-h-[45%] shrink-0 space-y-1 overflow-auto border-t p-2">
              <div className="flex h-7 items-center gap-1">
                {scene.editor.selected ? (
                  <>
                    <div
                      role="group"
                      aria-label={gt`Selection path`}
                      className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
                    >
                      {scene.editor.path.map((node, index) => (
                        <div key={node.uuid} className="flex shrink-0 items-center gap-1">
                          {index > 0 && (
                            <ChevronRightIcon
                              aria-hidden
                              size={13}
                              className="text-muted-foreground"
                            />
                          )}
                          <Button
                            type="button"
                            size="xs"
                            variant={node === scene.editor.selected ? "default" : "ghost"}
                            aria-pressed={node === scene.editor.selected}
                            onClick={() => scene.editor.selectPathNode(node)}
                          >
                            {displayName(node)}
                          </Button>
                        </div>
                      ))}
                    </div>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={gt`Deselect`}
                      onClick={() => scene.editor.select()}
                    >
                      <XIcon />
                    </Button>
                  </>
                ) : (
                  <span className="truncate px-1 text-muted-foreground">
                    {scene.hasRoles
                      ? gt`Click to select a group. Click again to select a part.`
                      : gt`Click an object or choose it in the scene tree.`}
                  </span>
                )}
              </div>
              {coordinates && scene.editor.selected && <TransformFields scene={scene} />}
              <div className="flex flex-wrap items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={!scene.editor.selected}
                  aria-expanded={coordinates && !!scene.editor.selected}
                  onClick={() => setCoordinates(!coordinates)}
                >
                  <ChevronRightIcon
                    className={coordinates && scene.editor.selected ? "rotate-90" : ""}
                  />
                  <T>Coordinates</T>
                </Button>
                <div className="mr-auto" />
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={gt`Undo transform`}
                  disabled={!scene.editor.history.canUndo}
                  onClick={() => scene.editor.step(false)}
                >
                  <Undo2Icon />
                </Button>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={gt`Redo transform`}
                  disabled={!scene.editor.history.canRedo}
                  onClick={() => scene.editor.step(true)}
                >
                  <Redo2Icon />
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={
                    !scene.editor.selected || !scene.editor.history.has(scene.editor.selected)
                  }
                  onClick={() => scene.editor.reset()}
                >
                  <T>Reset</T>
                </Button>
                {!onAddToChat && edited && (
                  <span className="text-muted-foreground">
                    <T>Preview only. Attach the model to a regular draft to send edits.</T>
                  </span>
                )}
                {onAddToChat && (
                  <Button
                    size="xs"
                    disabled={!edited}
                    onClick={() => {
                      onAddToChat(scene.transformPrompt(sourcePath));
                      if (fullscreen) void document.exitFullscreen();
                    }}
                  >
                    <T>Add to chat</T>
                  </Button>
                )}
              </div>
            </div>
          )}
          {scene && animation && (
            <div className="flex flex-wrap items-center gap-2 border-t p-1">
              {edited && (
                <span>
                  <T>Undo or reset edits to play</T>
                </span>
              )}
              <Button
                variant="ghost"
                size="icon-sm"
                type="button"
                aria-label={playing ? gt`Pause` : gt`Play`}
                disabled={edited}
                onClick={() => scene.play(!playing)}
              >
                {playing ? <PauseIcon size={15} /> : <PlayIcon size={15} />}
              </Button>
              <select
                disabled={edited}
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
                disabled={edited}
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

function TransformFields({ scene }: { scene: Scene }) {
  const gt = useGT();
  const object = scene.editor.selected;
  if (!object) return null;
  return (
    <>
      <div className="flex items-center gap-2">
        <span className="mr-auto text-muted-foreground">
          <T>Preview only</T>
        </span>
        <label className="flex items-center gap-1">
          <input
            type="checkbox"
            checked={scene.editor.snapping}
            onChange={() => scene.editor.toggleSnap()}
          />
          <T>Snap 0.1 / 15°</T>
        </label>
      </div>
      {(["translate", "rotate"] as const).map((mode) => (
        <fieldset
          key={mode}
          className="grid min-w-0 grid-cols-[5rem_repeat(3,minmax(0,1fr))] items-center gap-1"
        >
          <legend className="sr-only">
            {mode === "translate" ? gt`Local position` : gt`Local rotation in degrees`}
          </legend>
          <span>{mode === "translate" ? gt`Position` : gt`Rotation °`}</span>
          {(["x", "y", "z"] as const).map((axis) => {
            const value =
              mode === "translate"
                ? object.position[axis]
                : (object.rotation[axis] * 180) / Math.PI;
            const shown = String(Number(value.toPrecision(7)));
            return (
              <label
                key={object.uuid + axis + value}
                className="flex min-w-0 items-center gap-1 rounded border px-1 py-0.5"
              >
                {axis.toUpperCase()}
                <input
                  type="number"
                  step={mode === "translate" ? 0.1 : 1}
                  className="min-w-0 flex-1 bg-transparent tabular-nums"
                  defaultValue={shown}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") event.currentTarget.value = shown;
                    if (event.key === "Enter" || event.key === "Escape") {
                      event.preventDefault();
                      event.stopPropagation();
                      event.currentTarget.blur();
                    }
                  }}
                  onBlur={(event) => {
                    const input = event.currentTarget;
                    if (!Number.isFinite(input.valueAsNumber)) input.value = shown;
                    else if (input.valueAsNumber !== Number(shown))
                      scene.editor.setValue(mode, axis, input.valueAsNumber);
                  }}
                />
              </label>
            );
          })}
        </fieldset>
      ))}
    </>
  );
}

function SceneHierarchy({ scene, onSelect }: { scene: Scene; onSelect: () => void }) {
  const gt = useGT();
  const { root, editor } = scene;
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState(() => {
    const initial = new Set([root.uuid]);
    if (editor.selected) initial.add(editor.selected.uuid);
    for (let node = editor.selected?.parent; node && node !== root; node = node.parent)
      initial.add(node.uuid);
    return initial;
  });
  const rows = hierarchyRows(root, expanded, search);
  return (
    <div className="absolute top-2 left-2 flex max-h-[90%] w-72 max-w-[95%] flex-col gap-2 rounded-lg border bg-popover p-2 shadow-lg">
      <div className="flex items-center justify-between px-1">
        <strong>
          <T>Scene tree</T>
        </strong>
        <Button type="button" size="xs" variant="ghost" onClick={onSelect}>
          <T>Close</T>
        </Button>
      </div>
      <Input
        type="search"
        size="compact"
        placeholder={gt`Find an object or part…`}
        aria-label={gt`Find an object or part`}
        value={search}
        onChange={(event) => setSearch(event.currentTarget.value)}
      />
      <div className="min-h-0 overflow-auto">
        {rows.length === 0 && (
          <div className="p-2 text-muted-foreground">
            <T>No matching objects</T>
          </div>
        )}
        {rows.map(({ object, depth }) => {
          const name = displayName(object);
          const open = expanded.has(object.uuid);
          return (
            <div
              key={object.uuid}
              className="flex items-center gap-1 py-0.5"
              style={{ paddingLeft: Math.min(depth, 10) * 10 }}
            >
              {object.children.length && !search.trim() ? (
                <button
                  type="button"
                  className="grid size-5 shrink-0 place-items-center rounded hover:bg-accent"
                  aria-expanded={open}
                  aria-label={open ? gt`Collapse ${{ name }}` : gt`Expand ${{ name }}`}
                  onClick={() => {
                    const next = new Set(expanded);
                    if (open) next.delete(object.uuid);
                    else next.add(object.uuid);
                    setExpanded(next);
                  }}
                >
                  <ChevronRightIcon size={14} className={open ? "rotate-90" : ""} />
                </button>
              ) : (
                <span className="size-5 shrink-0" />
              )}
              <input
                type="checkbox"
                aria-label={gt`Show ${{ name }}`}
                checked={object.visible}
                onChange={() => editor.toggleVisibility(object)}
              />
              <button
                type="button"
                dir="auto"
                className="flex-1 truncate rounded px-1 py-0.5 text-left hover:bg-accent aria-pressed:bg-accent disabled:opacity-50"
                aria-pressed={editor.selected === object}
                disabled={!isVisible(object)}
                onClick={() => {
                  editor.select(object);
                  onSelect();
                }}
              >
                <span className={selectionRole(object) ? "font-medium" : "text-muted-foreground"}>
                  {name}
                </span>
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
