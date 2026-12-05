import { describe, expect, it } from "vitest";
import { parseRelGeo, resolveGeometry } from "../index";

function pointDocument(scene: Record<string, unknown> = {}) {
  return {
    version: "0.5",
    scene,
    objects: {
      marker: {
        type: "point",
        at: [10, 20],
      },
    },
  } as any;
}

describe("scene presentation scale contract", () => {
  it("defaults to 1:1 and keeps world-space geometry unchanged", () => {
    const resolved = resolveGeometry(pointDocument());

    expect(resolved.scale).toBe("1:1");
    expect(resolved.scaleExplicit).toBe(false);
    expect(resolved.scaleFactor).toBe(1);
    expect(resolved.presentationScale).toBe(1);
    expect(resolved.objects.marker).toMatchObject({ x: 10, y: 20 });
    expect(resolved.bbox).toMatchObject({ x: 10, y: 20, width: 0, height: 0 });
  });

  it("parses ratio and numeric scene scales without changing model values", () => {
    const ratio = resolveGeometry(pointDocument({ scale: "1:4" }));
    const numeric = resolveGeometry(pointDocument({ scale: 0.25 }));

    expect(ratio.scaleFactor).toBe(0.25);
    expect(numeric.scaleFactor).toBe(0.25);
    expect(ratio.scaleExplicit).toBe(true);
    expect(numeric.scaleExplicit).toBe(true);
    expect(ratio.objects.marker).toEqual(numeric.objects.marker);
    expect(ratio.presentationBbox).toMatchObject({ x: 2.5, y: 5 });
  });

  it.each([
    [0, "INVALID_SCENE_SCALE", "scene.scale"],
    ["1:0", "INVALID_SCENE_SCALE", "scene.scale"],
    ["1:2:3", "INVALID_SCENE_SCALE", "scene.scale"],
    ["not-a-scale", "INVALID_SCENE_SCALE", "scene.scale"],
  ])("reports a structured diagnostic for invalid scale %s", (scale, code, path) => {
    expect(() => resolveGeometry(pointDocument({ scale }), { mode: "validate" })).toThrowError(
      expect.objectContaining({ code, path }),
    );
  });

  it("resolves explicit dimensions in scene units and preserves the dimension model", () => {
    const resolved = resolveGeometry({
      ...pointDocument({ unit: "mm", width: "2cm", height: 10, scale: "1:2" }),
      objects: {
        plate: {
          type: "rect",
          size: [10, 20],
          place: { topLeft: [0, 0] },
        },
      },
    } as any);

    expect(resolved.width).toBeCloseTo(20);
    expect(resolved.height).toBe(10);
    expect(resolved.scaleFactor).toBe(0.5);
    expect(resolved.objects.plate).toMatchObject({ width: 10, height: 20, x: 0, y: 0 });
  });

  it.each([
    ["width", 0, "scene.width"],
    ["height", "0mm", "scene.height"],
  ])("reports invalid scene dimension %s", (field, value, path) => {
    expect(() => resolveGeometry(pointDocument({ [field]: value }), { mode: "validate" })).toThrowError(
      expect.objectContaining({ code: "INVALID_SCENE_DIMENSION", path }),
    );
  });

  it("rejects invalid alignment and autoSize over-constraints", () => {
    expect(() => resolveGeometry(pointDocument({ alignment: "diagonal" }), { mode: "validate" })).toThrowError(
      expect.objectContaining({ code: "INVALID_SCENE_ALIGNMENT", path: "scene.alignment" }),
    );
    expect(() => resolveGeometry(pointDocument({ width: 100, height: 50, autoSize: true }), { mode: "validate" })).toThrowError(
      expect.objectContaining({ code: "SCENE_AUTOSIZE_CONSTRAINT", path: "scene.autoSize" }),
    );
  });

  it("tracks whether alignment was authored rather than defaulted", () => {
    expect(resolveGeometry(pointDocument()).alignmentExplicit).toBe(false);
    expect(resolveGeometry(pointDocument({ alignment: "topLeft" })).alignmentExplicit).toBe(true);
  });

  it("uses a matching view scale alone and falls back to scene scale", () => {
    const doc = {
      ...pointDocument({ scale: "1:4" }),
      views: {
        front: { target: "marker", scale: "1:2" },
      },
    } as any;

    const selected = resolveGeometry(doc, { viewId: "front" });
    const fallback = resolveGeometry(doc, { viewId: "missing" });
    const wholeScene = resolveGeometry(doc);

    expect(selected.selectedViewId).toBe("front");
    expect(selected.presentationScale).toBe(0.5);
    expect(fallback.selectedViewId).toBeUndefined();
    expect(fallback.presentationScale).toBe(0.25);
    expect(wholeScene.presentationScale).toBe(0.25);
    expect(selected.objects.marker).toEqual(fallback.objects.marker);
  });

  it("accepts scene syntax through the strict parser", () => {
    const doc = parseRelGeo(`version: 0.5
scene:
  unit: mm
  scale: "1:4"
  width: 210mm
  height: 297mm
  autoSize: false
  alignment: topLeft
objects: {}
`);

    expect(doc.scene).toMatchObject({ scale: "1:4", width: "210mm", height: "297mm", alignment: "topLeft" });
  });
});
