// Narrow page-context adapter. It exposes reads and validated graphics actions.
import {
  isExecuteStandardViewRequest,
  isRequest,
  isSetDimensionsHiddenRequest,
  RESPONSE,
} from "./protocol";
import type {
  ModelData,
  ActiveSketchData,
  OnshapeState,
  OnshapeToolbarMode,
  Selection,
  StandardView,
  TopologyModelData,
} from "../types";
import { readTopologyModel } from "./topology";
type Service = Record<string, any>;
type Injector = { get(name: string): Service };
type DimensionElement = {
  getFeatureId?: () => string;
  isVisibleToUser?: () => boolean;
  hide?: () => void;
  show?: () => void;
};
type DimensionViewer = {
  getUiElements?: () => Record<string, unknown>;
  addUIElement?: (element: unknown) => void;
  forceRequestDraw?: () => void;
};
const VIEW_COMMANDS: Record<StandardView, string> = {
  front: "frontView",
  back: "backView",
  left: "leftView",
  right: "rightView",
  top: "topView",
  bottom: "bottomView",
  isometric: "isometricView",
};
declare global {
  interface Window {
    angular?: {
      element(node: Document | Element): {
        injector?: () => Injector | undefined;
        data?: (key: string) => unknown;
      };
    };
    __mitigatorAdapter?: boolean;
    btTs?: {
      graphics?: {
        dimensions?: {
          Dimension?: new (...args: never[]) => DimensionElement;
          getActiveViewer?: () => DimensionViewer | null;
        };
      };
    };
  }
}
export function getInjector(): Injector | undefined {
  try {
    return window.angular?.element(document).injector?.();
  } catch {
    return undefined;
  }
}
function service(
  injector: Injector | undefined,
  name: string,
): Service | undefined {
  try {
    return injector?.get(name);
  } catch {
    return undefined;
  }
}
function mode(value: unknown): OnshapeToolbarMode | null {
  return ["Sketch", "Part Studio", "Assembly", "Drawing"].includes(
    value as string,
  )
    ? (value as OnshapeToolbarMode)
    : null;
}
let toolbarType: OnshapeToolbarMode | null = null;
let currentTool: string | null = null;
let lastRoute = location.href;
let subscribedRoot: Service | undefined;
let unsubscribe: (() => void)[] = [];
function attach(injector: Injector | undefined): void {
  const root = service(injector, "$rootScope");
  if (root === subscribedRoot) return;
  unsubscribe.forEach((off) => off());
  unsubscribe = [];
  subscribedRoot = root;
  if (!root || typeof root.$on !== "function") return;
  const listen = (name: string, handler: (...args: any[]) => void) => {
    unsubscribe.push(
      root.$on(name, (_event: unknown, ...args: any[]) => handler(...args)),
    );
  };
  listen("CHANGE_ELEMENT_TOOLBAR", (data) => {
    toolbarType = mode(data?.toolbarName);
    currentTool = null;
  });
  listen("ELEMENT_TOOLBAR_SET_CURRENT_TOOL", (value) => {
    currentTool = typeof value === "string" ? value : null;
  });
  listen("ELEMENT_TOOLBAR_EXIT_CURRENT_TOOL", () => {
    currentTool = null;
  });
  listen("ADD_NEW_FEATURE", (value) => {
    currentTool = typeof value?.command === "string" ? value.command : null;
  });
  listen("DOCUMENT_UNLOADED", () => {
    toolbarType = null;
    currentTool = null;
  });
}
export function readState(): OnshapeState {
  if (lastRoute !== location.href) {
    lastRoute = location.href;
    toolbarType = null;
    currentTool = null;
  }
  const injector = getInjector();
  attach(injector);
  if (!injector) {
    toolbarType = null;
    currentTool = null;
    return { ready: false, toolbarType: null, currentTool: null };
  }
  const toolbar = service(injector, "ElementToolbarService");
  // Read initial state when the content script arrives after toolbar setup.
  const initialMode =
    mode(toolbar?.toolbarName) ??
    mode(toolbar?.toolbarType) ??
    mode(toolbar?.currentToolbar?.toolbarName);
  if (initialMode) toolbarType = initialMode;
  const initialTool = toolbar?.currentTool;
  if (typeof initialTool === "string" || initialTool === null)
    currentTool = initialTool;
  return { ready: !!injector, toolbarType, currentTool };
}
export function readSelections(): Selection[] {
  const selections =
    service(getInjector(), "SelectionService")?.[
      "constructor"
    ]?.getCurrentSelections?.() ?? [];
  if (!Array.isArray(selections)) return [];
  return selections.flatMap((s: Service) => {
    try {
      const kinds = [
        ["isFace", "face"],
        ["isEdge", "edge"],
        ["isVertex", "vertex"],
        ["isSketchFeature", "sketch"],
        ["isUserSketchEntity", "sketch-entity"],
        ["isBody", "body"],
        ["isMateConnector", "mate-connector"],
        ["isFeature", "feature"],
      ];
      const kind =
        kinds.find(
          ([method]) => typeof s[method] === "function" && s[method](),
        )?.[1] ?? "unknown";
      const id = s.getIdString?.(),
        name = s.getName?.();
      return [
        {
          kind,
          ...(typeof id === "string" ? { id } : {}),
          ...(typeof name === "string" ? { name } : {}),
        },
      ];
    } catch {
      return [];
    }
  });
}
function readModelUrl(): string | null {
  const match = location.pathname.match(
    /\/documents\/([^/]+)\/(w|v|m)\/([^/]+)\/e\/([^/?#]+)/,
  );
  if (!match) return null;
  const [, documentId, referenceType, referenceId, elementId] = match;
  return `/api/partstudios/d/${documentId}/${referenceType}/${referenceId}/e/${elementId}`;
}
async function readModel(): Promise<ModelData> {
  const base = readModelUrl();
  if (!base) return { features: null, variables: null };
  const readJson = async (resource: string): Promise<unknown | null> => {
    try {
      const response = await fetch(`${base}/${resource}`, {
        credentials: "include",
        cache: "no-store",
      });
      if (!response.ok) return null;
      const text = await response.text();
      if (text.length > 2_000_000) return null;
      return JSON.parse(text) as unknown;
    } catch {
      return null;
    }
  };
  const [features, variables] = await Promise.all([
    readJson("features"),
    readJson("variables"),
  ]);
  return { features, variables };
}
function serializeSketchMessage(
  value: unknown,
  seen = new WeakSet<object>(),
): unknown {
  if (Array.isArray(value))
    return value.map((item) => serializeSketchMessage(item, seen));
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value)) throw new Error("Cyclic sketch message");
  seen.add(value);
  const record = value as Record<string, unknown> & {
    getMessageName?: () => string;
  };
  const fields = Object.fromEntries(
    Object.entries(record)
      .filter(
        ([key, field]) =>
          key !== "_serializedByteLength" &&
          key !== "sourceParseTreeNodes" &&
          field !== undefined &&
          typeof field !== "function",
      )
      .map(([key, field]) => [key, serializeSketchMessage(field, seen)]),
  );
  seen.delete(value);
  const messageName = record.getMessageName?.();
  const typeName = messageName?.match(/(?:^|\.)G(BT[A-Za-z0-9]+)$/)?.[1];
  return typeName ? { typeName, message: fields } : fields;
}
type SketchModel = { featureId?: unknown; getFeature?: () => unknown };

function getActiveSketchModel(): SketchModel | undefined {
  const dialog = document.querySelector('#feature-dialog[feature-type="newSketch"]');
  if (!dialog || !window.angular) return undefined;
  try {
    const componentHost = dialog.querySelector("osx-parameter-list-view");
    if (componentHost) {
      // The AngularJS controller is a placeholder for the modern Angular component.
      // Its node injector identifies the component slot without a fixed view index.
      const injector = window.angular.element(componentHost).data?.(
        "$$$angularInjectorController",
      ) as {
        _tNode?: { directiveStart: number; directiveEnd: number; componentOffset: number };
        _lView?: unknown[];
      } | undefined;
      if (!injector?._tNode || !Array.isArray(injector._lView)) return undefined;
      const { directiveStart, directiveEnd, componentOffset } = injector._tNode;
      const componentIndex = directiveStart + componentOffset;
      if (
        ![directiveStart, directiveEnd, componentOffset].every(Number.isInteger) ||
        directiveStart < 0 || componentOffset < 0 || componentIndex >= directiveEnd
      ) return undefined;
      const component = injector._lView[componentIndex] as
        | { featureModel?: () => SketchModel | undefined }
        | undefined;
      return typeof component?.featureModel === "function"
        ? component.featureModel()
        : undefined;
    }
    const parameterList = dialog.querySelector("os-parameter-list-view");
    if (!parameterList) return undefined;
    const controller = window.angular.element(parameterList).data?.(
      "$osParameterListViewController",
    ) as { featureModel?: SketchModel } | undefined;
    return controller?.featureModel;
  } catch {
    return undefined;
  }
}

function readActiveSketch(): ActiveSketchData {
  try {
    const model = getActiveSketchModel();
    const featureId = model?.featureId;
    if (typeof featureId !== "string" || !featureId) return null;
    const feature = model?.getFeature?.();
    if (!feature || typeof feature !== "object") return null;
    const messageName = (
      feature as { getMessageName?: () => string }
    ).getMessageName?.();
    if (messageName !== "bsedit.GBTMSketch") return null;
    const definition = serializeSketchMessage(feature);
    if (!definition || typeof definition !== "object") return null;
    const wrapped = definition as { message?: { featureId?: unknown } };
    if (wrapped.message?.featureId !== featureId) return null;
    if (JSON.stringify(definition).length > 2_000_000) return null;
    return { featureId, definition };
  } catch {
    return null;
  }
}
type HiddenSketchDimensions = {
  viewer: DimensionViewer;
  featureId: string;
  originalAddUIElement: DimensionViewer["addUIElement"];
  dimensions: Map<
    DimensionElement,
    { show: () => void; hide: () => void; visible: boolean }
  >;
};
let hiddenSketch: HiddenSketchDimensions | undefined;

function suppressDimension(
  sketch: HiddenSketchDimensions,
  dimension: DimensionElement,
): boolean {
  if (sketch.dimensions.has(dimension)) return false;
  const featureId = dimension.getFeatureId?.();
  if (featureId && featureId !== sketch.featureId) return false;
  const show = dimension.show;
  const hide = dimension.hide;
  if (typeof show !== "function" || typeof hide !== "function") return false;
  const visible =
    featureId === sketch.featureId && dimension.isVisibleToUser?.() === true;
  const native = { show, hide, visible };
  sketch.dimensions.set(dimension, native);
  dimension.show = () => {
    // New dimensions can be registered before Onshape assigns their owner.
    if (
      dimension.getFeatureId?.() === sketch.featureId &&
      getActiveSketchModel()?.featureId === sketch.featureId
    ) {
      native.visible = true;
      if (dimension.isVisibleToUser?.()) hide.call(dimension);
      return;
    }
    show.call(dimension);
  };
  dimension.hide = () => {
    native.visible = false;
    hide.call(dimension);
  };
  if (visible) hide.call(dimension);
  return visible;
}

function restoreSketchDimensions(
  sketch: HiddenSketchDimensions,
  restoreVisibility: boolean,
): number {
  if (sketch.originalAddUIElement)
    sketch.viewer.addUIElement = sketch.originalAddUIElement;
  const current = restoreVisibility
    ? new Set(Object.values(sketch.viewer.getUiElements?.() ?? {}))
    : undefined;
  let changed = 0;
  for (const [dimension, { show, hide, visible }] of sketch.dimensions) {
    dimension.show = show;
    dimension.hide = hide;
    if (
      visible &&
      current?.has(dimension) &&
      dimension.getFeatureId?.() === sketch.featureId
    ) {
      show.call(dimension);
      changed++;
    }
  }
  if (changed) sketch.viewer.forceRequestDraw?.();
  return changed;
}

export function setSketchDimensionsHidden(hidden: boolean): number {
  if (!hidden && !hiddenSketch) return 0;
  const graphics = window.btTs?.graphics?.dimensions;
  const Dimension = graphics?.Dimension;
  const viewer = graphics?.getActiveViewer?.();
  const featureId = getActiveSketchModel()?.featureId;
  if (hiddenSketch) {
    const sameSketch =
      hiddenSketch.viewer === viewer && hiddenSketch.featureId === featureId;
    if (!hidden || !sameSketch || !Dimension) {
      const sketch = hiddenSketch;
      hiddenSketch = undefined;
      const restored = restoreSketchDimensions(sketch, sameSketch);
      if (!hidden) return restored;
    }
  }
  if (!Dimension || !viewer || typeof featureId !== "string" || !featureId) return 0;
  if (!hiddenSketch) {
    const originalAddUIElement = viewer.addUIElement;
    const sketch: HiddenSketchDimensions = {
      viewer,
      featureId,
      originalAddUIElement,
      dimensions: new Map(),
    };
    hiddenSketch = sketch;
    if (originalAddUIElement) {
      viewer.addUIElement = (element) => {
        originalAddUIElement.call(viewer, element);
        if (element instanceof Dimension && suppressDimension(sketch, element))
          viewer.forceRequestDraw?.();
      };
    }
  }
  let changed = 0;
  for (const element of Object.values(viewer.getUiElements?.() ?? {})) {
    if (element instanceof Dimension && suppressDimension(hiddenSketch, element))
      changed++;
  }
  if (changed) viewer.forceRequestDraw?.();
  return changed;
}
export function handleRead(event: MessageEvent): void {
  if (
    event.source !== window ||
    event.origin !== location.origin ||
    !isRequest(event.data)
  )
    return;
  const { requestId, kind } = event.data;
  if (kind === "model") {
    void readModel().then((data) =>
      window.postMessage(
        { type: RESPONSE, requestId, kind, data },
        location.origin,
      ),
    );
    return;
  }
  if (kind === "active-sketch") {
    window.postMessage(
      { type: RESPONSE, requestId, kind, data: readActiveSketch() },
      location.origin,
    );
    return;
  }
  if (kind === "topology-model") {
    const base = readModelUrl();
    if (!base) {
      window.postMessage(
        {
          type: RESPONSE,
          requestId,
          kind,
          data: {
            sourceMicroversion: null,
            variables: null,
            features: [],
            currentSelection: null,
            warnings: ["Topology evaluation is available only in a Part Studio."],
            truncated: { featureCount: 0, entityCount: 0, characterCount: 0 },
          } satisfies TopologyModelData,
        },
        location.origin,
      );
      return;
    }
    const selectionIds = readSelections()
      .map((selection) => selection.id)
      .filter((id): id is string => typeof id === "string");
    void readTopologyModel(base, selectionIds).then((data) =>
      window.postMessage(
        { type: RESPONSE, requestId, kind, data },
        location.origin,
      ),
    );
    return;
  }
  let data: OnshapeState | Selection[];
  try {
    data =
      kind === "state"
        ? readState()
        : readSelections();
  } catch {
    data =
      kind === "state"
        ? { ready: false, toolbarType: null, currentTool: null }
        : [];
  }
  window.postMessage(
    { type: RESPONSE, requestId, kind, data },
    location.origin,
  );
}
export function handleSetDimensionsHidden(event: MessageEvent): void {
  if (
    event.source !== window ||
    event.origin !== location.origin ||
    !isSetDimensionsHiddenRequest(event.data)
  )
    return;
  setSketchDimensionsHidden(event.data.hidden);
}
export function executeStandardView(view: StandardView): boolean {
  const shortcuts = service(getInjector(), "OnshapeShortcutHandlerService");
  const command = VIEW_COMMANDS[view];
  const handler = shortcuts?.getShortcutHandler?.(command);
  if (typeof handler !== "function") return false;
  handler(command);
  return true;
}
export function handleExecuteStandardView(event: MessageEvent): void {
  if (
    event.source !== window ||
    event.origin !== location.origin ||
    !isExecuteStandardViewRequest(event.data)
  )
    return;
  executeStandardView(event.data.view);
}
if (!window.__mitigatorAdapter) {
  window.__mitigatorAdapter = true;
  window.addEventListener("message", handleRead);
  window.addEventListener("message", handleSetDimensionsHidden);
  window.addEventListener("message", handleExecuteStandardView);
}
