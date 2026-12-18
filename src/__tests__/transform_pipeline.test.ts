import { describe, expect, it } from "vitest";
import { normalizeClosedShape } from "@relgeo/geometry";
import { resolveGeometry } from "../resolver";

describe("authored transform order", () => {
  it("applies operations in written order to primitives, clones, and groups", () => {
    const translate = { translate: [3, 0] };
    const scale = { scale: { factor: 2, origin: [0, 0] } };
    const scene = resolveGeometry({
      version: 0.5,
      scene: { unit: "mm" },
      objects: {
        base: { type: "rect", size: [2, 2], place: { center: [1, 0] } },
        forward: { type: "clone", of: "base", transform: [translate, scale] },
        reverse: { type: "clone", of: "base", transform: [scale, translate] },
        primitive: {
          type: "rect", size: [2, 2], place: { topLeft: [0, -1] },
          transform: [translate, scale],
        },
        forwardCenter: { type: "point", at: "forward.center" },
        reverseCenter: { type: "point", at: "reverse.center" },
        baseCenter: { type: "point", at: "base.center" },
        primitiveCenter: { type: "point", at: "primitive.center" },
        expected: { type: "rect", size: [4, 4], place: { topLeft: [6, -2] } },
        overlap: { type: "boolean", operation: "intersect", shapes: ["forward", "expected"] },
      },
    } as any, { mode: "validate" });

    for (const id of ["forwardCenter", "primitiveCenter"]) {
      expect(scene.objects[id]).toMatchObject({ x: 8, y: 0 });
    }
    expect(scene.objects.reverseCenter).toMatchObject({ x: 5, y: 0 });
    expect(scene.objects.baseCenter).toMatchObject({ x: 1, y: 0 });
    const overlap = scene.objects.overlap as any;
    expect(overlap.children).toHaveLength(1);
    const ring = normalizeClosedShape(scene.objects[overlap.children[0]], scene.objects).outer;
    expect(ring).toEqual([{ x: 6, y: -2 }, { x: 10, y: -2 }, { x: 10, y: 2 }, { x: 6, y: 2 }]);
  });

  it("composes authored transforms with group and clone placement", () => {
    const transform = [{ translate: [3, 0] }, { scale: { factor: 2, origin: [0, 0] } }];
    const scene = resolveGeometry({
      version: 0.5,
      objects: {
        member: { type: "rect", size: [2, 2], place: { center: [1, 0] } },
        group: { type: "group", children: ["member"], anchors: { mark: [1, 1] }, transform },
        groupPoint: { type: "point", at: "group.mark" },
      },
    } as any, { mode: "validate" });
    expect(scene.objects.groupPoint).toMatchObject({ x: 8, y: 0 });

    const nested = resolveGeometry({
      version: 0.5,
      objects: {
        base: { type: "rect", size: [2, 2], place: { center: [1, 0] } },
        inner: { type: "clone", of: "base", transform },
        outer: { type: "clone", of: "inner", transform: [{ translate: [0, 4] }] },
        point: { type: "point", at: "outer.center" },
        coordinates: { type: "point", at: ["outer.centerX", "outer.centerY"] },
      },
    } as any, { mode: "validate" });
    expect(nested.objects.point).toMatchObject({ x: 8, y: 4 });
    expect(nested.objects.coordinates).toMatchObject({ x: 8, y: 4 });
  });

  it("distinguishes rotation before and after translation", () => {
    const rotate = { rotate: { angle: "90deg", origin: [0, 0] } };
    const translate = { translate: [3, 0] };
    const scene = resolveGeometry({
      version: 0.5,
      objects: {
        base: { type: "rect", size: [2, 2], place: { center: [1, 0] } },
        a: { type: "clone", of: "base", transform: [rotate, translate] },
        b: { type: "clone", of: "base", transform: [translate, rotate] },
        pa: { type: "point", at: "a.center" },
        pb: { type: "point", at: "b.center" },
      },
    } as any, { mode: "validate" });
    expect(scene.objects.pa).toMatchObject({ x: expect.closeTo(3), y: expect.closeTo(1) });
    expect(scene.objects.pb).toMatchObject({ x: expect.closeTo(0), y: expect.closeTo(4) });
  });

  it("keeps geometry-operation targets in their original coordinate space", () => {
    const scene = resolveGeometry({
      version: 0.5,
      objects: {
        source: { type: "line", from: [0, 0], to: [2, 0] },
        shifted: { type: "translate", target: "source", by: [5, 0] },
        original: { type: "point", at: "source.center" },
        moved: { type: "point", at: "shifted.center" },
      },
    } as any, { mode: "validate" });
    expect(scene.objects.original).toMatchObject({ x: 1, y: 0 });
    expect(scene.objects.moved).toMatchObject({ x: 6, y: 0 });
  });
});
