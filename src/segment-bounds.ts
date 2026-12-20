type Point = { x: number; y: number };

// Evaluate extrema after the affine transform, so rotated and nonuniformly
// scaled curves have tight world-space bounds.
export function segmentEnvelopePoints(segment: any, map: (p: Point) => Point): Point[] {
  const start = map({ x: segment.x1, y: segment.y1 });
  const end = map({ x: segment.x2, y: segment.y2 });
  const result = [start, end];
  const interior = (t: number) => Number.isFinite(t) && t > 0 && t < 1;
  if (segment.type === "quadratic" || segment.type === "cubic") {
    const controls = segment.type === "quadratic"
      ? [start, map({ x: segment.cpx, y: segment.cpy }), end]
      : [start, map({ x: segment.cp1x, y: segment.cp1y }), map({ x: segment.cp2x, y: segment.cp2y }), end];
    const roots: number[] = [];
    for (const axis of ["x", "y"] as const) {
      const p = controls.map(v => v[axis]);
      if (p.length === 3) {
        const d = p[0] - 2 * p[1] + p[2];
        if (d !== 0) roots.push((p[0] - p[1]) / d);
      } else {
        const a = -p[0] + 3 * p[1] - 3 * p[2] + p[3];
        const b = 2 * (p[0] - 2 * p[1] + p[2]);
        const c = p[1] - p[0];
        if (a === 0) { if (b !== 0) roots.push(-c / b); }
        else {
          const d = b * b - 4 * a * c;
          if (d >= 0) {
            const q = -0.5 * (b + (b < 0 ? -1 : 1) * Math.sqrt(d));
            if (q === 0) roots.push(-b / (2 * a));
            else roots.push(q / a, c / q);
          }
        }
      }
    }
    for (const t of roots.filter(interior)) {
      let values = controls;
      while (values.length > 1) values = values.slice(1).map((p, i) => ({
        x: values[i].x * (1 - t) + p.x * t, y: values[i].y * (1 - t) + p.y * t,
      }));
      result.push(values[0]);
    }
  } else if (segment.type === "arc") {
    const { cx, cy, radius, sweep } = segment;
    const a = Math.atan2(segment.y1 - cy, segment.x1 - cx);
    let b = Math.atan2(segment.y2 - cy, segment.x2 - cx);
    if (sweep === 1 && b < a) b += 2 * Math.PI;
    if (sweep === 0 && b > a) b -= 2 * Math.PI;
    const center = map({ x: cx, y: cy });
    const px = map({ x: cx + radius, y: cy }), py = map({ x: cx, y: cy + radius });
    const u = { x: px.x - center.x, y: px.y - center.y }, v = { x: py.x - center.x, y: py.y - center.y };
    for (const angle of [Math.atan2(v.x, u.x), Math.atan2(v.y, u.y)]) {
      for (let k = -3; k <= 3; k++) {
        const t = angle + k * Math.PI;
        if (t > Math.min(a, b) && t < Math.max(a, b)) result.push({
          x: center.x + u.x * Math.cos(t) + v.x * Math.sin(t),
          y: center.y + u.y * Math.cos(t) + v.y * Math.sin(t),
        });
      }
    }
  }
  return result;
}
