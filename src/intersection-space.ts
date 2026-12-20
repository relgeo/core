import type { ResolvedObject } from "./types";
import { computeIntersections } from "@relgeo/geometry";

type Point = { x: number; y: number };
type MapPoint = (p: Point) => Point;

function circularScale(map: MapPoint): { scale: number; reflected: boolean } {
  const o = map({ x: 0, y: 0 }), a = map({ x: 1, y: 0 }), b = map({ x: 0, y: 1 });
  const u = { x: a.x - o.x, y: a.y - o.y }, v = { x: b.x - o.x, y: b.y - o.y };
  const uu = u.x * u.x + u.y * u.y, vv = v.x * v.x + v.y * v.y;
  const tolerance = 1e-10 * Math.max(uu, vv);
  if (uu === 0 || Math.abs(uu - vv) > tolerance || Math.abs(u.x * v.x + u.y * v.y) > tolerance) {
    const error = new Error("UNSUPPORTED_FEATURE: intersection of differently scaled circular boundaries is unavailable");
    Object.assign(error, { code: "UNSUPPORTED_FEATURE" });
    throw error;
  }
  return { scale: Math.sqrt(uu), reflected: u.x * v.y - u.y * v.x < 0 };
}

// Convert boundaries into the common intersection frame. A circular operand
// can be used as the frame even when its world transform is nonuniform.
export function mapIntersectionObject(object: ResolvedObject, map: MapPoint): any {
  const obj = object as any;
  const at = (x: number, y: number) => map({ x, y });
  const endpoints = (s: any) => {
    const a = at(s.x1, s.y1), b = at(s.x2, s.y2);
    return { x1: a.x, y1: a.y, x2: b.x, y2: b.y };
  };
  const segment = (s: any): any => {
    const result = { ...s, ...endpoints(s) };
    if (s.type === "quadratic") {
      const p = at(s.cpx, s.cpy);
      return { ...result, cpx: p.x, cpy: p.y };
    }
    if (s.type === "cubic") {
      const p = at(s.cp1x, s.cp1y), q = at(s.cp2x, s.cp2y);
      return { ...result, cp1x: p.x, cp1y: p.y, cp2x: q.x, cp2y: q.y };
    }
    if (s.type === "arc") {
      const { scale, reflected } = circularScale(map), c = at(s.cx, s.cy);
      const t = s.xt === undefined || s.yt === undefined ? undefined : at(s.xt, s.yt);
      return { ...result, cx: c.x, cy: c.y, radius: s.radius * scale,
        sweep: reflected ? 1 - s.sweep : s.sweep, ...(t ? { xt: t.x, yt: t.y } : {}) };
    }
    return result;
  };
  if (obj.type === "line") return { ...obj, ...endpoints(obj) };
  if (obj.type === "circle" || obj.type === "arc") {
    const { scale, reflected } = circularScale(map), c = at(obj.cx, obj.cy);
    if (obj.type === "circle") return { ...obj, cx: c.x, cy: c.y, radius: obj.radius * scale };
    const start = at(obj.cx + obj.radius * Math.cos(obj.startAngle), obj.cy + obj.radius * Math.sin(obj.startAngle));
    const end = at(obj.cx + obj.radius * Math.cos(obj.endAngle), obj.cy + obj.radius * Math.sin(obj.endAngle));
    const a = Math.atan2(start.y - c.y, start.x - c.x), b = Math.atan2(end.y - c.y, end.x - c.x);
    return { ...obj, ...endpoints(obj), cx: c.x, cy: c.y, radius: obj.radius * scale,
      startAngle: reflected ? b : a, endAngle: reflected ? a : b, sweep: reflected ? 1 - obj.sweep : obj.sweep };
  }
  if (obj.type === "rect") {
    const { x, y, width: w, height: h } = obj;
    return { ...obj, type: "polygon", points: [at(x, y), at(x + w, y), at(x + w, y + h), at(x, y + h)] };
  }
  if (obj.type === "path" || obj.type === "polygon") {
    return { ...obj, points: obj.points?.map(map), segments: obj.segments?.map(segment),
      holes: obj.holes?.map((h: any) => ({ ...h, segments: h.segments.map(segment) })) };
  }
  return obj;
}

// Split paths only when an affine map turns a circular segment into an ellipse.
// Noncircular segments can still use the existing intersection engine.
function intersectionParts(object: ResolvedObject): ResolvedObject[] {
  const o = object as any;
  if (o.type !== "path" && o.type !== "polygon") return [object];
  const points = o.points ?? [];
  const outer = o.segments?.length ? o.segments : points.slice(0, o.type === "polygon" ? points.length : -1)
    .map((p: Point, i: number) => {
      const q = points[(i + 1) % points.length];
      return { type: "line", x1: p.x, y1: p.y, x2: q.x, y2: q.y };
    });
  const segments = [...outer, ...(o.holes ?? []).flatMap((h: any) => h.segments ?? [])];
  if (!segments.length) return [object];
  return segments.map((s: any) => s.type === "arc" ? {
    ...s, id: o.id,
    startAngle: Math.atan2(s.y1 - s.cy, s.x1 - s.cx),
    endAngle: Math.atan2(s.y2 - s.cy, s.x2 - s.cx),
  } : { id: o.id, type: "path", segments: [s] });
}

export function intersectTransformedParts(
  a: ResolvedObject, b: ResolvedObject, aToB: MapPoint, bToA: MapPoint,
  aToWorld: MapPoint, bToWorld: MapPoint, label: string,
): Point[] {
  const circular = (o: ResolvedObject): o is Extract<ResolvedObject, { type: "circle" | "arc" }> =>
    o.type === "circle" || o.type === "arc";
  const boundary = (o: Extract<ResolvedObject, { type: "circle" | "arc" }>) => ({
    cx: o.cx!, cy: o.cy!, radius: o.radius!,
    ...(o.type === "arc" ? { startAngle: o.startAngle, endAngle: o.endAngle, sweep: o.sweep } : {}),
  });
  const result: Point[] = [];
  for (const left of intersectionParts(a)) for (const right of intersectionParts(b)) {
    if (circular(left) && circular(right)) {
      result.push(...intersectCircularBoundaries(boundary(left), boundary(right), aToB).map(aToWorld));
    } else if (circular(right)) {
      result.push(...computeIntersections(right, mapIntersectionObject(left, aToB), label).map(bToWorld));
    } else {
      result.push(...computeIntersections(left, mapIntersectionObject(right, bToA), label).map(aToWorld));
    }
  }
  result.sort((p, q) => Math.abs(p.x - q.x) < 1e-9 ? p.y - q.y : p.x - q.x);
  return result.filter((p, i) => !i || Math.abs(p.x - result[i - 1].x) >= 1e-9 ||
    Math.abs(p.y - result[i - 1].y) >= 1e-9);
}

type CircularBoundary = {
  cx: number; cy: number; radius: number;
  startAngle?: number; endAngle?: number; sweep?: number;
};

// Isolate real polynomial roots on [-1, 1] using the roots of the
// derivative. This also finds even-multiplicity roots at tangencies.
function boundedRoots(coefficients: number[]): number[] {
  const scale = Math.max(...coefficients.map(Math.abs));
  if (scale === 0) return [];
  const c = coefficients.map(v => v / scale);
  while (c.length > 1 && Math.abs(c[c.length - 1]) < 2e-15) c.pop();
  if (c.length <= 1) return [];
  const value = (x: number) => c.reduceRight((s, v) => s * x + v, 0);
  const critical = boundedRoots(c.slice(1).map((v, i) => v * (i + 1)));
  const knots = [-1, ...critical.filter(x => x > -1 && x < 1), 1];
  const roots: number[] = [];
  const epsilon = 8e-15;
  for (const x of knots) if (Math.abs(value(x)) <= epsilon) roots.push(x);
  for (let i = 1; i < knots.length; i++) {
    let lo = knots[i - 1], hi = knots[i], fl = value(lo), fh = value(hi);
    if (Math.abs(fl) <= epsilon || Math.abs(fh) <= epsilon || (fl < 0) === (fh < 0)) continue;
    for (let j = 0; j < 60; j++) {
      const mid = (lo + hi) / 2, fm = value(mid);
      if (fm === 0) { lo = hi = mid; break; }
      if ((fl < 0) === (fm < 0)) { lo = mid; fl = fm; } else { hi = mid; fh = fm; }
    }
    roots.push((lo + hi) / 2);
  }
  return roots.sort((a, b) => a - b);
}

function onCircularArc(p: Point, c: CircularBoundary): boolean {
  if (c.startAngle === undefined || c.endAngle === undefined) return true;
  const tau = 2 * Math.PI;
  if (Math.abs(c.endAngle - c.startAngle) >= tau - 1e-12) return true;
  const norm = (x: number) => ((x % tau) + tau) % tau;
  const a = Math.atan2(p.y - c.cy, p.x - c.cx);
  const start = c.sweep === 0 ? c.endAngle : c.startAngle;
  const end = c.sweep === 0 ? c.startAngle : c.endAngle;
  const delta = norm(a - start), span = norm(end - start);
  return delta <= span + 1e-9 || tau - delta <= 1e-9;
}

// Intersect two circles in their own coordinates, with an arbitrary affine
// map from A to B. In B's space A is an ellipse. Two bounded rational charts
// avoid the singularity of tan(theta/2) at pi.
export function intersectCircularBoundaries(
  a: CircularBoundary, b: CircularBoundary, aToB: MapPoint,
): Point[] {
  if (!(a.radius > 0 && b.radius > 0) ||
      ![a.cx, a.cy, a.radius, b.cx, b.cy, b.radius].every(Number.isFinite)) {
    const error = new Error("INVALID_INTERSECTION_INPUT: invalid circular boundary");
    Object.assign(error, { code: "INVALID_INTERSECTION_INPUT" });
    throw error;
  }
  const center = aToB({ x: a.cx, y: a.cy });
  const ux = aToB({ x: a.cx + a.radius, y: a.cy });
  const vy = aToB({ x: a.cx, y: a.cy + a.radius });
  const d = { x: center.x - b.cx, y: center.y - b.cy };
  const u = { x: ux.x - center.x, y: ux.y - center.y };
  const v = { x: vy.x - center.x, y: vy.y - center.y };
  const points: Point[] = [];
  for (const sign of [1, -1]) {
    // Numerator of B-local position minus B's center is
    // (d + sign*u) + 2*sign*v*t + (d - sign*u)*t².
    const x = [d.x + sign * u.x, 2 * sign * v.x, d.x - sign * u.x];
    const y = [d.y + sign * u.y, 2 * sign * v.y, d.y - sign * u.y];
    const c = [0, 0, 0, 0, 0];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) c[i + j] += x[i] * x[j] + y[i] * y[j];
    const r2 = b.radius * b.radius;
    c[0] -= r2; c[2] -= 2 * r2; c[4] -= r2;
    const magnitude = Math.max(r2, ...x.map(v => v * v), ...y.map(v => v * v));
    // Coincident boundaries have no discrete intersection points.
    if (Math.max(...c.map(Math.abs)) <= 8e-15 * magnitude) continue;
    for (const t of boundedRoots(c)) {
      const den = 1 + t * t;
      const p = { x: a.cx + sign * a.radius * (1 - t * t) / den,
        y: a.cy + sign * a.radius * 2 * t / den };
      const q = aToB(p);
      if (onCircularArc(p, a) && onCircularArc(q, b)) points.push(p);
    }
  }
  points.sort((p, q) => Math.abs(p.x - q.x) < 1e-9 ? p.y - q.y : p.x - q.x);
  return points.filter((p, i) => !i || Math.abs(p.x - points[i - 1].x) >= 1e-9 ||
    Math.abs(p.y - points[i - 1].y) >= 1e-9);
}
