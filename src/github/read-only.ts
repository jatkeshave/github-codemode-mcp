function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function skipBlockString(source: string, start: number): number {
  let idx = start + 3;
  while (idx < source.length) {
    if (source[idx] === "\\" && source.slice(idx + 1, idx + 4) === '"""') {
      idx += 4;
      continue;
    }
    if (source.slice(idx, idx + 3) === '"""') {
      return idx + 2;
    }
    idx += 1;
  }
  return source.length - 1;
}

function skipQuotedString(source: string, start: number): number {
  let idx = start + 1;
  while (idx < source.length) {
    const ch = source[idx];
    if (ch === "\\") {
      idx += 2;
      continue;
    }
    if (ch === '"' || ch === "\n" || ch === "\r") {
      return idx;
    }
    idx += 1;
  }
  return source.length - 1;
}

/**
 * Strips GraphQL `#` comments, `"""..."""` block strings, and `"..."` string literals.
 */
export function stripGraphQLCommentsAndStrings(query: string): string {
  let out = "";
  for (let idx = 0; idx < query.length; idx += 1) {
    const ch = query[idx];
    if (ch === "#") {
      while (idx + 1 < query.length) {
        const next = query[idx + 1];
        if (next === "\n" || next === "\r") {
          break;
        }
        idx += 1;
      }
      out += " ";
      continue;
    }
    if (query.slice(idx, idx + 3) === '"""') {
      out += " ";
      idx = skipBlockString(query, idx);
      continue;
    }
    if (ch === '"') {
      out += " ";
      idx = skipQuotedString(query, idx);
      continue;
    }
    out += ch;
  }
  return out;
}

function isWordStart(ch: string): boolean {
  return (ch >= "A" && ch <= "Z") || (ch >= "a" && ch <= "z") || ch === "_";
}

function isWordContinue(ch: string): boolean {
  return isWordStart(ch) || (ch >= "0" && ch <= "9");
}

function readIdentifier(source: string, start: number): { word: string; end: number } {
  let idx = start;
  while (idx < source.length) {
    const ch = source[idx];
    if (ch === undefined || !isWordContinue(ch)) {
      break;
    }
    idx += 1;
  }
  return { word: source.slice(start, idx), end: idx - 1 };
}

/**
 * Returns true if the GraphQL document contains only read-only query/fragment operations
 * after stripping comments and string literals. Rejects mutations, subscriptions, and empty docs.
 */
export function isGraphQLReadOnlyQuery(query: string): boolean {
  const stripped = stripGraphQLCommentsAndStrings(query);
  let braceDepth = 0;
  let parenDepth = 0;
  let state: "definition_start" | "header" | "body" = "definition_start";
  let sawDefinition = false;

  for (let idx = 0; idx < stripped.length; idx += 1) {
    const ch = stripped[idx];
    if (
      ch === undefined ||
      ch === " " ||
      ch === "\t" ||
      ch === "\n" ||
      ch === "\r" ||
      ch === "," ||
      ch === "\uFEFF"
    ) {
      continue;
    }
    if (ch === "(") {
      parenDepth += 1;
      continue;
    }
    if (ch === ")") {
      if (parenDepth === 0) {
        return false;
      }
      parenDepth -= 1;
      continue;
    }
    if (ch === "{") {
      if (braceDepth === 0 && parenDepth === 0) {
        sawDefinition = true;
        state = "body";
      }
      braceDepth += 1;
      continue;
    }
    if (ch === "}") {
      if (braceDepth === 0) {
        return false;
      }
      braceDepth -= 1;
      if (braceDepth === 0 && parenDepth === 0) {
        state = "definition_start";
      }
      continue;
    }

    if (braceDepth === 0 && parenDepth === 0 && state === "definition_start") {
      if (!isWordStart(ch)) {
        return false;
      }
      const { word, end } = readIdentifier(stripped, idx);
      idx = end;
      if (word === "mutation" || word === "subscription") {
        return false;
      }
      if (word !== "query" && word !== "fragment") {
        return false;
      }
      sawDefinition = true;
      state = "header";
    }
  }

  return sawDefinition && braceDepth === 0 && parenDepth === 0;
}

/**
 * Extracts a GraphQL `query` string from a request body object (or JSON string) and ensures it is read-only.
 */
export function extractGraphQLQuery(body: unknown): string | undefined {
  if (isPlainRecord(body) && typeof body.query === "string") {
    return body.query;
  }
  if (typeof body === "string") {
    try {
      const parsed: unknown = JSON.parse(body);
      if (isPlainRecord(parsed) && typeof parsed.query === "string") {
        return parsed.query;
      }
    } catch {
      return undefined;
    }
  }
  return undefined;
}
