import { KNOWN_FUNCTIONS, RESERVED_KEYWORDS } from "../constants";

export function getExpressionDependencies(expr: unknown): string[] {
    if (typeof expr !== "string") return [];

    // Match numeric literals (including unit suffixes and exponents) and quoted
    // strings as whole tokens, just as the evaluator does.
    const tokens = expr.match(/(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?(?:px|mm|cm|in|deg|rad|m|%(?![a-zA-Z0-9_.]))?|[a-zA-Z_][a-zA-Z0-9_]*|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s]/g) ?? [];
    const deps = new Set<string>();
    for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i];
        if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(token)) continue;
        if (tokens[i - 1] === "." || RESERVED_KEYWORDS.has(token)) continue;
        if (KNOWN_FUNCTIONS.has(token) && tokens[i + 1] === "(") continue;
        deps.add(token);
    }

    return [...deps];
}
