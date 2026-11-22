const MAX_JSON_CHARS = 200_000;

export class JsonExtractError extends Error {}

/**
 * Pull one JSON object out of a model reply (plain, or inside a ``` fence, or surrounded by prose).
 * The text is untrusted: it is only ever parsed as data, never evaluated, and size is capped.
 */
export function extractJsonObject(reply: string): unknown {
  if (reply.length > MAX_JSON_CHARS) throw new JsonExtractError("The reply is too large to be a plan.");
  const text = reply.trim();
  const fenced = /```(?:json)?\s*\n([\s\S]*?)```/i.exec(text);
  const source = fenced?.[1] ?? text;
  const start = source.indexOf("{");
  if (start === -1) throw new JsonExtractError("The reply did not contain a JSON object.");
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < source.length; i++) {
    const ch = source[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(source.slice(start, i + 1)) as unknown;
        } catch {
          throw new JsonExtractError("The JSON in the reply could not be parsed.");
        }
      }
    }
  }
  throw new JsonExtractError("The JSON object in the reply was not complete.");
}
