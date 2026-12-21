import type { RelGeoDocument } from "../types";
import { createCollectionFunction, wrapTypedValue } from "./eval-context";
import type { EvalContext } from "../evaluator";
import { normalizeUnit } from "../units";
import { evaluateExpression, evaluateExpressionTyped } from "../evaluator";
import { sortNodes } from "../graph";
import { getExpressionDependencies } from "./expression-deps";
import { normalizeParameterValue } from "./parameter-values";
import type { ResolveOptions } from "./types";
import { ResolveError } from "./types";
import { CoreError, hasStructuredDiagnostic, normalizeErrorCode, stripErrorCodePrefix } from "../errors";

function wrapError(e: any, id: string, path: string): never {
    if (e instanceof ResolveError || hasStructuredDiagnostic(e)) {
        const diagnostic = e as { path?: string; objectId?: string };
        if (!diagnostic.path) Object.assign(e, { path });
        if (!diagnostic.objectId) Object.assign(e, { objectId: id });
        throw e;
    }
    const rawMessage = e instanceof Error ? e.message : String(e);
    const code = normalizeErrorCode(e?.code, rawMessage, "RESOLVE_ERROR");
    throw new ResolveError(stripErrorCodePrefix(rawMessage), code, id, path);
}

/** Resolve the effective document parameters before constructing object dependencies. */
export function resolveParameters(
    doc: RelGeoDocument,
    options: ResolveOptions = {}
): Record<string, any> {
    const targetUnit = options.targetUnit || doc.scene?.unit || "px";
    const scalars: Record<string, any> = {};

    if (options.profile !== undefined && !Object.prototype.hasOwnProperty.call(doc.profiles || {}, options.profile)) {
        throw new CoreError(`Unknown profile "${options.profile}"`, "UNKNOWN_REFERENCE", {
            phase: "validate", path: "profile",
        });
    }

    // 1. Resolve Parameters
    if (doc.parameters) {
        for (const [id, param] of Object.entries(doc.parameters)) {
            let val = param && typeof param === "object" && !Array.isArray(param) && "default" in param && ("type" in param || Object.keys(param).length === 1)
                ? (param as any).default
                : param;

            if (options.profile && doc.profiles?.[options.profile]) {
                const profileVal = doc.profiles[options.profile][id];
                if (profileVal !== undefined) {
                    val = profileVal;
                }
            }

            try {
                const overridden = options.overrides && Object.prototype.hasOwnProperty.call(options.overrides, id);
                const path = overridden ? "overrides." + id
                    : options.profile && doc.profiles?.[options.profile]?.[id] !== undefined
                      ? "profiles." + options.profile + "." + id : "parameters." + id + ".default";
                scalars[id] = normalizeParameterValue(overridden ? options.overrides![id] : val,
                    param && typeof param === "object" && "type" in param ? param : undefined,
                    targetUnit, path, options.overrides, id);
            } catch (e) {
                wrapError(e, id, `parameters.${id}`);
            }
        }
    }

    return scalars;
}

/**
 * Resolve parameters, constants, and scalar-only derived values.
 * Derived expressions that reference objects will be evaluated later
 * in the unified toposort loop in resolver/index.ts (with full context).
 */
export function resolveValues(
    doc: RelGeoDocument,
    options: ResolveOptions = {},
    scalarTypes: Record<string, string> = {}
): Record<string, any> {
    const targetUnit = options.targetUnit || doc.scene?.unit || "px";
    const scalars = resolveParameters(doc, options);

    // 2. Resolve Constants
    if (doc.constants) {
        const constants = doc.constants;
        const ids = new Set(Object.keys(constants));
        const reference = (value: unknown): string | undefined =>
            typeof value === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(value) &&
            (ids.has(value) || Object.prototype.hasOwnProperty.call(doc.parameters ?? {}, value)) ? value : undefined;
        const order = sortNodes([...ids], id => {
            const ref = reference(constants[id]);
            return ref && ids.has(ref) ? [ref] : [];
        }, id => `constants.${id}`);
        for (const id of order) {
            const constant = constants[id];
            const ref = reference(constant);
            const val = constant && typeof constant === "object" && !Array.isArray(constant) &&
                Object.keys(constant).length === 1 && "value" in constant ? (constant as any).value : constant;
            try {
                scalars[id] = ref ? scalars[ref] : normalizeUnit(val, targetUnit);
            } catch (e) {
                wrapError(e, id, `constants.${id}`);
            }
        }
    }

    // 3. Resolve Derived (scalar-only pass — no objects context)
    // This handles pure scalar derived (e.g. "base * 2") and structured scalar access
    // (e.g. "boltPattern.diameter * 2"). Derived that reference objects are skipped here
    // and will be resolved later in the unified toposort loop.
    if (doc.derived) {
        const derivedIds = new Set(Object.keys(doc.derived));

        // Build scalar-aware EvalContext (no objects, but supports member/index on scalars)
        const makeScalarEvalCtx = (): import("../evaluator").EvalContext => ({
            scalars,
            targetUnit,
            callFunction: createCollectionFunction({ objects: {} }),
            get: (name: string) => {
                if (scalars[name] !== undefined) {
                    const v = scalars[name];
                    const type = scalarTypes[name];
                    if (type && ["number", "length", "point", "vector", "object", "array", "collection", "frame2d", "bbox2d", "boolean", "string"].includes(type)) return { type: type as import("../evaluator").TypedValue["type"], value: v };
                    if ((scalarTypes[name] === "length" || (doc.parameters?.[name] as any)?.type === "length") && typeof v === "number") return { type: "length", value: v };
                    if (v && typeof v === "object" && "x" in v && "y" in v) return { type: "point", value: v };
                    if (Array.isArray(v)) return { type: "array", value: v };
                    if (v && typeof v === "object") return { type: "object", value: v };
                    if (typeof v === "number") return { type: "number", value: v };
                    if (typeof v === "boolean") return { type: "boolean", value: v };
                    if (typeof v === "string") return { type: "string", value: v };
                }
                return undefined;
            },
            getMember: (obj, member) => {
                const val = obj.value;
                if (val && typeof val === "object" && member in val) {
                    return wrapTypedValue(val[member]);
                }
                return undefined;
            },
            getIndex: (arr, index) => {
                const val = arr.value;
                if (Array.isArray(val)) {
                    const item = val[index as number];
                    if (item !== undefined) {
                        return wrapTypedValue(item);
                    }
                }
                return undefined;
            },
        });

        // Sort derived by intra-derived dependencies only (for cycle detection)
        const sortedDerivedIds = sortNodes(Object.keys(doc.derived), (id) => {
            const def = doc.derived![id];
            const expr = def && typeof def === "object" && !Array.isArray(def) && "value" in (def as any)
                ? (def as any).value
                : def;
            return getExpressionDependencies(expr).filter(dep => derivedIds.has(dep));
        }, id => `derived.${id}`);

        for (const id of sortedDerivedIds) {
            const def = doc.derived![id];
            const expr = def && typeof def === "object" && !Array.isArray(def) && "value" in (def as any)
                ? (def as any).value
                : def;
            try {
                const result = evaluateExpressionTyped(expr, makeScalarEvalCtx());
                scalars[id] = result.value;
                scalarTypes[id] = result.type;
            } catch (_e) {
                // Silently skip derived that need objects context — they will be resolved
                // in the unified toposort loop after objects are resolved.
                // Only surface true errors (syntax, division by zero, etc.).
                const e = _e as any;
                if (e instanceof ResolveError) {
                    // Re-throw cycle errors immediately (they come from sortNodes above)
                    if (e.code === "CIRCULAR_DEPENDENCY") throw e;
                    // Otherwise skip (expression may need objects)
                } else {
                    const msg: string = e.message ?? "";
                    const needsObjects =
                        msg.includes("Unknown identifier") ||
                        msg.includes("Cannot resolve geometry function") ||
                        msg.includes("Cannot read");
                    if (!needsObjects) {
                        wrapError(e, id, `derived.${id}`);
                    }
                }
                // else: skip — will be resolved in unified loop when objects are available
            }
        }
    }

    return scalars;
}


/**
 * Evaluate a single derived expression and store the result in scalars.
 * Called from the unified resolver loop after dependent objects/derived are resolved.
 */
export function evaluateSingleDerived(
    id: string,
    def: unknown,
    evalCtx: EvalContext,
    scalarTypes?: Record<string, string>,
): any {
    const expr = def && typeof def === "object" && !Array.isArray(def) && "value" in (def as any)
        ? (def as any).value
        : def;

    try {
        const result = evaluateExpressionTyped(expr, evalCtx);
        if (scalarTypes) scalarTypes[id] = result.type;
        return result.value;
    } catch (e) {
        wrapError(e, id, `derived.${id}`);
    }
}
