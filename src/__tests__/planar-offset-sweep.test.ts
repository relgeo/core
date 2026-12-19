import { describe, expect, it } from "vitest";
import { parseRelGeo } from "../parser";
import { resolveGeometry } from "../resolver";

describe("planar DSL operations", () => {
  it("resolves inline and referenced sources and exposes Boolean-compatible results", () => {
    const doc: any = { version: 0.5, objects: {
      a: {type:"point", at:[0,0]}, b:{type:"point",at:[10,0]},
      axis:{type:"line",from:"a",to:"b"},
      wall:{type:"sweep",of:"axis",width:4,side:"center",join:"bevel",result:{mode:"single"}},
      displaced:{type:"offset",segments:[{line:{from:"a",to:"b"}}],distance:2,result:{mode:"single"}},
      combined:{type:"boolean",operation:"union",shapes:["wall","wall"],result:{mode:"single"}}
    }};
    const r = resolveGeometry(doc).objects as any;
    expect(r.wall.type).toBe("path");
    expect(r.wall.closed).toBe(true);
    expect(r.displaced.points).toEqual([{x:0,y:2},{x:10,y:2}]);
    expect(r.combined.type).toBe("boolean");
  });
  it("parses the public DSL and rejects unknown fields", () => {
    const doc = parseRelGeo(`version: 0.5
objects:
  a: { type: point, at: [0, 0] }
  b: { type: point, at: [10, 0] }
  axis: { type: line, from: a, to: b }
  wall: { type: sweep, of: axis, width: 4, result: { mode: single } }
  parallel: { type: offset, of: axis, distance: 2 }`);
    expect((resolveGeometry(doc).objects as any).wall.type).toBe("path");
    expect(() => parseRelGeo(`version: 0.5
objects:
  bad: { type: sweep, width: 1, bogus: 2 }`)).toThrow();
  });
  it("returns collections by default and detects conflicting sources", () => {
    const doc: any = {version:0.5, objects:{
      box:{type:"rect",size:[10,10]},
      ring:{type:"sweep",of:"box",width:2,side:"center"},
      inset:{type:"offset",of:"box",distance:2,side:"inside"}
    }};
    const r = resolveGeometry(doc).objects as any;
    expect(r.ring).toMatchObject({type:"collection",children:["ring[0]"]});
    expect(r.inset).toMatchObject({type:"collection",children:["inset[0]"]});
    expect(() => resolveGeometry({...doc,objects:{...doc.objects,
      bad:{type:"offset",of:"box",segments:[],distance:1}}})).toThrow();
  });
});

describe("planar geometry integration", () => {
  it("composes selected results and reverses a single offset", () => {
    const doc: any = { version: 0.5, objects: {
      box: { type: "rect", size: [10, 10] },
      bands: { type: "sweep", of: "box", width: 2, side: "center" },
      inset: { type: "offset", of: "box", distance: 2, side: "inside", result: { mode: "single" } },
      reverse: { type: "reverse", target: "inset" },
      bandEdge: { type: "offset", of: "bands[0]", distance: 1, side: "outside", result: { mode: "single" } },
      combined: { type: "boolean", operation: "union", shapes: ["inset", "bands[0]"], result: { mode: "single" } },
    }};
    const result = resolveGeometry(doc).objects as any;
    expect(result.bandEdge.closed).toBe(true);
    expect(result.combined.type).toBe("boolean");
    expect(result.reverse.type).toBe("reverse");
  });

  it("recomputes dependent results and rejects unclosed inline paths and cycles", () => {
    const doc: any = { version: 0.5, objects: {
      a: { type: "point", at: [0, 0] }, b: { type: "point", at: [10, 0] },
      axis: { type: "line", from: "a", to: "b" },
      parallel: { type: "offset", of: "axis", distance: 2, result: { mode: "single" } },
      turtle: { type: "offset", distance: 1, result: { mode: "single" }, segments: [
        { line: { from: "a", direction: "right", forward: 10 } },
        { line: { turn: "90deg", forward: 10 } },
      ] },
    }};
    const before = resolveGeometry(doc).objects as any;
    const after = resolveGeometry({ ...doc, objects: { ...doc.objects,
      b: { type: "point", at: [20, 0] },
    }}).objects as any;
    expect(before.parallel.points[1]).toEqual({ x: 10, y: 2 });
    expect(after.parallel.points[1]).toEqual({ x: 20, y: 2 });
    expect(before.turtle.points[2].x).toBeCloseTo(9);
    expect(before.turtle.points[2].y).toBeCloseTo(10);
    expect(() => resolveGeometry({ ...doc, objects: { ...doc.objects,
      open: { type: "sweep", width: 1, closed: true, segments: [{ line: { from: "a", to: "b" } }] },
    }})).toThrow(/closed/i);
    expect(() => resolveGeometry({ version: 0.5, objects: {
      first: { type: "offset", of: "second", distance: 1 },
      second: { type: "offset", of: "first", distance: 1 },
    }})).toThrow();
  });

  it("applies source transforms before offset and result transforms afterwards", () => {
    const doc: any={version:0.5,objects:{
      a:{type:"point",at:[0,0]}, b:{type:"point",at:[0,10]},
      axis:{type:"line",from:"a",to:"b"},
      stretched:{type:"clone",of:"axis",transform:{scale:[2,1],origin:[0,0]}},
      before:{type:"offset",of:"stretched",distance:2,side:"right",result:{mode:"single"}},
      after:{type:"offset",of:"axis",distance:2,side:"right",result:{mode:"single"},transform:{scale:[2,1],origin:[0,0]}}
    }};
    const r=resolveGeometry(doc).objects as any;
    expect(r.before.points[0].x).toBe(2);
    expect(r.after.points[0].x).toBe(2); // transforms remain in the resolved transform pipeline
    expect(r.after.transform[0].factor).toEqual([2,1]);
  });
  it("uses group transforms for external references while keeping sibling coordinates local", () => {
    const doc: any = {version: 0.5, objects: {
      a: {type: "point", at: [5, 0]}, b: {type: "point", at: [5, 10]},
      axis: {type: "line", from: "a", to: "b"},
      local: {type: "offset", of: "axis", distance: 2, side: "right", result: {mode: "single"}},
      group: {type: "group", children: ["axis", "local"], transform: {scale: [2, 1], origin: [0, 0]}},
      external: {type: "offset", of: "axis", distance: 2, side: "right", result: {mode: "single"}},
    }};
    const r = resolveGeometry(doc).objects as any;
    expect(r.local.points[0]).toEqual({x: 7, y: 0});
    expect(r.external.points[0]).toEqual({x: 12, y: 0});
  });
  it("sweeps curved and self-crossing sources, retaining holes and source identity", () => {
    const doc: any={version:0.5,scene:{unit:"mm"},objects:{
      circle:{type:"circle",center:[0,0],radius:10},
      ring:{type:"sweep",of:"circle",width:2,side:"center",result:{mode:"single"}},
      a:{type:"point",at:[0,0]},b:{type:"point",at:[10,10]},c:{type:"point",at:[0,10]},d:{type:"point",at:[10,0]},
      crossing:{type:"path",points:["a","b","c","d"]},
      road:{type:"sweep",of:"crossing",width:1,side:"center",join:"bevel",result:{mode:"single"}}
    }};
    const r=resolveGeometry(doc).objects as any;
    expect(r.ring.holes).toHaveLength(1);
    expect(r.road.closed).toBe(true);
    expect(r.crossing.points).toHaveLength(4);
  });
  it("preserves empty multi results and rejects invalid picks and conflicting source forms", () => {
    const doc: any={version:0.5,objects:{
      box:{type:"rect",size:[10,10]},
      gone:{type:"offset",of:"box",distance:6,side:"inside"}
    }};
    expect((resolveGeometry(doc).objects as any).gone.children).toEqual([]);
    expect(()=>resolveGeometry({...doc,objects:{...doc.objects,
      bad:{type:"offset",of:"box",distance:6,side:"inside",result:{mode:"single"}}}})).toThrow();
    expect(()=>resolveGeometry({...doc,objects:{...doc.objects,
      bad:{type:"sweep",of:"box",width:0}}})).toThrow();
    expect(()=>resolveGeometry({...doc,objects:{...doc.objects,
      bad:{type:"sweep",of:"box",width:1,result:{mode:"single",pick:2}}}})).toThrow();
  });
});
