import {
  applyTransformPipeline, offsetPlanarContours, sweepPlanarContours,
  polyToSegments, sampleBooleanSegments,
  type PlanarContour, type PathResolvedSegment, type ResolvedObject,
} from "@relgeo/geometry";
import type { OffsetObject, SweepObject } from "../../types";
import { evaluateExpression } from "../../evaluator";
import { convertFromPx, convertToPx, normalizeUnit } from "../../units";
import { createEvalContext } from "../eval-context";
import { ResolveError, type ResolveContext } from "../types";
import { resolvePath } from "./shapes";
import { applyObjectPlacementAndTransform, resolveCustomAnchors } from "./utils";

type Point = { x: number; y: number };
const fail = (id: string, message: string, field: string, code = "INVALID_OFFSET"): never => {
  throw new ResolveError(message, code, id, `objects.${id}.${field}`);
};

function maxScale(transforms: any[] | undefined): number {
  return (transforms ?? []).reduce((v, t) =>
    t.type === "scale" ? v * Math.max(Math.abs(t.factor[0]), Math.abs(t.factor[1])) : v, 1);
}

function ellipse(cx: number, cy: number, rx: number, ry: number, rotation: number, tolerance: number): Point[] {
  const r = Math.max(rx, ry);
  if (!(rx > 0 && ry > 0 && tolerance > 0)) throw new Error("Invalid ellipse");
  const step = 2 * Math.acos(Math.max(-1, Math.min(1, 1 - tolerance / r)));
  const n = 4 * Math.ceil(Math.max(4, Math.ceil(2 * Math.PI / Math.max(step, 1e-12))) / 4);
  if (n > 1000000) throw new Error("Curve approximation exceeds the point limit");
  const c = Math.cos(rotation), s = Math.sin(rotation);
  return Array.from({ length: n }, (_, i) => {
    const a = 2 * Math.PI * i / n, x = rx * Math.cos(a), y = ry * Math.sin(a);
    return { x: cx + x * c - y * s, y: cy + x * s + y * c };
  });
}

/** Extract ordered lines without treating holes as filled surfaces. */
export function planarSourceContours(sourceId: string, ctx: ResolveContext, tolerance: number, seen = new Set<string>()): PlanarContour[] {
  const source: any = ctx.objects[sourceId];
  if (!source) fail(sourceId, "Source is not resolved", "of", "UNKNOWN_REFERENCE");
  if (seen.has(sourceId)) fail(sourceId, "Circular planar source", "of", "CIRCULAR_DEPENDENCY");
  const next = new Set(seen).add(sourceId);
  const localTolerance = tolerance / Math.max(maxScale(source.transform), Number.MIN_VALUE);
  let contours: PlanarContour[];
  if (["clone", "translate", "rotate", "scale", "mirror", "reverse"].includes(source.type)) {
    const target = source.type === "clone" ? source.of : source.target;
    contours = planarSourceContours(target, ctx, localTolerance, next);
    if (source.type === "reverse") contours = contours.map(c => ({ ...c, points: [...c.points].reverse() }));
  } else if (source.type === "rect") {
    const { x, y, width: w, height: h } = source;
    contours = [{ closed: true, points: [{ x, y }, { x: x+w, y }, { x: x+w, y: y+h }, { x, y: y+h }] }];
  } else if (source.type === "circle" || source.type === "ellipse") {
    contours = [{ closed: true, points: ellipse(source.cx, source.cy, source.radius ?? source.rx,
      source.radius ?? source.ry, source.rotation ?? 0, localTolerance) }];
  } else if (["path", "polygon", "boolean"].includes(source.type)) {
    const points = source.segments?.length ? sampleBooleanSegments(source.segments, localTolerance) : (source.points ?? []);
    contours = [{ points, closed: source.type !== "path" || source.closed === true }];
  } else if (["line", "arc", "quadratic", "cubic"].includes(source.type)) {
    contours = [{ points: sampleBooleanSegments([source as PathResolvedSegment], localTolerance), closed: false }];
  } else {
    return fail(sourceId, `Unsupported planar source type: ${source.type}`, "of", "INVALID_OFFSET");
  }
  if (!["clone", "translate", "rotate", "scale", "mirror", "reverse"].includes(source.type)) {
    for (const hole of source.holes ?? []) {
      contours.push({ points: sampleBooleanSegments(hole.segments, localTolerance), closed: true });
    }
  }
  if (source.transform?.length) {
    contours = contours.map(c => ({ ...c, points: c.points.map(p => applyTransformPipeline(p, source.transform)) }));
  }
  return contours;
}

/** Resolve a reference in the same coordinate space as an external anchor. */
function referencedContours(sourceId: string, ctx: ResolveContext, tolerance: number): PlanarContour[] {
  const requesterAncestors = new Set<string>();
  let requester = ctx.currentObjectId;
  while (requester) {
    requesterAncestors.add(requester);
    requester = ctx.parentMap?.get(requester);
  }
  const parents: any[] = [];
  let parent = ctx.parentMap?.get(sourceId);
  while (parent && !requesterAncestors.has(parent)) {
    const object = ctx.objects[parent];
    if (object?.transform?.length) parents.push(object.transform);
    parent = ctx.parentMap?.get(parent);
  }
  const scale = parents.reduce((value, transform) => value * maxScale(transform), 1);
  return planarSourceContours(sourceId, ctx, tolerance / Math.max(scale, Number.MIN_VALUE))
    .map(contour => ({ ...contour, points: contour.points.map(point =>
      parents.reduce((p, transform) => applyTransformPipeline(p, transform), point)) }));
}

export function resolvePlanarOperation(id: string, obj: OffsetObject | SweepObject, ctx: ResolveContext): ResolvedObject {
  const evalCtx = createEvalContext(ctx);
  const valueKey = obj.type === "offset" ? "distance" : "width";
  const raw = obj.type === "offset" ? obj.distance : obj.width;
  const length = normalizeUnit(evaluateExpression(raw, evalCtx), ctx.targetUnit);
  if (!Number.isFinite(length) || (obj.type === "offset" ? length < 0 : length <= 0)) {
    fail(id, `Invalid ${valueKey}`, valueKey);
  }
  const limit = obj.miterLimit === undefined ? 4 : evaluateExpression(obj.miterLimit, evalCtx);
  if (typeof limit !== "number" || !Number.isFinite(limit) || limit < 1) fail(id, "Invalid miterLimit", "miterLimit");
  // Resolved coordinates use targetUnit, which may override scene.unit.
  const tolerance = convertFromPx(convertToPx("0.01mm"), ctx.targetUnit);
  const contours = obj.of
    ? referencedContours(obj.of, ctx, tolerance)
    : planarSourceContours(id, { ...ctx, objects: { ...ctx.objects,
        [id]: resolvePath(id, { type: "path", segments: obj.segments, closed: obj.closed } as any, ctx)
      } }, tolerance);
  let results: PlanarContour[] | ReturnType<typeof sweepPlanarContours>;
  try {
    const settings = { join: obj.join, miterLimit: limit, curveTolerance: tolerance };
    results = obj.type === "offset"
      ? offsetPlanarContours(contours, length, obj.side ?? "left", settings)
      : sweepPlanarContours(contours, length, obj.side ?? "left", settings);
  } catch (error: any) {
    return fail(id, String(error.message ?? error).replace(/^[A-Z_]+:\s*/, ""), valueKey, error.code ?? "INVALID_OFFSET");
  }
  const mode = obj.result?.mode ?? "multi";
  if (mode === "single") {
    if (!results.length) fail(id, "Operation produced no result", "result", "INVALID_COLLECTION_ACCESS");
    const pick = obj.result?.pick ?? "first";
    const value = pick === "first" ? 0 : pick === "last" ? results.length - 1 : evaluateExpression(pick, evalCtx);
    const index = typeof value === "number" && value < 0 ? results.length + value : value;
    if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= results.length) {
      fail(id, "result.pick does not select an available result", "result.pick", "INVALID_COLLECTION_ACCESS");
    }
    results = [results[index as number]] as any;
  }
  const all: Point[] = (results as any[]).flatMap(r => r.points ?? r.outer);
  let x = all[0]?.x ?? 0, y = all[0]?.y ?? 0, maxX = x, maxY = y;
  for (const p of all) {
    x = Math.min(x, p.x);
    y = Math.min(y, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  const bbox = { x, y, width: maxX - x, height: maxY - y };
  const { resolvedTransform, dx, dy } = applyObjectPlacementAndTransform(obj, bbox, ctx);
  const move = (p: Point) => ({ x: p.x + dx, y: p.y + dy });
  const makePath = (r: any, childId: string): any => {
    const points: Point[] = (r.points ?? r.outer).map(move);
    const closed = r.closed ?? true;
    const pairs = closed ? [...points, points[0]] : points;
    const segments: PathResolvedSegment[] = pairs.slice(1).map((p, i) => ({
      type: "line", x1: pairs[i].x, y1: pairs[i].y, x2: p.x, y2: p.y,
    }));
    const holes = (r.holes ?? []).map((ring: Point[]) => ({ segments: polyToSegments(ring.map(move)) }));
    return { id: childId, type: "path", points, segments, closed, holes, meta: obj.meta };
  };
  if (mode === "single") {
    const resolved = { ...makePath(results[0], id), transform: resolvedTransform };
    resolved.anchors = resolveCustomAnchors(obj, resolved, ctx, bbox);
    return resolved;
  }
  const children: string[] = [];
  (results as any[]).forEach((r, index) => {
    const childId = `${id}[${index}]`;
    ctx.objects[childId] = makePath(r, childId);
    ctx.parentMap?.set(childId, id);
    children.push(childId);
  });
  const resolved: any = { id, type: "collection", children, transform: resolvedTransform, meta: obj.meta };
  resolved.anchors = resolveCustomAnchors(obj, resolved, ctx, bbox);
  return resolved;
}
