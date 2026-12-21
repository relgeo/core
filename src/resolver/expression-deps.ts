import { KNOWN_FUNCTIONS, RESERVED_KEYWORDS } from "../constants";

function tokenizeDependencies(expr: unknown): string[] {
    if (typeof expr !== "string") return [];

    // Match numeric literals (including unit suffixes and exponents) and quoted
    // strings as whole tokens, just as the evaluator does.
    const tokens = expr.match(/(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?(?:px|mm|cm|in|deg|rad|m|%(?![a-zA-Z0-9_.]))?|[a-zA-Z_][a-zA-Z0-9_]*|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s]/g) ?? [];
    return tokens;
}

export function getExpressionDependencies(expr: unknown): string[] {
    const tokens = tokenizeDependencies(expr);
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

/** Resolve qualified generated object IDs without treating member names as roots. */
export function getExpressionReferencePaths(expr: unknown): string[] {
    const tokens = tokenizeDependencies(expr);
    const paths: string[] = [];
    for (let i = 0; i < tokens.length; i++) {
        const root = tokens[i];
        if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(root) || tokens[i - 1] === "." ||
            RESERVED_KEYWORDS.has(root) || (KNOWN_FUNCTIONS.has(root) && tokens[i + 1] === "(")) continue;
        let path = root;
        paths.push(path);
        let j = i + 1;
        while (tokens[j] === "." && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(tokens[j + 1] ?? "")) {
            path += "." + tokens[j + 1];
            paths.push(path);
            j += 2;
        }
        i = j - 1;
    }
    return paths;
}
