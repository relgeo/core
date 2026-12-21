import { describe, expect, it } from "vitest";
import { compileRelGeo } from "../resolver";

describe("joined paths and authored point presentation", () => {
  it("joins forward references and applies explicit reverse", () => {
    const scene = compileRelGeo(`
version: 0.5
scene: {unit: mm}
derived: {n: "length(outline)"}
objects:
  outline: {type: path, join: [a, backwards]}
  backwards: {type: reverse, target: b}
  b: {type: line, from: [10, 0], to: [5, 0]}
  a: {type: line, from: [0, 0], to: [5, 0]}
`);
    expect(scene.values.n).toBeCloseTo(10);
    expect((scene.objects.outline as any).segments).toHaveLength(2);
  });

  it("accepts literal and parameterized point attributes through the parser", () => {
    const scene = compileRelGeo(`
version: 0.5
parameters:
  shapeType: {type: string, default: diamond}
  themeColor: {type: string, default: "#123456"}
objects:
  a: {type: point, at: [0, 0], pointShape: cross, color: red}
  b: {type: point, at: [5, 0], pointShape: shapeType, color: themeColor}
  c: {type: point, at: [10, 0], pointShape: dot, color: blue}
`);
    expect(scene.objects.a.meta).toMatchObject({ pointShape: "cross", color: "red", stroke: "red" });
    expect(scene.objects.b.meta).toMatchObject({ pointShape: "diamond", color: "#123456", stroke: "#123456" });
    expect(scene.objects.c.meta).toMatchObject({ pointShape: "dot", fill: "blue" });
  });

  it("does not treat a color literal as an object dependency", () => {
    const scene = compileRelGeo(`
version: 0.5
objects:
  mark: {type: point, at: [0, 0], pointShape: cross, color: red}
  red: {type: point, at: mark}
`);
    expect(scene.objects.mark.meta).toMatchObject({ color: "red", pointShape: "cross" });
  });
});
