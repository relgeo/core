// Focused Core examples remain runnable while the workspace fixtures roll out.
// The workspace conformance gate separately checks the canonical fixtures.
export const booleanContractExamples: Record<string, string> = {
  "v05-runtime-empty-boolean": `version: 0.5

meta:
  name: RelGeo v0.5 Empty Boolean Result
  description: Runtime-error fixture for a valid intersect operation with disjoint operands.

scene:
  unit: mm

objects:
  left:
    type: rect
    size: [10, 10]
    place:
      topLeft: [0, 0]

  right:
    type: rect
    size: [10, 10]
    place:
      topLeft: [20, 0]

  empty:
    type: boolean
    operation: intersect
    shapes: [left, right]
    result:
      mode: single
`,
  "v05-boolean-single-pick-first": `version: 0.5

meta:
  name: RelGeo v0.5 Boolean Single Pick First
  description: Active fixture proving that single mode selects the first canonical island from a multipart result.

scene:
  unit: mm

objects:
  panel:
    type: rect
    size: [100, 100]

  cutter:
    type: rect
    size: [120, 20]
    place:
      centerX: 50
      centerY: 50

  split:
    type: boolean
    operation: subtract
    base: panel
    tools: [cutter]
    result:
      mode: single
`,
  "v05-boolean-default-multi": `version: 0.5

meta:
  name: RelGeo v0.5 Boolean Default Multi
  description: Omitted Boolean result mode returns all canonically ordered islands as a collection.

scene:
  unit: mm

objects:
  left:
    type: rect
    size: [10, 10]
    place:
      topLeft: [0, 0]

  right:
    type: rect
    size: [10, 10]
    place:
      topLeft: [30, 0]

  islands:
    type: boolean
    operation: union
    shapes: [left, right]

  permuted:
    type: boolean
    operation: union
    shapes: [right, left]

  chained:
    type: boolean
    operation: union
    shapes: ["islands[0]", left]
`,
};
