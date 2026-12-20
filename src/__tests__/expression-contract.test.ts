import { describe, expect, it } from "vitest";
import { evaluateExpression } from "../evaluator";
import { resolveGeometry } from "../resolver";

describe("expression function contract", () => {
  const context = { scalars: {}, targetUnit: "px" as const };

  it("validates numeric domains and uses deterministic rounding and remainder", () => {
    expect(evaluateExpression("round(-1.5)", context)).toBe(-1);
    expect(evaluateExpression("-5 % 3", context)).toBe(-2);
    for (const expression of ["sqrt(-1)", "pow(2)", "clamp(1,5,2)", "tan(90deg)"]) {
      expect(() => evaluateExpression(expression, context)).toThrow();
    }
  });

  it("formats scalars and indexes Unicode code points", () => {
    expect(evaluateExpression('format("{{{0}}}:{0}", 5)', context)).toBe("{5}:5");
    expect(evaluateExpression('charAt("a😀b", 1)', context)).toBe("😀");
    expect(evaluateExpression('concat(true, ":", 5)', context)).toBe("true:5");
  });

  it("short circuits and rejects unknown functions in skipped branches", () => {
    expect(evaluateExpression("true ? 4 : 1 / 0", context)).toBe(4);
    expect(evaluateExpression("false && (1 / 0 > 0)", context)).toBe(false);
    expect(() => evaluateExpression("true ? 4 : unknown()", context)).toThrow();
  });

  it("resolves collection functions in scalar-derived values", () => {
    const scene = resolveGeometry({
      version: 0.5, scene: { unit: "px" }, constants: { items: [2, 5, 9] },
      derived: { n: "count(items)", a: "first(items)", z: "last(items)" }, objects: {},
    } as any);
    expect(scene.values).toMatchObject({ n: 3, a: 2, z: 9 });
  });

  it("measures Bézier length and transformed bounds in model space", () => {
    const scene = resolveGeometry({
      version: 0.5, scene: { unit: "px" },
      objects: {
        curve: { type: "cubic", from: [0, 0], cp1: [0, 0], cp2: [0, 0], to: [8, 0] },
        rect: { type: "rect", size: [10, 20] },
        moved: { type: "clone", of: "rect", transform: [{ translate: [3, 4] }] },
      },
      derived: { t: "tAtLength(curve, 1)", x: "minX(moved)", y: "minY(moved)" },
    } as any);
    expect(scene.values.t).toBeCloseTo(0.5, 8);
    expect(scene.values).toMatchObject({ x: 3, y: 4 });
  });
});
