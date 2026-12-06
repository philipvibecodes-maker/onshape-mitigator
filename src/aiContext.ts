import { getStorageItem } from "./storage";
import { readPage } from "./adapter/client";
import { translateDetailedDefinition, type DetailedJson } from "./detailedDefinition";
import type {
  OnshapeToolbarMode,
  Selection as ClassifiedOnshapeSelection,
  ModelData,
  TopologyFeatureEvaluation,
  TopologyModelData,
} from "./types";

export type ContextCopyMode = "topology" | "detailed";
export type ContextCopy = { markdown: string; warning: string | null };

export type OnshapeDocumentIds = {
  documentId: string | null;
  referenceType: "w" | "v" | "m" | null;
  referenceId: string | null;
  elementId: string | null;
};

export type ViewportContext = {
  camera: {
    namedView: string | null;
    position: number[] | null;
    target: number[] | null;
    up: number[] | null;
    projection: string | null;
  };
  canvas: { x: number; y: number; width: number; height: number } | null;
  visiblePanels: Array<{ label: string; x: number; y: number; width: number; height: number }>;
};

type ContextSource = {
  capturedAt: string;
  url: string;
  ids: OnshapeDocumentIds;
  documentTitle: string;
  documentName: string | null;
  elementName: string | null;
  toolbarType: OnshapeToolbarMode | null;
  currentTool: string | null;
  featureDialogOpen: boolean;
};

type DocumentContextSnapshot = ContextSource & {
  scope: "document";
  selections: ClassifiedOnshapeSelection[];
  features: string[];
  variables: string[];
  model: ModelData;
  viewport: ViewportContext;
};

type SketchContextSnapshot = ContextSource & {
  scope: "sketch";
  selections: ClassifiedOnshapeSelection[];
  sketch: {
    featureId: string | null;
    name: string | null;
    definition: unknown | null;
  };
};

type TopologyContextSnapshot = ContextSource & {
  scope: "topology";
  selections: ClassifiedOnshapeSelection[];
  topology: TopologyModelData;
};

export type AiContextSnapshot =
  | DocumentContextSnapshot
  | SketchContextSnapshot
  | TopologyContextSnapshot;

export function parseOnshapeUrl(href: string): OnshapeDocumentIds {
  const url = new URL(href);

  const pathMatch = url.pathname.match(
    /\/documents\/([^/]+)\/(w|v|m)\/([^/]+)\/e\/([^/?#]+)/,
  );
  if (pathMatch) {
    return {
      documentId: pathMatch[1],
      referenceType: pathMatch[2] as "w" | "v" | "m",
      referenceId: pathMatch[3],
      elementId: pathMatch[4],
    };
  }

  return {
    documentId:
      url.searchParams.get("documentId") ?? url.searchParams.get("did"),
    referenceType: url.searchParams.has("wvmId")
      ? (url.searchParams.get("wvm") as "w" | "v" | "m" | null)
      : null,
    referenceId: url.searchParams.get("wvmId"),
    elementId: url.searchParams.get("elementId") ?? url.searchParams.get("eid"),
  };
}

function textOfFirst(selectors: string[]): string | null {
  for (const selector of selectors) {
    try {
      const el = document.querySelector<HTMLElement>(selector);
      const text = el?.textContent?.trim();
      if (text) return text;
    } catch {
      // ignore invalid selector and move on
    }
  }
  return null;
}

function getDocumentName(): string | null {
  const fromDom = textOfFirst([
    '[data-testid="document-title"]',
    ".document-title",
    ".navbar-document-name",
    "#document-title",
  ]);
  if (fromDom) return fromDom;

  const title = document.title.replace(/\s*[-|–]\s*Onshape.*$/i, "").trim();
  return title || null;
}

function getActiveElementName(): string | null {
  return textOfFirst([
    ".os-element-tab.active",
    '[class*="element-tab"][class*="active"]',
    ".element-tabs .active",
    ".os-tab-bar .active",
  ]);
}

export function getCurrentSelections(
  timeoutMs = 1500,
): Promise<ClassifiedOnshapeSelection[]> {
  return readPage("selections", timeoutMs);
}

function collectViewportContext(): ViewportContext {
  const rect = (element: Element) => {
    const bounds = element.getBoundingClientRect();
    return {
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.round(bounds.width),
      height: Math.round(bounds.height),
    };
  };
  const isVisible = (element: Element) => {
    const bounds = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return (
      bounds.width > 0 &&
      bounds.height > 0 &&
      style.display !== "none" &&
      style.visibility !== "hidden" &&
      Number(style.opacity) !== 0 &&
      bounds.right > 0 &&
      bounds.bottom > 0 &&
      bounds.left < window.innerWidth &&
      bounds.top < window.innerHeight
    );
  };

  const canvas = document.querySelector("#canvas, #viewerdiv canvas");
  const canvasBounds = canvas && isVisible(canvas) ? rect(canvas) : null;
  const namedView = canvas?.getAttribute("data-view-shown") ?? null;
  const panelSelectors = [
    ["Feature tree", "#feature-list, [class*='feature-list']"],
    ["Right panel", "#right-panel, [class*='right-pane']"],
    ["Feature dialog", "#feature-dialog"],
    ["Variables table", "[class*='variable-table']"],
  ] as const;
  const visiblePanels = panelSelectors.flatMap(([label, selector]) => {
    const element = document.querySelector(selector);
    return element && isVisible(element) ? [{ label, ...rect(element) }] : [];
  });

  return {
    camera: {
      namedView,
      position: null,
      target: null,
      up: null,
      projection: null,
    },
    canvas: canvasBounds,
    visiblePanels,
  };
}

const MODEL_METADATA_KEYS = new Set([
  "nodeId",
  "hasUserCode",
  "namespace",
  "libraryRelationType",
  "parameterName",
  "index",
  "filter",
  "helpParameters",
]);

const SKETCH_ANNOTATION_PARAMETER_IDS = new Set([
  "labelRatio",
  "labelAngle",
  "labelDistance",
]);

const EXTRUDE_BASE_PARAMETER_IDS = new Set([
  "domain",
  "bodyType",
  "operationType",
  "entities",
  "endBound",
  "depth",
  "endBoundEntityFace",
  "endBoundEntityBody",
  "endBoundEntityVertex",
]);

function parameterId(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const message = (value as { message?: { parameterId?: unknown } }).message;
  return typeof message?.parameterId === "string" ? message.parameterId : null;
}

function compactFeatureParameters(
  value: Record<string, unknown>,
): Record<string, unknown> {
  if (value.typeName !== "BTMFeature") return value;
  const message = value.message;
  if (!message || typeof message !== "object") return value;
  const feature = message as Record<string, unknown>;
  if (!Array.isArray(feature.parameters)) return value;

  const featureType = feature.featureType;
  const parameters = feature.parameters as unknown[];
  if (featureType === "extrude") {
    const enabled = new Set(EXTRUDE_BASE_PARAMETER_IDS);
    const throughAll = parameters.some((item) => {
      if (parameterId(item) !== "endBound" || !item || typeof item !== "object")
        return false;
      if (!("message" in item)) return false;
      const message = item.message;
      return !!message && typeof message === "object" &&
        "value" in message && message.value === "THROUGH_ALL";
    });
    if (throughAll) enabled.delete("depth");
    const flags = new Set(
      parameters
        .filter((item) => {
          if (!item || typeof item !== "object") return false;
          const p = item as { typeName?: unknown; message?: { value?: unknown } };
          return p.typeName === "BTMParameterBoolean" && p.message?.value === true;
        })
        .map(parameterId)
        .filter((id): id is string => id !== null),
    );
    const optionalGroups: Record<string, string[]> = {
      hasOffset: ["hasOffset", "offsetDistance", "offsetOppositeDirection"],
      hasExtrudeDirection: ["hasExtrudeDirection", "extrudeDirection"],
      startOffset: ["startOffset", "startOffsetBound", "startOffsetDistance", "startOffsetOppositeDirection", "startOffsetEntity"],
      hasDraft: ["hasDraft", "draftAngle", "draftPullDirection"],
      hasSecondDirection: ["hasSecondDirection", "secondDirectionBound", "secondDirectionOppositeDirection", "secondDirectionDepth", "secondDirectionBoundEntityFace", "secondDirectionBoundEntityBody", "secondDirectionBoundEntityVertex"],
      hasSecondDirectionOffset: ["hasSecondDirectionOffset", "secondDirectionOffsetDistance", "secondDirectionOffsetOppositeDirection"],
      hasSecondDirectionDraft: ["hasSecondDirectionDraft", "secondDirectionDraftAngle", "secondDirectionDraftPullDirection"],
    };
    for (const [flag, ids] of Object.entries(optionalGroups))
      if (flags.has(flag)) ids.forEach((id) => enabled.add(id));
    if (flags.has("midplane")) enabled.add("midplane");
    if (flags.has("oppositeDirection")) enabled.add("oppositeDirection");
    if (flags.has("symmetric")) enabled.add("symmetric");
    const thin = parameters.some((item) => {
      const id = parameterId(item);
      const p = item as { message?: { value?: unknown } };
      return id === "bodyType" && p.message?.value === "THIN";
    });
    if (thin)
      ["thickness", "thickness1", "thickness2", "surfaceEntities", "wallShape"].forEach((id) => enabled.add(id));

    const compactedParameters = parameters.filter((item) => {
      const id = parameterId(item);
      if (!id) return false;
      if (enabled.has(id)) return true;
      if (item && typeof item === "object") {
        const msg = (item as { message?: { queries?: unknown[] } }).message;
        if (Array.isArray(msg?.queries) && msg.queries.length > 0) return true;
      }
      return false;
    });
    return { ...value, message: { ...feature, parameters: compactedParameters } };
  }

  return value;
}

function omitInactiveSketchConstraintData(
  value: Record<string, unknown>,
): Record<string, unknown> {
  const omitted = new Set<string>();
  for (const [key, child] of Object.entries(value)) {
    const offset = key.match(/^hasOffsetData(\d+)$/);
    if (offset && child === false) {
      omitted.add(key);
      omitted.add(`offsetOrientation${offset[1]}`);
      omitted.add(`offsetDistance${offset[1]}`);
    }
  }
  if (value.hasPierceParameter === false) {
    omitted.add("hasPierceParameter");
    omitted.add("pierceParameter");
  }
  if (!omitted.size) return value;
  return Object.fromEntries(
    Object.entries(value).filter(([key]) => !omitted.has(key)),
  );
}

function compactSketchConstraintData(
  value: Record<string, unknown>,
): Record<string, unknown> {
  const constraintType = value.typeName ?? value.btType;
  if (
    typeof constraintType !== "string" ||
    !constraintType.startsWith("BTMSketchConstraint")
  )
    return value;

  const message = value.message;
  if (message && typeof message === "object" && !Array.isArray(message)) {
    return {
      ...value,
      message: omitInactiveSketchConstraintData(
        message as Record<string, unknown>,
      ),
    };
  }
  return omitInactiveSketchConstraintData(value);
}

function omitSketchFeatureParameters(
  value: Record<string, unknown>,
): Record<string, unknown> {
  const sketchType = value.typeName ?? value.btType;
  if (
    typeof sketchType !== "string" ||
    !/^BTMSketch(?:-\d+)?$/.test(sketchType)
  )
    return value;

  const message = value.message;
  if (message && typeof message === "object" && !Array.isArray(message)) {
    const { parameters: _parameters, ...compactedMessage } = message as Record<
      string,
      unknown
    >;
    return { ...value, message: compactedMessage };
  }
  const { parameters: _parameters, ...compactedFeature } = value;
  return compactedFeature;
}

function omitRedundantQuantityMetadata(
  value: Record<string, unknown>,
): Record<string, unknown> {
  const quantityType = value.typeName ?? value.btType;
  if (
    typeof quantityType !== "string" ||
    !quantityType.startsWith("BTMParameterQuantity")
  )
    return value;

  const compactQuantity = (
    quantity: Record<string, unknown>,
  ): Record<string, unknown> => {
    if (
      typeof quantity.expression !== "string" ||
      !quantity.expression.trim()
    )
      return quantity;
    const {
      units: _units,
      value: _value,
      isInteger: _isInteger,
      ...compacted
    } = quantity;
    return compacted;
  };

  const message = value.message;
  if (message && typeof message === "object" && !Array.isArray(message)) {
    return {
      ...value,
      message: compactQuantity(message as Record<string, unknown>),
    };
  }
  return compactQuantity(value);
}

function isEmptyCompactedValue(value: unknown): boolean {
  if (typeof value === "string") return value.trim() === "";
  if (Array.isArray(value)) return value.length === 0;
  return (
    Boolean(value) &&
    typeof value === "object" &&
    Object.keys(value as Record<string, unknown>).length === 0
  );
}

function compactModelDefinition(value: unknown): unknown {
  if (Array.isArray(value))
    return value
      .map(compactModelDefinition)
      .filter((child) => child !== undefined);
  if (!value || typeof value !== "object") return value;

  const source = compactFeatureParameters(
    compactSketchConstraintData(
      omitRedundantQuantityMetadata(
        omitSketchFeatureParameters(value as Record<string, unknown>),
      ),
    ),
  );
  if (
    source.typeName === "BTMParameterQuantity" &&
    SKETCH_ANNOTATION_PARAMETER_IDS.has(parameterId(source) ?? "")
  )
    return undefined;
  if (source.typeName === "BTMParameterQueryList") {
    const msg = source.message as { queries?: unknown[] } | undefined;
    if (Array.isArray(msg?.queries) && msg.queries.length === 0) return undefined;
  }

  return Object.fromEntries(
    Object.entries(source)
      .filter(([key, child]) => {
        if (MODEL_METADATA_KEYS.has(key)) return false;
        if (
          key === "type" &&
          typeof child === "number" &&
          typeof source.typeName === "string"
        )
          return false;
        if (child === undefined || child === null) return false;
        if (isEmptyCompactedValue(child)) return false;
        return true;
      })
      .map(([key, child]) => [key, compactModelDefinition(child)])
      .filter(
        ([, child]) => child !== undefined && !isEmptyCompactedValue(child),
      ),
  );
}

function stringifyContextJson(value: unknown, indent = 0): string {
  if (Array.isArray(value)) {
    if (
      value.length === 0 ||
      value.every((child) => typeof child === "string") ||
      value.every((child) => typeof child === "number")
    )
      return JSON.stringify(value);
    const outer = " ".repeat(indent);
    const inner = " ".repeat(indent + 2);
    return [
      "[",
      ...value.map(
        (child, index) => {
          const compactLeaf =
            child &&
            typeof child === "object" &&
            !containsObjectArray(child);
          return `${inner}${compactLeaf ? JSON.stringify(child) : stringifyContextJson(child, indent + 2)}${index < value.length - 1 ? "," : ""}`;
        },
      ),
      `${outer}]`,
    ].join("\n");
  }
  if (!value || typeof value !== "object") return JSON.stringify(value);
  const entries = Object.entries(value as Record<string, unknown>);
  if (!entries.length) return "{}";
  const outer = " ".repeat(indent);
  const inner = " ".repeat(indent + 2);
  return [
    "{",
    ...entries.map(
      ([key, child], index) =>
        `${inner}${JSON.stringify(key)}: ${stringifyContextJson(child, indent + 2)}${index < entries.length - 1 ? "," : ""}`,
    ),
    `${outer}}`,
  ].join("\n");
}

function containsObjectArray(value: unknown): boolean {
  if (Array.isArray(value)) {
    if (
      value.length === 0 ||
      value.every((child) => typeof child === "string") ||
      value.every((child) => typeof child === "number")
    )
      return false;
    return true;
  }
  if (!value || typeof value !== "object") return false;
  return Object.values(value as Record<string, unknown>).some(
    containsObjectArray,
  );
}

function collectFeatureList(): string[] {
  const selectors = [
    "#feature-list .feature-list-item",
    ".os-feature-list-item",
    '[class*="featurelist"] [class*="feature-item"]',
    '[ng-repeat*="feature"]',
  ];

  for (const selector of selectors) {
    try {
      const rows = Array.from(document.querySelectorAll<HTMLElement>(selector));
      const names = rows
        .map((row) => row.textContent?.replace(/\s+/g, " ").trim() ?? "")
        .filter(Boolean);
      if (names.length) return names;
    } catch {
      // try next selector
    }
  }

  return [];
}

function collectVariables(): string[] {
  const selectors = [
    ".variable-table tr",
    '[class*="variable-table"] [role="row"]',
    '[class*="variableTable"] tr',
  ];

  for (const selector of selectors) {
    try {
      const rows = Array.from(document.querySelectorAll<HTMLElement>(selector));
      const values = rows
        .map((row) => {
          const cells = Array.from(
            row.querySelectorAll("td,th,[role=cell],[role=columnheader]"),
          );
          const text = cells.length
            ? cells.map((cell) => cell.textContent?.trim() ?? "").join(" ")
            : (row.textContent ?? "");
          return text.replace(/\s+/g, " ").trim();
        })
        .filter(Boolean);
      if (values.length) return values;
    } catch {
      // try next selector
    }
  }

  return [];
}

type SketchIdentity = { featureId: string; name: string | null };

function getActiveSketchIdentity(): SketchIdentity | null {
  const dialog = document.querySelector<HTMLElement>(
    '#feature-dialog[feature-type="newSketch"]',
  );
  if (!dialog) return null;

  const row = document.querySelector<HTMLElement>(
    '#feature-list .edited[feature-id][feature-type="newSketch"]',
  );
  const featureId = row?.getAttribute("feature-id")?.trim();
  if (!row || !featureId) return null;

  const rowName =
    row.querySelector<HTMLElement>(
      '[class*="label"], [class*="name"], [data-testid*="name"]',
    )?.textContent?.trim() ?? row.textContent?.trim();
  const dialogName = dialog
    .querySelector<HTMLElement>(
      '.feature-dialog-title, .ns-dialog-title, [class*="dialog-title"]',
    )
    ?.textContent?.trim();

  return { featureId, name: rowName || dialogName || null };
}

function unwrapFeature(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const message = record.message;
  return message && typeof message === "object" && !Array.isArray(message)
    ? (message as Record<string, unknown>)
    : record;
}

function isSketchFeature(
  original: Record<string, unknown>,
  feature: Record<string, unknown>,
): boolean {
  if (feature.featureType === "newSketch") return true;
  if (original.typeName === "BTMSketch" || feature.typeName === "BTMSketch")
    return true;
  const btType = feature.btType ?? original.btType;
  return typeof btType === "string" && btType.startsWith("BTMSketch");
}

export function findSketchDefinition(
  featuresResponse: unknown,
  featureId: string,
): unknown | null {
  if (
    !featuresResponse ||
    typeof featuresResponse !== "object" ||
    Array.isArray(featuresResponse) ||
    !Array.isArray((featuresResponse as { features?: unknown }).features)
  )
    return null;

  const matches = (featuresResponse as { features: unknown[] }).features.filter(
    (entry) => unwrapFeature(entry)?.featureId === featureId,
  );
  if (matches.length !== 1) return null;

  const original = matches[0];
  const feature = unwrapFeature(original);
  if (!feature || !original || typeof original !== "object") return null;
  return isSketchFeature(original as Record<string, unknown>, feature)
    ? original
    : null;
}

type CollectionOptions = {
  toolbarType?: OnshapeToolbarMode | null;
  currentTool?: string | null;
};

function contextScope(opts?: CollectionOptions): "sketch" | "document" {
  const sketchDialogOpen = Boolean(
    document.querySelector('#feature-dialog[feature-type="newSketch"]'),
  );
  return opts?.toolbarType === "Sketch" || sketchDialogOpen
    ? "sketch"
    : "document";
}

function collectSource(opts?: CollectionOptions): ContextSource {
  return {
    capturedAt: new Date().toISOString(),
    url: window.location.href,
    ids: parseOnshapeUrl(window.location.href),
    documentTitle: document.title,
    documentName: getDocumentName(),
    elementName: getActiveElementName(),
    toolbarType: opts?.toolbarType ?? null,
    currentTool: opts?.currentTool ?? null,
    featureDialogOpen: Boolean(document.querySelector("#feature-dialog")),
  };
}

export async function collectAiContext(
  opts?: CollectionOptions,
): Promise<DocumentContextSnapshot | SketchContextSnapshot> {
  const sketchIdentity = getActiveSketchIdentity();
  const scope = contextScope(opts);
  const source = collectSource(opts);
  if (scope === "sketch") {
    const [selections, activeSketch] = await Promise.all([
      getCurrentSelections().catch(() => []),
      readPage("active-sketch").catch(() => null),
    ]);
    return {
      ...source,
      scope,
      selections: selections.filter(
        ({ kind }) => kind === "sketch" || kind === "sketch-entity",
      ),
      sketch: {
        featureId: sketchIdentity?.featureId ?? null,
        name: sketchIdentity?.name ?? null,
        definition:
          sketchIdentity && activeSketch?.featureId === sketchIdentity.featureId
            ? activeSketch.definition
            : null,
      },
    };
  }

  const [selections, model] = await Promise.all([
    getCurrentSelections().catch(() => []),
    readPage("model").catch(() => ({ features: null, variables: null })),
  ]);

  return {
    ...source,
    scope,
    selections,
    features: collectFeatureList(),
    variables: collectVariables(),
    model,
    viewport: collectViewportContext(),
  };
}

export async function collectTopologyContext(
  opts?: CollectionOptions,
): Promise<TopologyContextSnapshot | SketchContextSnapshot> {
  if (contextScope(opts) === "sketch") {
    const sketch = await collectAiContext(opts);
    if (sketch.scope === "sketch") return sketch;
  }
  const source = collectSource(opts);
  const [selections, topology] = await Promise.all([
    getCurrentSelections().catch(() => []),
    readPage("topology-model", 32_000),
  ]);
  return {
    ...source,
    scope: "topology",
    selections,
    topology,
  };
}

export function collectContext(
  mode: ContextCopyMode,
  opts?: CollectionOptions,
): Promise<AiContextSnapshot> {
  return mode === "detailed"
    ? collectAiContext(opts)
    : collectTopologyContext(opts);
}

function formatSource(
  snapshot: AiContextSnapshot,
  heading: "Document" | "Source",
): string[] {
  const lines = [
    `## ${heading}`,
    `- URL: ${snapshot.url}`,
    `- Title: ${snapshot.documentTitle}`,
  ];
  if (snapshot.documentName) lines.push(`- Document: ${snapshot.documentName}`);
  if (snapshot.elementName)
    lines.push(`- Active element: ${snapshot.elementName}`);
  if (snapshot.ids.documentId)
    lines.push(`- Document ID: ${snapshot.ids.documentId}`);
  if (snapshot.ids.referenceId)
    lines.push(
      `- ${snapshot.ids.referenceType === "w" ? "Workspace" : snapshot.ids.referenceType === "v" ? "Version" : "Microversion"} ID: ${snapshot.ids.referenceId}`,
    );
  if (snapshot.ids.elementId)
    lines.push(`- Element ID: ${snapshot.ids.elementId}`);
  return lines;
}

function formatNativeDataCompactionSummary(
  scope: "document" | "sketch",
  semantic = false,
): string[] {
  return [
    semantic ? "## Detailed JSON translation" : "## Native data compaction",
    semantic
      ? "The definitions below are translated semantic JSON for reading, not an Onshape API request payload. BTM transport envelopes are removed when their meaning is preserved."
      : `The native ${scope === "sketch" ? "sketch definition" : "Part Studio definitions"} below ${scope === "sketch" ? "is" : "are"} intentionally shortened. The following data is removed:`,
    ...(semantic
      ? [
          "- `parameterId` becomes a key in a `parameters` object. Boolean and string parameters become scalar values; quantities become their expression strings; enums become `{\"enum\": enumName, \"value\": value}`.",
          "- A query list containing one plain individual geometry query becomes `{\"QueryList\": id}` or `{\"QueryList\": [ids]}`. Geometry IDs retain their exact spelling, case, order, and duplicates.",
          "- Redundant BTM `typeName`/`btType` and `message` wrapping is removed. Geometry and other payloads without a semantic discriminator retain a short `kind`; unknown variants retain their type identity.",
          "- Structured or multiple query records, duplicate or missing parameter IDs, unknown fields, and wrapper/payload collisions retain a structural representation. Collisions use `$type`, `$message`, and `$wrapper` fields.",
          "The existing shortening rules also remove the following data:",
        ]
      : []),
    "- Numeric `type` when the readable `typeName` is present.",
    "- The root `parameters` field of every sketch feature.",
    "- Metadata fields: `nodeId`, `hasUserCode`, `namespace`, `libraryRelationType`, `parameterName`, `index`, `filter`, and `helpParameters`.",
    "- Empty or unavailable values: `null`, `undefined`, empty strings, empty arrays, empty objects, and query-list parameters with no queries.",
    "- Quantity metadata `units`, normalized `value`, and `isInteger` when a nonempty `expression` is present.",
    "- Annotation-only sketch parameters: `labelRatio`, `labelAngle`, and `labelDistance`.",
    "- Inactive constraint offset groups: `hasOffsetDataN`, `offsetOrientationN`, and `offsetDistanceN` when `hasOffsetDataN` is false.",
    "- Inactive pierce data: `hasPierceParameter` and `pierceParameter` when `hasPierceParameter` is false.",
  ];
}

function formatSketchContext(
  snapshot: SketchContextSnapshot,
  mode: ContextCopyMode,
): string {
  const sketchSelections = snapshot.selections.filter(
    ({ kind }) => kind === "sketch" || kind === "sketch-entity",
  );
  const lines = [
    "# Onshape Sketch Context",
    "",
    `Captured: ${snapshot.capturedAt}`,
    "",
    ...formatSource(snapshot, "Source"),
    "",
    "## Current sketch",
    `- Workspace mode: ${snapshot.toolbarType ?? "unknown"}`,
    `- Active tool: ${snapshot.currentTool ?? "none"}`,
    `- Feature dialog open: ${snapshot.featureDialogOpen ? "yes" : "no"}`,
    `- Feature ID: ${snapshot.sketch.featureId ?? "unavailable"}`,
    `- Sketch name: ${snapshot.sketch.name ?? "unavailable"}`,
  ];

  lines.push("", "## Current sketch selection");
  if (sketchSelections.length) {
    for (const selection of sketchSelections) {
      const detail = [
        selection.kind,
        "name" in selection ? selection.name : null,
        selection.id,
      ]
        .filter(Boolean)
        .join(" — ");
      lines.push(`- ${detail}`);
    }
  } else {
    lines.push("- (none reported; selection data may be unavailable)");
  }

  lines.push(
    "",
    ...formatNativeDataCompactionSummary("sketch", mode === "detailed"),
  );

  lines.push(
    "",
    mode === "detailed"
      ? "## Translated sketch definition"
      : "## Native sketch definition",
  );
  if (snapshot.sketch.definition !== null) {
    lines.push("```json");
    lines.push(
      stringifyContextJson(
        mode === "detailed"
          ? translateDetailedDefinition(
              compactModelDefinition(snapshot.sketch.definition),
            )
          : compactModelDefinition(snapshot.sketch.definition),
      ),
    );
    lines.push("```");
  } else {
    lines.push("- Active sketch definition unavailable.");
  }
  lines.push(
    "",
    "---",
    "The above is context about my current Onshape sketch. I will follow up with my specific question — please wait for it.",
  );
  return lines.join("\n");
}

function formatDocumentContext(snapshot: DocumentContextSnapshot): string {
  const lines: string[] = [
    "# Onshape Detailed Context",
    "",
    `Captured: ${snapshot.capturedAt}`,
    "",
    ...formatSource(snapshot, "Document"),
  ];

  lines.push("", "## State");
  lines.push(`- Workspace mode: ${snapshot.toolbarType ?? "unknown"}`);
  lines.push(`- Active tool: ${snapshot.currentTool ?? "none"}`);
  lines.push(
    `- Feature dialog open: ${snapshot.featureDialogOpen ? "yes" : "no"}`,
  );

  lines.push("", "## Current selection");
  if (snapshot.selections.length) {
    for (const s of snapshot.selections) {
      const detail = [s.kind, "name" in s ? s.name : null, s.id]
        .filter(Boolean)
        .join(" — ");
      lines.push(`- ${detail}`);
    }
  } else {
    lines.push("- (none reported; selection data may be unavailable)");
  }

  lines.push("", "## Viewport");
  lines.push(`- View orientation/preset: ${snapshot.viewport.camera.namedView ?? "unknown"}`);
  if (snapshot.viewport.camera.position) {
    lines.push(`- Camera position: ${snapshot.viewport.camera.position.join(", ")}`);
    lines.push(`- Camera target: ${snapshot.viewport.camera.target?.join(", ") ?? "unknown"}`);
    lines.push(`- Camera up: ${snapshot.viewport.camera.up?.join(", ") ?? "unknown"}`);
  } else {
    lines.push("- Camera coordinates and projection: unavailable from Onshape's exposed page state");
  }
  if (snapshot.viewport.canvas) {
    const { x, y, width, height } = snapshot.viewport.canvas;
    lines.push(`- Visible modeling canvas: ${width} × ${height} CSS px at (${x}, ${y})`);
  } else {
    lines.push("- Visible modeling canvas: unavailable");
  }
  if (snapshot.viewport.visiblePanels.length) {
    lines.push("- Visible panels:");
    for (const panel of snapshot.viewport.visiblePanels)
      lines.push(`  - ${panel.label}: ${panel.width} × ${panel.height} CSS px at (${panel.x}, ${panel.y})`);
  } else {
    lines.push("- Visible panels: none detected");
  }

  if (snapshot.variables.length) {
    lines.push("", "## Variables");
    for (const v of snapshot.variables) lines.push(`- ${v}`);
  }

  if (snapshot.features.length) {
    lines.push("", "## Feature list");
    for (const f of snapshot.features) lines.push(`- ${f}`);
  }

  lines.push("", ...formatNativeDataCompactionSummary("document", true));

  lines.push("", "## Reconstruction data");
  lines.push(
    "The following translated Part Studio definition data retains the feature history, meaningful feature parameters, sketch geometry/constraints, references, and variables.",
  );
  if (snapshot.model.features !== null) {
    lines.push("", "### Translated feature definitions", "```json");
    lines.push(
      stringifyContextJson(
        translateDetailedDefinition(compactModelDefinition(snapshot.model.features)),
      ),
    );
    lines.push("```");
  } else {
    lines.push("- Native feature definitions unavailable in this document state.");
  }
  if (snapshot.model.variables !== null) {
    lines.push("", "### Translated variable definitions", "```json");
    lines.push(
      stringifyContextJson(
        translateDetailedDefinition(compactModelDefinition(snapshot.model.variables)),
      ),
    );
    lines.push("```");
  } else {
    lines.push("- Native variable definitions unavailable in this document state.");
  }

  lines.push(
    "",
    "---",
    "The above is context about my current Onshape document. I will follow up with my specific question — please wait for it.",
  );

  return lines.join("\n");
}

function topologyFeatureDefinition(
  evaluation: TopologyFeatureEvaluation,
): DetailedJson {
  const feature = unwrapFeature(evaluation.definition);
  if (!feature) return null;
  const translated = translateDetailedDefinition(
    compactModelDefinition({
      typeName: "BTMFeature",
      message: {
        featureId: evaluation.featureId,
        name: evaluation.name,
        featureType: evaluation.featureType,
        suppressed: evaluation.suppressed,
        parameters: feature.parameters,
      },
    }),
  );
  if (!translated || typeof translated !== "object" || Array.isArray(translated))
    return translated;
  const parameters = translated.parameters;
  if (!parameters || typeof parameters !== "object" || Array.isArray(parameters))
    return translated;
  const retainedParameters = Object.fromEntries(
    Object.entries(parameters).filter(([id, value]) => {
      if (
        !value || typeof value !== "object" || Array.isArray(value) ||
        Object.keys(value).length !== 1 || !Object.hasOwn(value, "QueryList")
      )
        return true;
      const ids = typeof value.QueryList === "string"
        ? [value.QueryList]
        : value.QueryList;
      if (
        !Array.isArray(ids) || ids.length === 0 ||
        !ids.every((entry) => typeof entry === "string") ||
        new Set(ids).size !== ids.length || !Object.hasOwn(evaluation.inputRoles, id)
      )
        return true;
      const role = evaluation.inputRoles[id];
      return role.length !== ids.length ||
        ids.some((entry, index) => entry !== role[index]);
    }),
  );
  const { parameters: _parameters, ...definition } = translated;
  return Object.keys(retainedParameters).length
    ? { ...definition, parameters: retainedParameters }
    : definition;
}

function formatTopologyContext(snapshot: TopologyContextSnapshot): string {
  const lines: string[] = [
    "# Onshape Topology Context",
    "",
    `Captured: ${snapshot.capturedAt}`,
    "",
    ...formatSource(snapshot, "Document"),
    "",
    "## Representation",
    "- Native feature parameters and variables use semantic JSON: safe BTM transport wrappers are removed, while ambiguous or unknown forms retain type identity.",
    "- This is rollback-scoped evaluated topology, not a semantic interpretation of the model.",
    "- `surfaceDefinition.surfaceType` and `curveDefinition.curveType` are Onshape evaluator classifications. For example, `CYLINDER` describes an underlying face surface and does not mean the overall model is a cylinder.",
    "- Transient IDs are meaningful only within the graph's `rollbackBarIndex`.",
    "- Coordinates, lengths, and radii are in metres; areas are in square metres; direction vectors are unitless.",
    "- Raw sketch entities and constraints are omitted. Downstream features retain the evaluated regions and topology they consume.",
    "- `createdByFeature` is Onshape's direct attribution. `unmatchedTopology` contains counts only and may include transient-ID churn; it does not claim that every unmatched ID is newly created or deleted geometry.",
    "- Adjacency IDs are included only when their definitions are present in the same graph; omitted adjacency is reported by count.",
    "",
    "## State",
    `- Workspace mode: ${snapshot.toolbarType ?? "unknown"}`,
    `- Active tool: ${snapshot.currentTool ?? "none"}`,
    `- Feature dialog open: ${snapshot.featureDialogOpen ? "yes" : "no"}`,
    "",
    "## Current selection",
  ];
  if (snapshot.selections.length) {
    for (const selection of snapshot.selections) {
      const detail = [
        selection.kind,
        "name" in selection ? selection.name : null,
        selection.id,
      ]
        .filter(Boolean)
        .join(" — ");
      lines.push(`- ${detail}`);
    }
  } else {
    lines.push("- (none reported; selection data may be unavailable)");
  }

  lines.push("", "## Collection status");
  if (snapshot.topology.sourceMicroversion)
    lines.push(`- Source microversion: ${snapshot.topology.sourceMicroversion}`);
  const { featureCount, entityCount, characterCount } =
    snapshot.topology.truncated;
  lines.push(
    `- Truncated features: ${featureCount}`,
    `- Truncated entity definitions: ${entityCount}`,
    `- Characters over serialization limit: ${characterCount}`,
  );
  if (snapshot.topology.warnings.length) {
    lines.push("- Warnings:");
    for (const warning of snapshot.topology.warnings)
      lines.push(`  - ${warning}`);
  } else {
    lines.push("- Warnings: none");
  }

  if (snapshot.topology.variables !== null) {
    lines.push("", "## Variables", "```json");
    lines.push(
      stringifyContextJson(
        translateDetailedDefinition(compactModelDefinition(snapshot.topology.variables)),
      ),
    );
    lines.push("```");
  }

  const featureData = snapshot.topology.features.map((evaluation) => ({
    index: evaluation.index,
    feature: topologyFeatureDefinition(evaluation),
    status: evaluation.status,
    inputRoles: evaluation.inputRoles,
    affectedInputs: evaluation.affectedInputs,
    resultingNeighborhood: evaluation.resultingNeighborhood,
    createdByFeature: evaluation.createdByFeature,
    unmatchedTopology: evaluation.unmatchedTopology,
    warnings: evaluation.warnings,
  }));
  lines.push("", "## Feature topology", "```json");
  lines.push(stringifyContextJson(featureData));
  lines.push("```");
  if (snapshot.topology.currentSelection) {
    lines.push("", "## Evaluated current selection", "```json");
    lines.push(stringifyContextJson(snapshot.topology.currentSelection));
    lines.push("```");
  }

  lines.push(
    "",
    "---",
    "The above is evaluated context about my current Onshape document. I will follow up with my specific question — please wait for it.",
  );
  return lines.join("\n");
}

export function formatContextAsMarkdown(
  snapshot: AiContextSnapshot,
  { mode = "topology" }: { mode?: ContextCopyMode } = {},
): string {
  if (snapshot.scope === "sketch") return formatSketchContext(snapshot, mode);
  return snapshot.scope === "topology"
    ? formatTopologyContext(snapshot)
    : formatDocumentContext(snapshot);
}

function getContextCopyWarning(snapshot: AiContextSnapshot): string | null {
  if (snapshot.scope === "sketch") {
    return snapshot.sketch.definition === null
      ? "Partial context copied. Could not retrieve the active sketch definition."
      : null;
  }
  if (snapshot.scope === "document") {
    const missing = [];
    if (snapshot.model.features === null) missing.push("feature");
    if (snapshot.model.variables === null) missing.push("variable");
    return missing.length
      ? `Partial context copied. Could not retrieve native ${missing.join(" and ")} definitions.`
      : null;
  }
  const { features, variables, warnings } = snapshot.topology;
  return variables === null || warnings.length > 0 || features.some(
    (feature) => !feature.suppressed && feature.featureType !== "newSketch" &&
      feature.warnings.length > 0,
  )
    ? "Context copied with a collection warning. Some topology or variable data may be missing."
    : null;
}

export async function collectContextCopy(
  mode: ContextCopyMode,
  opts?: CollectionOptions,
): Promise<ContextCopy> {
  const snapshot = await collectContext(mode, opts);
  return {
    markdown: formatContextAsMarkdown(snapshot, { mode }),
    warning: getContextCopyWarning(snapshot),
  };
}

export function showToast(message: string, warning = false): void {
  const toast = document.createElement("div");
  toast.setAttribute("role", warning ? "alert" : "status");
  toast.textContent = message;
  Object.assign(toast.style, {
    position: "fixed",
    bottom: "24px",
    left: "50%",
    transform: "translateX(-50%)",
    padding: "8px 16px",
    background: "rgba(18, 21, 29, 0.95)",
    color: "#f8fafc",
    borderRadius: "8px",
    border: "1px solid #2b3445",
    fontSize: "13px",
    zIndex: "999999",
    pointerEvents: "none",
    opacity: "0",
    transition: "opacity 150ms ease",
  });
  document.body.appendChild(toast);
  requestAnimationFrame(() => {
    toast.style.opacity = "1";
  });
  window.setTimeout(() => {
    toast.style.opacity = "0";
    window.setTimeout(() => toast.remove(), 200);
  }, warning ? 6500 : 2200);
}

export async function writeClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const textarea = document.createElement("textarea");
      textarea.value = text;
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.select();
      const ok = document.execCommand("copy");
      textarea.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

const CONTEXT_URL_MAX_LENGTH = 6000;

export function buildChatbotUrl(template: string, context: string): string {
  if (!template.includes("{context}")) return template;

  const separatorIndex = template.indexOf("{context}");
  const prefix = template.slice(0, separatorIndex);
  const suffix = template.slice(separatorIndex + "{context}".length);
  const budget = Math.max(
    0,
    CONTEXT_URL_MAX_LENGTH - prefix.length - suffix.length,
  );

  let encoded = encodeURIComponent(context.toWellFormed());
  while (encoded.length > budget && context.length > 0) {
    context = context.slice(0, Math.floor(context.length * 0.8));
    encoded = encodeURIComponent(context.toWellFormed());
  }

  return `${prefix}${encoded}${suffix}`;
}

export async function copyAiContextToClipboard(
  opts?: CollectionOptions & { mode?: ContextCopyMode },
): Promise<boolean> {
  const mode = opts?.mode ?? "topology";
  const [{ markdown, warning }, chatbotUrl, openAfterCopy] = await Promise.all([
    collectContextCopy(mode, opts),
    getStorageItem("aiChatbotUrl"),
    getStorageItem("aiOpenAfterCopy"),
  ]);

  const ok = await writeClipboard(markdown);
  showToast(
    ok
      ? warning ?? (mode === "detailed"
        ? "Native feature data copied"
        : "Topology context copied")
      : mode === "detailed"
        ? "Could not copy native feature data"
        : "Could not copy topology context",
    ok && warning !== null,
  );

  if (ok && !warning && openAfterCopy && chatbotUrl) {
    try {
      const url = new URL(buildChatbotUrl(chatbotUrl, markdown));
      if (url.protocol === "https:" || url.protocol === "http:")
        window.open(url.href, "_blank", "noopener,noreferrer");
    } catch {
      showToast(
        mode === "detailed"
          ? "Native feature data copied; chatbot URL is invalid"
          : "Topology context copied; chatbot URL is invalid",
      );
    }
  }

  return ok;
}
