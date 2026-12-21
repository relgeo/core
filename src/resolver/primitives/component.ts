import { evaluateExpression } from "../../evaluator";
import { isNumericLiteral, normalizeDeclaredNumber } from "../../units";
import { isParameterDeclaration, normalizeParameterValue } from "../parameter-values";
import { ResolveContext, ResolveError } from "../types";
import { createEvalContext } from "../eval-context";
import { resolveObject } from "../objects";
import { sortObjects, sortUnified } from "../../graph";
import { evaluateSingleDerived } from "../values";
import { getExpressionDependencies } from "../expression-deps";
import { calculateBoundingBox } from "../geometry-utils";
import { applyObjectPlacementAndTransform } from "./utils";
import { resolveStructuredInherit } from "../inherit";
import { sortNodes } from "../../graph";
import { normalizeErrorCode, stripErrorCodePrefix } from "../../errors";
import { componentHasTargetEffects, prepareTargetEffects } from "../target-effects";

function componentParameterExpression(value: unknown): unknown {
    if (isParameterDeclaration(value) && "default" in value) {
        return value.default;
    }
    return value;
}

function evaluateComponentParameter(
    value: unknown,
    evalCtx: ReturnType<typeof createEvalContext>,
    parameterType?: string,
    objectId?: string,
    path?: string,
    definition?: unknown,
): unknown {
    const numeric = parameterType !== undefined && ["number", "length", "angle", "percent"].includes(parameterType);
    if (numeric && (typeof value !== "string" || isNumericLiteral(value))) {
        return normalizeDeclaredNumber(value, parameterType!, evalCtx.targetUnit, path ?? "params");
    }
    if (parameterType === "boolean" && (typeof value !== "string" || value === "true" || value === "false")) {
        return normalizeParameterValue(value, definition ?? parameterType, evalCtx.targetUnit, path ?? "params");
    }
    if (["point", "vector", "object", "array"].includes(parameterType ?? "") && typeof value !== "string") {
        return normalizeParameterValue(value, definition ?? parameterType, evalCtx.targetUnit, path ?? "params");
    }
    if (typeof value !== "string") {
        if (parameterType === "string" || parameterType === "enum") {
            return normalizeParameterValue(value, definition ?? parameterType, evalCtx.targetUnit, path ?? "params");
        }
        return value;
    }
    if (parameterType === "objectRef") return evalCtx.scalars[value] ?? value;
    if (parameterType === "string" || parameterType === "enum") return value;
    try {
        const result = evaluateExpression(value, evalCtx);
        if (numeric && (typeof result !== "number" || !Number.isFinite(result))) {
            throw new ResolveError(`Component parameter must be a finite ${parameterType}`, "TYPE_MISMATCH", objectId, path);
        }
        if (["point", "vector", "object", "array", "boolean"].includes(parameterType ?? "")) {
            return normalizeParameterValue(result, definition ?? parameterType, evalCtx.targetUnit, path ?? "params");
        }
        return result;
    } catch (error: any) {
        // Untyped shorthand parameters may be string literals. Typed numeric
        // and geometric parameters must surface expression failures instead of
        // deferring an invalid value to a later object resolution.
        if (parameterType === undefined) return value;
        const message = stripErrorCodePrefix(error instanceof Error ? error.message : String(error));
        throw new ResolveError(
            message,
            normalizeErrorCode(error?.code, message, "INVALID_VALUE"),
            objectId,
            path,
        );
    }
}

function getComponentParameterDependencies(value: unknown, parameterIds: Set<string>): string[] {
    if (typeof value !== "string") return [];
    return getExpressionDependencies(value).filter((identifier) => parameterIds.has(identifier));
}

export function resolveComponent(
    id: string,
    obj: any,
    ctx: ResolveContext
): any {
    const compName = obj.use;
    if (!ctx.doc.components || !ctx.doc.components[compName]) {
        throw new ResolveError(`Component definition not found: ${compName}`, "COMPONENT_NOT_FOUND", id);
    }
    const compDef = ctx.doc.components[compName];

    // Create an evaluation context for the instance parameters
    const evalCtx = createEvalContext(ctx);
    const localScalars: Record<string, any> = {};

    // 1. Resolve component parameters in dependency order. A component
    // parameter is scoped to the instance, so defaults such as
    // `width: base * 2` must see `base` from the same component rather than
    // accidentally resolving against document globals.
    const parameterIds = Object.keys(compDef.parameters || {});
    const parameterDependencies = (name: string, value: unknown) => {
        const def = compDef.parameters?.[name] as any;
        if (["objectRef", "string", "enum"].includes(def?.type) || Object.values(compDef.effects ?? {}).some((effect: any) => effect.target === name)) return [];
        return getComponentParameterDependencies(value, new Set(parameterIds));
    };
    const effectiveValues = new Map<string, unknown>();
    let parameterOrder: string[] = [];
    if (compDef.parameters) {
        for (const pName of parameterIds) {
            const definition = compDef.parameters[pName];
            const defaultValue = componentParameterExpression(definition);
            const suppliedValue = obj.params && Object.prototype.hasOwnProperty.call(obj.params, pName)
                ? obj.params[pName]
                : defaultValue;
            effectiveValues.set(pName, suppliedValue);
        }

        parameterOrder = sortNodes(parameterIds, (pName) => {
            const value = effectiveValues.get(pName);
            return parameterDependencies(pName, value);
        }, pName => `objects.${id}.params.${pName}`);

        for (const pName of parameterOrder) {
            const value = effectiveValues.get(pName);
            const definition = compDef.parameters[pName];
            const parameterType = Object.values(compDef.effects ?? {}).some((effect: any) => effect.target === pName)
                ? "objectRef" : definition && typeof definition === "object" && !Array.isArray(definition)
                ? (definition as any).type : undefined;
            const parameterEvalCtx = createEvalContext({
                ...ctx,
                scalars: { ...ctx.scalars, ...localScalars },
            });
            localScalars[pName] = evaluateComponentParameter(value, parameterEvalCtx, parameterType, id, `objects.${id}.params.${pName}`, definition);
        }
    }

    // 2. Apply inherited structured parameter sources, then local instance parameters
    if (obj.params) {
        const inheritedParams = (obj.params as any).inherit !== undefined
            ? resolveStructuredInherit((obj.params as any).inherit, ctx)
            : {};

        for (const [pName, pVal] of Object.entries(inheritedParams)) {
            const definition = compDef.parameters?.[pName];
            const parameterType = Object.values(compDef.effects ?? {}).some((effect: any) => effect.target === pName)
                ? "objectRef" : definition && typeof definition === "object" && !Array.isArray(definition)
                ? (definition as any).type : undefined;
            const inheritedEvalCtx = createEvalContext({
                ...ctx,
                scalars: { ...ctx.scalars, ...localScalars },
            });
            const evaluated = evaluateComponentParameter(pVal, inheritedEvalCtx, parameterType, id, `objects.${id}.params.inherit.${pName}`, definition);
            localScalars[pName] = evaluated;
            effectiveValues.set(pName, pVal);
        }

        for (const [pName, pVal] of Object.entries(obj.params)) {
            if (pName === "inherit") continue;
            const definition = compDef.parameters?.[pName];
            const parameterType = Object.values(compDef.effects ?? {}).some((effect: any) => effect.target === pName)
                ? "objectRef" : definition && typeof definition === "object" && !Array.isArray(definition)
                ? (definition as any).type : undefined;
            const localParamEvalCtx = createEvalContext({
                ...ctx,
                scalars: { ...ctx.scalars, ...localScalars },
            });
            const evaluated = evaluateComponentParameter(pVal, localParamEvalCtx, parameterType, id, `objects.${id}.params.${pName}`, definition);
            localScalars[pName] = evaluated;
            effectiveValues.set(pName, pVal);
        }

        // Inherited values and instance overrides may themselves depend on
        // component parameters. Re-evaluate the final effective values in the
        // same topological order used for defaults so YAML/object declaration
        // order cannot change the component result.
        parameterOrder = sortNodes(parameterIds, (pName) => {
            return parameterDependencies(pName, effectiveValues.get(pName));
        }, pName => `objects.${id}.params.${pName}`);
        for (const pName of parameterOrder) {
            const value = effectiveValues.get(pName);
            const definition = compDef.parameters?.[pName];
            const parameterType = Object.values(compDef.effects ?? {}).some((effect: any) => effect.target === pName)
                ? "objectRef" : definition && typeof definition === "object" && !Array.isArray(definition)
                ? (definition as any).type : undefined;
            const orderedEvalCtx = createEvalContext({
                ...ctx,
                scalars: { ...ctx.scalars, ...localScalars },
            });
            localScalars[pName] = evaluateComponentParameter(value, orderedEvalCtx, parameterType, id, `objects.${id}.params.${pName}`, definition);
        }
    }

    const localResolvedInnerObjects: Record<string, any> = {};
    // Component declarations shadow enclosing names throughout the local scope.
    const inheritedScalars = { ...ctx.scalars };
    const inheritedObjects = { ...ctx.objects };
    for (const name of [...Object.keys(compDef.derived || {}), ...Object.keys(compDef.objects || {})]) {
        delete inheritedScalars[name];
        delete inheritedObjects[name];
    }
    const nestedCtx: ResolveContext = {
        ...ctx,
        scalars: { ...inheritedScalars, ...localScalars },
        scalarTypes: { ...ctx.scalarTypes, ...Object.fromEntries(Object.entries(compDef.parameters ?? {}).map(([name, def]: [string, any]) => [name, def?.type ?? "unknown"])) },
        objects: inheritedObjects,
    };

    const prepared = prepareTargetEffects({
        version: ctx.doc.version,
        scene: ctx.doc.scene,
        objects: compDef.objects,
        derived: compDef.derived,
        components: ctx.doc.components,
        parameters: Object.fromEntries(Object.entries(localScalars).map(([key, value]) => [key, { default: value }])) as any,
    }, ctx.objects);
    const innerObjects = prepared.doc.objects ?? {};
    const innerDerived = prepared.doc.derived;
    const isHidden = (name: string) => [...prepared.hidden].some(hidden =>
        name === hidden || name.startsWith(hidden + "[") || name.startsWith(hidden + "."));
    const publish = (innerId: string, resolved: any) => {
        const prefixedId = `${id}.${innerId}`;
        nestedCtx.objects[innerId] = resolved;
        if (isHidden(innerId)) return;
        localResolvedInnerObjects[innerId] = resolved;
        ctx.objects[prefixedId] = resolved;
        for (const [key, value] of Object.entries(nestedCtx.objects)) {
            if (key.startsWith(prefixedId + ".") && !isHidden(key.slice(id.length + 1))) ctx.objects[key] = value;
        }
    };
    const hasDerived = !!(innerDerived && Object.keys(innerDerived).length > 0);

    // 3 & 4. Topologically sort and resolve inner objects (and derived)
    if (hasDerived) {
        const unifiedOrder = sortUnified(innerObjects || {}, innerDerived || {}, prepared.doc);

        for (const node of unifiedOrder) {
            if (node.kind === "object") {
                const innerObj = innerObjects[node.id];
                const prefixedId = `${id}.${node.id}`;
                
                const resolvedInner = resolveObject(prefixedId, innerObj, {
                    ...nestedCtx,
                    currentObjectId: prefixedId,
                });

                if (resolvedInner !== undefined) {
                    publish(node.id, resolvedInner);
                }
            } else {
                // Derived node
                const evalCtx = createEvalContext(nestedCtx);
                const result = evaluateSingleDerived(node.id, innerDerived![node.id], evalCtx, nestedCtx.scalarTypes);
                nestedCtx.scalars[node.id] = result;
            }
        }
    } else {
        const innerSortedIds = sortObjects(innerObjects || {}, prepared.doc);

        for (const innerId of innerSortedIds) {
            const innerObj = innerObjects[innerId];
            const prefixedId = `${id}.${innerId}`;
            
            const resolvedInner = resolveObject(prefixedId, innerObj, {
                ...nestedCtx,
                currentObjectId: prefixedId,
            });

            if (resolvedInner !== undefined) {
                publish(innerId, resolvedInner);
            }
        }
    }

    // 5. Build component exports as custom anchors
    const resolvedAnchors: Record<string, any> = {};
    const hasExports = compDef.exports && Object.keys(compDef.exports).length > 0;
    if (compDef.exports) {
        for (const [expName, expExpr] of Object.entries(prepared.rewrite(compDef.exports))) {
            const expVal = evaluateExpression(expExpr as string, createEvalContext(nestedCtx));
            resolvedAnchors[expName] = expVal;
        }
    }

    // 5.5 Apply Placement and Transform to the Component
    const bboxObjects = componentHasTargetEffects(ctx.doc, compName)
        ? Object.fromEntries(Object.entries(ctx.objects).filter(([key]) => key.startsWith(id + ".")))
        : undefined;
    const bbox = bboxObjects
        ? calculateBoundingBox(bboxObjects, undefined, { includeInvisible: true })
        : calculateBoundingBox(localResolvedInnerObjects);
    const { resolvedTransform, dx, dy } = applyObjectPlacementAndTransform(obj, bbox, ctx, resolvedAnchors);
    const finalTransform = resolvedTransform || [];
    if (dx !== 0 || dy !== 0) {
        finalTransform.unshift({ type: "translate", x: dx, y: dy });
    }

    // 6. Return resolved component object
    return {
        id,
        type: "component",
        use: compName,
        meta: obj.meta,
        anchors: resolvedAnchors,
        hasExports,
        transform: finalTransform.length > 0 ? finalTransform : undefined,        
        children: Object.keys(localResolvedInnerObjects).map(innerId => `${id}.${innerId}`),
    };
}
