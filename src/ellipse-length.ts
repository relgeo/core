// Arc length for the angle parameter used by pointAt(ellipse, t).
export function ellipseArcLength(rx: number, ry: number, t = 1): number {
  const scale = Math.max(Math.abs(rx), Math.abs(ry));
  if (scale === 0 || t === 0) return 0;
  const a = rx / scale, b = ry / scale;
  const speed = (u: number) => Math.hypot(a * Math.sin(u), b * Math.cos(u));
  const simpson = (l: number, r: number, fl: number, fm: number, fr: number) =>
    (r - l) * (fl + 4 * fm + fr) / 6;
  const integrate = (l: number, r: number, fl: number, fm: number, fr: number,
      whole: number, tol: number, depth: number): number => {
    const m = (l + r) / 2, f1 = speed((l + m) / 2), f2 = speed((m + r) / 2);
    const left = simpson(l, m, fl, f1, fm), right = simpson(m, r, fm, f2, fr);
    const delta = left + right - whole;
    if (depth === 0 || Math.abs(delta) <= 15 * tol) return left + right + delta / 15;
    return integrate(l, m, fl, f1, fm, left, tol / 2, depth - 1) +
      integrate(m, r, fm, f2, fr, right, tol / 2, depth - 1);
  };
  const end = 2 * Math.PI * t;
  let total = 0;
  for (let i = 0; i < 4 && i * Math.PI / 2 < end; i++) {
    const l = i * Math.PI / 2, r = Math.min(end, (i + 1) * Math.PI / 2);
    const fl = speed(l), fm = speed((l + r) / 2), fr = speed(r);
    total += integrate(l, r, fl, fm, fr, simpson(l, r, fl, fm, fr), 1e-12, 22);
  }
  return total * scale;
}
