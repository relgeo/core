import type { TypedValue } from "./evaluator";

const fail = (message: string): never => {
  throw new Error(`INVALID_EXPRESSION: ${message}`);
};

const arities: Record<string, [number, number]> = {
  min: [1, Infinity], max: [1, Infinity], abs: [1, 1], clamp: [3, 3],
  round: [1, 1], floor: [1, 1], ceil: [1, 1], sqrt: [1, 1], pow: [2, 2],
  sin: [1, 1], cos: [1, 1], tan: [1, 1], concat: [0, Infinity],
  format: [1, Infinity], charAt: [2, 2], count: [1, 1], first: [1, 1], last: [1, 1],
  distance: [2, 2], length: [1, 1], perimeter: [1, 1], area: [1, 1],
  bbox: [1, 1], width: [1, 1], height: [1, 1], minX: [1, 1], maxX: [1, 1],
  minY: [1, 1], maxY: [1, 1], midpoint: [2, 2], polar: [3, 3], angleBetween: [2, 2],
  pointAt: [2, 2], tangentAt: [2, 2], normalAt: [2, 2], frameAt: [2, 2],
  tAtLength: [2, 2], closestPoint: [2, 2], project: [2, 2], reflect: [2, 2],
  toWorld: [2, 2], toLocal: [2, 2], intersection: [2, 3],
};

export function isBuiltinFunction(name: string): boolean {
  return Object.hasOwn(arities, name);
}

export function checkFunctionArity(name: string, size: number): void {
  const range = isBuiltinFunction(name) ? arities[name] : undefined;
  if (range && (size < range[0] || size > range[1])) {
    fail(`${name}() received ${size} arguments`);
  }
}

function scalarText(arg: TypedValue): string {
  if (arg.type === "string") return arg.value as string;
  if (arg.type === "boolean") return String(arg.value);
  if ((arg.type === "number" || arg.type === "length") && Number.isFinite(arg.value)) {
    return String(Object.is(arg.value, -0) ? 0 : arg.value);
  }
  return fail("Expected a finite scalar for string conversion");
}

function formatText(template: string, args: TypedValue[]): string {
  let result = "", mode = "", next = 0;
  for (let i = 0; i < template.length;) {
    if (template.startsWith("{{", i) || template.startsWith("}}", i)) {
      result += template[i]; i += 2; continue;
    }
    if (template[i] === "{") {
      const end = template.indexOf("}", i + 1);
      if (end < 0) return fail("Unclosed format placeholder");
      const raw = template.slice(i + 1, end);
      if (raw !== "" && !/^\d+$/.test(raw)) return fail("Invalid format placeholder");
      const kind = raw === "" ? "sequential" : "indexed";
      if (mode && mode !== kind) return fail("Mixed format placeholders");
      mode = kind;
      const index = raw === "" ? next++ : Number(raw);
      if (!Number.isSafeInteger(index) || index >= args.length) return fail("Missing format argument");
      result += scalarText(args[index]); i = end + 1; continue;
    }
    if (template[i] === "}") return fail("Unmatched format brace");
    result += template[i++];
  }
  return result;
}

export function evaluateBuiltin(name: string, args: TypedValue[]): TypedValue | undefined {
  const number = (value: number, type: TypedValue["type"] = "number"): TypedValue => {
    if (!Number.isFinite(value)) return fail(`${name}() produced a non-finite result`);
    return { type, value: Object.is(value, -0) ? 0 : value };
  };
  if (name === "concat") return { type: "string", value: args.map(scalarText).join("") };
  if (name === "format") {
    if (args[0]?.type !== "string") return fail("format() requires a string template");
    return { type: "string", value: formatText(args[0].value, args.slice(1)) };
  }
  if (name === "charAt") {
    if (args[0]?.type !== "string" || args[1]?.type !== "number" || !Number.isInteger(args[1].value)) {
      return fail("charAt() requires a string and integer index");
    }
    const chars = Array.from(args[0].value as string);
    return { type: "string", value: chars[args[1].value] ?? "" };
  }
  if (!["min", "max", "abs", "clamp", "round", "floor", "ceil", "sqrt", "pow", "sin", "cos", "tan"].includes(name)) return undefined;
  if (args.some(a => !["number", "length"].includes(a.type) || !Number.isFinite(a.value))) return fail(`${name}() requires finite numeric arguments`);
  const typed = ["min", "max", "abs", "clamp", "round", "floor", "ceil"].includes(name);
  if (typed && args.some(a => a.type !== args[0].type)) return fail(`${name}() requires compatible types`);
  if (!typed && args.some(a => a.type !== "number")) return fail(`${name}() requires numbers`);
  const v = args.map(a => a.value as number), type = typed ? args[0].type : "number";
  switch (name) {
    case "min": return number(Math.min(...v), type);
    case "max": return number(Math.max(...v), type);
    case "abs": return number(Math.abs(v[0]), type);
    case "clamp":
      if (v[1] > v[2]) return fail("clamp() minimum exceeds maximum");
      return number(Math.min(Math.max(v[0], v[1]), v[2]), type);
    case "round": return number(Math.round(v[0]), type);
    case "floor": return number(Math.floor(v[0]), type);
    case "ceil": return number(Math.ceil(v[0]), type);
    case "sqrt": return number(Math.sqrt(v[0]));
    case "pow": return number(Math.pow(v[0], v[1]));
    case "sin": return number(Math.sin(v[0]));
    case "cos": return number(Math.cos(v[0]));
    case "tan":
      if (Math.abs(Math.cos(v[0])) <= 1e-15) return fail("tan() is undefined at this angle");
      return number(Math.tan(v[0]));
  }
}
