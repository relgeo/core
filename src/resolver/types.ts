import type { LengthUnit, RelGeoMode, RelGeoError, RelGeoErrorCode, SourceRange, TextMetricsProvider } from "../types";

export interface ResolveOptions {
    profile?: string;
    targetUnit?: LengthUnit;
    overrides?: Record<string, any>;
    mode?: RelGeoMode;
    textMetrics?: TextMetricsProvider;
    /** Select a declared view; an absent or unknown id means whole-scene mode. */
    viewId?: string;
}

export interface ResolveContext {
    scalars: Record<string, any>;
    objects: Record<string, any>;
    targetUnit: LengthUnit;
    parentMap?: Map<string, string>;
    currentObjectId?: string;
    mode?: RelGeoMode;
    textMetrics: TextMetricsProvider;
    doc?: any;
    scalarTypes?: Record<string, string>;
}

export class ResolveError extends Error implements RelGeoError {
    phase = "resolve" as const;
    severity = "error" as const;
    range?: SourceRange;
    dependencyChain?: string[];

    constructor(
        message: string,
        // Geometry and other child packages may contribute stable diagnostic
        // codes at this boundary. Keep the core catalog typed while allowing
        // those adapter-owned codes to pass through without erasure.
        public code?: RelGeoErrorCode | string,
        public objectId?: string,
        public path?: string,
        range?: SourceRange,
        dependencyChain?: string[],
    ) {
        const fullMessage = code ? `${code}: ${message}` : message;
        super(fullMessage);
        this.message = fullMessage;
        this.name = "ResolveError";
        this.range = range;
        this.dependencyChain = dependencyChain;
    }
}
