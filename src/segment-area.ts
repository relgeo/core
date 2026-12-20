type Point = { x: number; y: number };
type Segment = {
  type: string; x1: number; y1: number; x2: number; y2: number;
  cpx?: number; cpy?: number; cp1x?: number; cp1y?: number; cp2x?: number; cp2y?: number;
  cx?: number; cy?: number; radius?: number; sweep?: number;
};

// Green's theorem. Three-point Gauss integration is exact for Bézier segments.
function signedSegmentArea(s: Segment): number {
  if (s.type === "line") return (s.x1 * s.y2 - s.x2 * s.y1) / 2;
  if (s.type === "arc") {
    const cx = s.cx!, cy = s.cy!, r = s.radius!;
    const a = Math.atan2(s.y1 - cy, s.x1 - cx);
    let b = Math.atan2(s.y2 - cy, s.x2 - cx);
    if (s.sweep === 1 && b < a) b += 2 * Math.PI;
    if (s.sweep === 0 && b > a) b -= 2 * Math.PI;
    return (cx * r * (Math.sin(b) - Math.sin(a)) -
      cy * r * (Math.cos(b) - Math.cos(a)) + r * r * (b - a)) / 2;
  }
  const value = (t: number): Point => {
    const u = 1 - t;
    return s.type === "quadratic"
      ? { x: u*u*s.x1 + 2*u*t*s.cpx! + t*t*s.x2, y: u*u*s.y1 + 2*u*t*s.cpy! + t*t*s.y2 }
      : { x: u*u*u*s.x1 + 3*u*u*t*s.cp1x! + 3*u*t*t*s.cp2x! + t*t*t*s.x2,
          y: u*u*u*s.y1 + 3*u*u*t*s.cp1y! + 3*u*t*t*s.cp2y! + t*t*t*s.y2 };
  };
  const derivative = (t: number): Point => {
    const u = 1 - t;
    return s.type === "quadratic"
      ? { x: 2*(u*(s.cpx!-s.x1) + t*(s.x2-s.cpx!)), y: 2*(u*(s.cpy!-s.y1) + t*(s.y2-s.cpy!)) }
      : { x: 3*(u*u*(s.cp1x!-s.x1) + 2*u*t*(s.cp2x!-s.cp1x!) + t*t*(s.x2-s.cp2x!)),
          y: 3*(u*u*(s.cp1y!-s.y1) + 2*u*t*(s.cp2y!-s.cp1y!) + t*t*(s.y2-s.cp2y!)) };
  };
  const node = Math.sqrt(3 / 5) / 2;
  return [[0.5-node, 5/18], [0.5, 4/9], [0.5+node, 5/18]].reduce((sum, [t, w]) => {
    const p = value(t), d = derivative(t);
    return sum + w * (p.x * d.y - p.y * d.x) / 2;
  }, 0);
}

export function closedSegmentsArea(segments: Segment[]): number {
  let total = 0, signed = 0, previous: Segment | undefined, first: Segment | undefined;
  const finish = () => {
    if (first && previous) signed += (previous.x2 * first.y1 - first.x1 * previous.y2) / 2;
    total += Math.abs(signed);
    signed = 0;
  };
  for (const segment of segments) {
    if (previous && Math.hypot(segment.x1 - previous.x2, segment.y1 - previous.y2) > 1e-3) {
      finish(); first = segment;
    }
    if (!first) first = segment;
    signed += signedSegmentArea(segment);
    previous = segment;
  }
  finish();
  return total;
}
