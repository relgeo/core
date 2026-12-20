import { ClipperBooleanEngine, normalizeClosedShape, polyToSegments, type PolyWithHoles } from "@relgeo/geometry";
import type { RelGeoDocument, ResolvedObject } from "../types";
import { convertFromPx, convertToPx } from "../units";
import type { ResolveContext } from "./types";
import { ResolveError } from "./types";
import { getAnchorValue } from "./anchors";

// These nodes exist only in the resolution graph. They are never accepted as DSL objects.
type EffectTools = { union: string[]; subtract: string[] };
type InternalNode =
  | { type: "__effectTool"; component: string; child: string }
  | { type: "__effectResult"; source: string; collection: boolean } & EffectTools;

export function componentHasTargetEffects(doc: RelGeoDocument, name: string, seen = new Set<string>()): boolean {
  if (seen.has(name)) return false;
  seen.add(name);
  const definition = doc.components?.[name];
  return !!definition && (!!Object.keys(definition.effects ?? {}).length ||
    Object.values(definition.objects ?? {}).some(object =>
      object.type === "component" && componentHasTargetEffects(doc, object.use, seen)));
}

const anchorNames = "center|centerX|centerY|topLeft|topRight|bottomLeft|bottomRight|topCenter|bottomCenter|centerLeft|centerRight|left|right|top|bottom|start|end|x|y|width|height";
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\$&");

function fail(message: string, path: string): never {
  throw new ResolveError(message, "INVALID_VALUE", undefined, path);
}

/** Split source geometry from the public result in the graph before sorting it. */
export function prepareTargetEffects(
  doc: RelGeoDocument,
  externalObjects?: Record<string, ResolvedObject>,
  parameterValues?: Record<string, unknown>,
): {
  doc: RelGeoDocument; hidden: Set<string>; rewrite: (value: any) => any;
} {
  const original = doc.objects || {};
  const objects: Record<string, any> = { ...original };
  const hidden = new Set<string>();
  const aliases = new Map<string, string>();
  const effects = new Map<string, EffectTools>();
  const bindings = new Map<string, Record<string, unknown>>();
  const alias = (id: string) => {
    let name = aliases.get(id);
    if (!name) {
      name = `__rg_source_${id}`;
      if (Object.prototype.hasOwnProperty.call(original, name)) fail("Reserved effect node name", `objects.${id}`);
      aliases.set(id, name);
      hidden.add(name);
    }
    return name;
  };
  const parameterValue = (value: any): any => {
    if (typeof value !== "string") return value;
    if (parameterValues && Object.prototype.hasOwnProperty.call(parameterValues, value)) {
      return parameterValues[value];
    }
    const p = doc.parameters?.[value] as any;
    return p && typeof p === "object" && "default" in p ? p.default : value;
  };
  const expand = (id: string, path: string, seen: Set<string>): string[] => {
    if (!original[id]) fail(`Unknown effect target "${id}"`, path);
    if (seen.has(id)) fail(`Circular target collection "${id}"`, path);
    const obj: any = original[id];
    if (obj.type === "collection") {
      alias(id);
      const next = new Set(seen).add(id);
      if (!Array.isArray(obj.children)) fail("Target collection requires children", path);
      return obj.children.flatMap((child: unknown) => {
        if (typeof child !== "string") fail("Target collection must contain object references", path);
        return expand(child, path, next);
      });
    }
    alias(id);
    return [id];
  };
  // Walk nested component definitions as well. A nested effect can bind to
  // a parameter of its enclosing instance. Local targets are handled when
  // that enclosing component is resolved.
  for (const [id, obj] of Object.entries(original)) {
    if (obj.type !== "component") continue;
    const rootDefinition = doc.components?.[obj.use];
    if (!rootDefinition) continue;
    const bound: Record<string, unknown> = {};
    type Binding = { value: any; rootParam?: string };
    const rootEnv = new Map<string, Binding>();
    for (const [name, definition] of Object.entries(rootDefinition.parameters ?? {})) {
      const param = definition as any;
      rootEnv.set(name, {
        value: parameterValue(obj.params?.[name] ?? (param && typeof param === "object" ? param.default : param)),
        rootParam: name,
      });
    }
    const visit = (
      definition: NonNullable<typeof rootDefinition>,
      env: Map<string, Binding>,
      prefix: string,
      ancestors: Set<string>,
    ) => {
      for (const [name, effect] of Object.entries(definition.effects ?? {})) {
        const path = `objects.${id}.params.${effect.target}`;
        const param = definition.parameters?.[effect.target] as any;
        if (!param || !["objectRef", "array", "collection"].includes(param.type)) {
          fail(`Effect "${name}" must target a reference parameter`, path);
        }
        if (!["union", "subtract"].includes(effect.operation) || !Array.isArray(effect.tools) || !effect.tools.length) {
          fail(`Invalid effect "${name}"`, path);
        }
        const binding = env.get(effect.target);
        // A local binding belongs to the enclosing component's own graph.
        if (prefix && !binding?.rootParam) continue;
        const value = binding?.value;
        const refs: unknown[] = Array.isArray(value) ? value : [value];
        if (!refs.length || refs.some(ref => typeof ref !== "string" || !ref.trim())) {
          fail(`Effect target "${effect.target}" requires object references`, path);
        }
        // External references in a nested graph were already handled by
        // its enclosing graph. The caller supplies these through parameters.
        if (prefix === "" && refs.every(ref => typeof ref === "string" && !original[ref] && externalObjects?.[ref])) {
          continue;
        }
        const targets = refs.flatMap(ref => expand(ref as string, path, new Set()));
        if (new Set(targets).size !== targets.length) fail("Duplicate effect target reference", path);
        const toolIds = effect.tools.map((child: string) => {
          if (!definition.objects?.[child]) fail(`Unknown component effect tool "${child}"`, path);
          const childPath = prefix ? `${prefix}.${child}` : child;
          const toolId = `__rg_tool_${id}_${childPath}`;
          if (original[toolId]) fail("Reserved effect node name", path);
          objects[toolId] = { type: "__effectTool", component: id, child: childPath } satisfies InternalNode;
          hidden.add(toolId);
          return toolId;
        });
        for (const target of targets) {
          const entry = effects.get(target) ?? { union: [], subtract: [] };
          entry[effect.operation].push(...toolIds);
          effects.set(target, entry);
        }
        const sourceRef = (ref: unknown): unknown => {
          if (Array.isArray(ref)) return ref.map(sourceRef);
          return typeof ref === "string" ? alias(ref) : ref;
        };
        if (binding?.rootParam) bound[binding.rootParam] = sourceRef(value);
      }
      for (const [childId, child] of Object.entries(definition.objects ?? {})) {
        if (child.type !== "component" || ancestors.has(child.use)) continue;
        const nested = doc.components?.[child.use];
        if (!nested) continue;
        const nestedEnv = new Map<string, Binding>();
        for (const [name, definition] of Object.entries(nested.parameters ?? {})) {
          const param = definition as any;
          const raw = child.params?.[name] ?? (param && typeof param === "object" ? param.default : param);
          const inherited = typeof raw === "string" ? env.get(raw) : undefined;
          nestedEnv.set(name, inherited ?? { value: raw });
        }
        visit(nested, nestedEnv, prefix ? `${prefix}.${childId}` : childId, new Set([...ancestors, child.use]));
      }
    };
    visit(rootDefinition, rootEnv, "", new Set([obj.use]));
    if (Object.keys(bound).length) bindings.set(id, bound);
  }
  if (!effects.size) return { doc, hidden, rewrite: value => value };

  // Anchors always read the source. Bare references continue to read the result.
  const anchorPatterns = [...aliases].map(([id, source]) => ({
    pattern: new RegExp(`\\b${escapeRegex(id)}\\.(${anchorNames})\\b`, "g"), source,
  }));
  const rewrite = (value: any): any => {
    if (typeof value === "string") {
      let text = value;
      for (const { pattern, source } of anchorPatterns) text = text.replace(pattern, `${source}.$1`);
      return text;
    }
    if (Array.isArray(value)) return value.map(rewrite);
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, rewrite(v)]));
    return value;
  };
  for (const [id, obj] of Object.entries(original)) objects[id] = rewrite(obj);
  for (const [id, bound] of bindings) {
    objects[id].params = { ...objects[id].params, ...bound };
  }
  for (const [id, source] of aliases) {
    const sourceObj: any = rewrite(original[id]);
    if (sourceObj.type === "collection") sourceObj.children = sourceObj.children.map((child: string) => aliases.get(child) ?? child);
    objects[source] = sourceObj;
  }
  for (const [id, effect] of effects) {
    const source = aliases.get(id)!;
    objects[id] = { type: "__effectResult", source, collection: ["repeat", "divide"].includes((original[id] as any).type), ...effect } satisfies InternalNode;
  }
  const lowered = { ...doc, objects, derived: rewrite(doc.derived), constraints: rewrite(doc.constraints),
    views: rewrite(doc.views), sheets: rewrite(doc.sheets) } as RelGeoDocument;
  return { doc: lowered, hidden, rewrite };
}

export function resolveEffectTool(id: string, node: Extract<InternalNode, { type: "__effectTool" }>, ctx: ResolveContext): ResolvedObject {
  const component = ctx.objects[node.component];
  const child = component && ctx.objects[`${component.id}.${node.child}`];
  if (!component || !child) fail(`Cannot resolve tool ${node.component}.${node.child}`, `objects.${node.component}`);
  const parts = node.child.split(".");
  const parents = parts.slice(0, -1).map((_, index) =>
    ctx.objects[`${component.id}.${parts.slice(0, index + 1).join(".")}`]);
  return { ...child, id, transform: [
    ...(component.transform ?? []), ...parents.flatMap(parent => parent?.transform ?? []), ...(child.transform ?? []),
  ] };
}

export function resolveEffectResult(id: string, node: Extract<InternalNode, { type: "__effectResult" }>, ctx: ResolveContext): ResolvedObject {
  const source = ctx.objects[node.source];
  const engine = new ClipperBooleanEngine();
  const unit = ctx.doc?.scene?.unit ?? ctx.targetUnit;
  const curveTolerance = convertFromPx(convertToPx("0.01mm"), unit);
  const normalize = (ref: string): PolyWithHoles => {
    const obj = ctx.objects[ref];
    if (!obj) fail(`Unknown effect operand "${ref}"`, `objects.${id}`);
    return normalizeClosedShape(obj, ctx.objects, { curveTolerance });
  };
  const unions = node.union.map(normalize);
  const cuts = node.subtract.map(normalize);
  const sourceAnchors = (sourceId: string): any => {
    const original = ctx.objects[sourceId];
    const anchors: Record<string, unknown> = {};
    for (const name of [...anchorNames.split("|"), ...Object.keys(original.anchors ?? {}), ...Object.keys(original.effectAnchors ?? {})]) {
      const value = getAnchorValue(original, name, ctx);
      if (value !== undefined) anchors[name] = value;
    }
    return anchors;
  };
  const calculate = (sourceId: string, resultId: string): string[] => {
    const base = normalize(sourceId);
    const joined = unions.length ? engine.union([base, ...unions]) : [base];
    const pieces = cuts.length ? joined.flatMap(piece => engine.subtract(piece, cuts)) : joined;
    return pieces.map((piece, index) => {
      const childId = pieces.length === 1 ? resultId : `${resultId}[${index}]`;
      ctx.objects[childId] = {
        id: childId, type: "boolean", operation: cuts.length ? "subtract" : "union",
        points: piece.outer, segments: polyToSegments(piece.outer),
        holes: (piece.holes ?? []).map(ring => ({ segments: polyToSegments(ring) })),
        meta: ctx.objects[sourceId]?.meta, effectAnchors: sourceAnchors(sourceId),
      };
      return childId;
    });
  };
  if (node.collection) {
    if (source?.type !== "collection") fail("Expected a target collection", `objects.${id}`);
    const children: string[] = [];
    for (const child of source.children) {
      const childId = child.replace(node.source, id);
      const ids = calculate(child, childId);
      if (ids.length !== 1) {
        ctx.objects[childId] = { id: childId, type: "collection", children: ids, meta: ctx.objects[child]?.meta };
      }
      children.push(childId);
    }
    return { id, type: "collection", children, meta: source.meta, effectAnchors: sourceAnchors(node.source) };
  }
  const children = calculate(node.source, id);
  if (children.length === 1) return ctx.objects[id];
  return { id, type: "collection", children, meta: source.meta, effectAnchors: sourceAnchors(node.source) };
}
