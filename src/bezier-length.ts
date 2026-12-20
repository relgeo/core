type Point = { x: number; y: number };

// Integrate speed over the same parameter used by pointAt.
function integrateSpeed(speed: (t: number) => number, end: number, scale: number): number {
  if (end <= 0 || scale === 0) return 0;
  const simpson = (a: number, b: number, fa: number, fm: number, fb: number) =>
    (b - a) * (fa + 4 * fm + fb) / 6;
  const integrate = (a: number, b: number, fa: number, fm: number, fb: number,
    whole: number, tolerance: number, depth: number): number => {
    const m = (a + b) / 2, fl = speed((a + m) / 2), fr = speed((m + b) / 2);
    const left = simpson(a, m, fa, fl, fm), right = simpson(m, b, fm, fr, fb);
    const delta = left + right - whole;
    if (depth === 0 || Math.abs(delta) <= 15 * tolerance) return left + right + delta / 15;
    return integrate(a, m, fa, fl, fm, left, tolerance / 2, depth - 1) +
      integrate(m, b, fm, fr, fb, right, tolerance / 2, depth - 1);
  };
  let length = 0;
  for (let i = 0; i < 8; i++) {
    const a = end * i / 8, b = end * (i + 1) / 8;
    const fa = speed(a), fm = speed((a + b) / 2), fb = speed(b);
    length += integrate(a, b, fa, fm, fb, simpson(a, b, fa, fm, fb), 1e-12 * scale / 8, 22);
  }
  return length;
}

export function quadraticLength(a: Point, b: Point, c: Point, t = 1): number {
  const scale = Math.hypot(b.x - a.x, b.y - a.y) + Math.hypot(c.x - b.x, c.y - b.y);
  return integrateSpeed(u => Math.hypot(
    2 * ((1 - u) * (b.x - a.x) + u * (c.x - b.x)),
    2 * ((1 - u) * (b.y - a.y) + u * (c.y - b.y))), t, scale);
}

export function cubicLength(a: Point, b: Point, c: Point, d: Point, t = 1): number {
  const scale = Math.hypot(b.x - a.x, b.y - a.y) + Math.hypot(c.x - b.x, c.y - b.y) +
    Math.hypot(d.x - c.x, d.y - c.y);
  return integrateSpeed(u => {
    const v = 1 - u;
    return Math.hypot(3 * (v * v * (b.x - a.x) + 2 * v * u * (c.x - b.x) + u * u * (d.x - c.x)),
      3 * (v * v * (b.y - a.y) + 2 * v * u * (c.y - b.y) + u * u * (d.y - c.y)));
  }, t, scale);
}
