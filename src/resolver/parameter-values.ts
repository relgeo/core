import type { LengthUnit } from "../types";
import { CoreError } from "../errors";
import { normalizeDeclaredNumber, normalizeUnit } from "../units";

type Definition = { type?: string; properties?: Record<string, unknown>; items?: unknown };

function definitionOf(value: unknown): Definition {
  if (typeof value === "string") return { type: value };
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Definition;
  return {};
}

/** Recognize legacy parameter wrappers that omitted the type field. */
export function isParameterDeclaration(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const fields = new Set(["type", "default", "label", "description", "min", "max", "step", "options", "values", "items", "properties", "unit"]);
  return "type" in record || ("default" in record && Object.keys(record).every(key => fields.has(key)));
}

/** Normalize declared values recursively while preserving explicitly typed text. */
export function normalizeParameterValue(
  value: unknown, definition: unknown, unit: LengthUnit, path: string,
  overrides?: Record<string, unknown>, overridePath?: string, legacyDeclarations = false,
): any {
  const key = overridePath;
  if (key && overrides && Object.prototype.hasOwnProperty.call(overrides, key)) value = overrides[key];
  if (legacyDeclarations && definition === undefined && isParameterDeclaration(value) && "default" in value) {
    const declaration = value;
    definition = declaration.type ? declaration : undefined;
    value = declaration.default;
  }
  const def = definitionOf(definition);
  const type = def.type;
  const mismatch = (): never => {
    throw new CoreError(`Invalid ${type} value`, "TYPE_MISMATCH", { phase: "validate", path });
  };
  const child = (v: unknown, d: unknown, suffix: string) =>
    normalizeParameterValue(v, d, unit, path + suffix, overrides, key ? key + suffix : undefined, legacyDeclarations);
  if (["length", "number", "angle", "percent"].includes(type ?? "")) {
    return normalizeDeclaredNumber(value, type!, unit, path);
  }
  if (type === "string" || type === "enum") return typeof value === "string" ? value : mismatch();
  if (type === "boolean") {
    if (value === true || value === "true") return true;
    if (value === false || value === "false") return false;
    return mismatch();
  }
  if (type === "point" || type === "vector") {
    if (!Array.isArray(value) || value.length !== 2) return mismatch();
    return value.map((v, i) => child(v, "length", `[${i}]`));
  }
  if (type === "array") {
    if (!Array.isArray(value)) return mismatch();
    return value.map((v, i) => child(v, def.items, `[${i}]`));
  }
  if (type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value)) return mismatch();
    return Object.fromEntries(Object.entries(value).map(([k, v]) =>
      [k, child(v, def.properties?.[k], `.${k}`)]));
  }
  if (Array.isArray(value)) return value.map((v, i) => child(v, undefined, `[${i}]`));
  if (value && typeof value === "object") return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, child(v, undefined, `.${k}`)]));
  return normalizeUnit(value, unit);
}
