/**
 * Checks the arguments of an MCP tool call against the tool's own JSON Schema (the one `tools/list` returns), so the
 * schema a client sees and the check the server makes cannot drift apart. It understands only what those schemas use:
 * strings (with `enum`), booleans, integers (with `minimum` and `maximum`), lists of strings, `required` and unknown
 * keys. The result is one plain sentence the model can act on, or null when the arguments are fine. No library.
 */

/** The longest string and the longest list a tool call may hold, whatever the schema says. */
export const MAX_ARG_STRING = 4096;
export const MAX_ARG_ITEMS = 200;

export interface PropSchema {
  type: string;
  description?: string;
  enum?: readonly string[];
  items?: { type?: string; enum?: readonly string[] };
  minimum?: number;
  maximum?: number;
  maxItems?: number;
}

export interface ArgSchema {
  properties: Record<string, PropSchema>;
  required?: readonly string[];
}

/** An MCP tool as `tools/list` returns it. */
export interface ToolDef {
  name: string;
  title: string;
  description: string;
  inputSchema: ArgSchema & { type: 'object'; additionalProperties: false };
  annotations: { readOnlyHint: boolean; idempotentHint: boolean; openWorldHint: boolean };
}

/** Text from a caller, cut so an error message stays short. */
function shorten(text: string, max = 60): string {
  return text.length > max ? `${text.slice(0, max)}...` : text;
}

function checkValue(key: string, prop: PropSchema, value: unknown): string | null {
  switch (prop.type) {
    case 'string': {
      if (typeof value !== 'string') return `"${key}" must be a string.`;
      if (value.length > MAX_ARG_STRING) return `"${key}" is too long (at most ${MAX_ARG_STRING} characters).`;
      if (prop.enum && !prop.enum.includes(value)) return `"${key}" must be one of: ${prop.enum.join(', ')}.`;
      return null;
    }
    case 'boolean':
      return typeof value === 'boolean' ? null : `"${key}" must be a boolean.`;
    case 'integer': {
      const { minimum: lo, maximum: hi } = prop;
      const ok =
        typeof value === 'number' &&
        Number.isInteger(value) &&
        (lo === undefined || value >= lo) &&
        (hi === undefined || value <= hi);
      if (ok) return null;
      const range =
        lo !== undefined && hi !== undefined ? ` from ${lo} to ${hi}` : lo !== undefined ? ` of at least ${lo}` : '';
      return `"${key}" must be a whole number${range}.`;
    }
    case 'array': {
      if (!Array.isArray(value) || !value.every((x) => typeof x === 'string'))
        return `"${key}" must be a list of strings.`;
      const max = prop.maxItems ?? MAX_ARG_ITEMS;
      if (value.length > max) return `"${key}" has too many items (at most ${max}).`;
      if (value.some((x: string) => x.length > MAX_ARG_STRING))
        return `"${key}" has an item that is too long (at most ${MAX_ARG_STRING} characters).`;
      const allowed = prop.items?.enum;
      const bad = allowed ? value.find((x: string) => !allowed.includes(x)) : undefined;
      if (allowed && bad !== undefined)
        return `Unknown value "${shorten(bad)}" in "${key}". Use one of: ${allowed.join(', ')}.`;
      return null;
    }
    default:
      return null;
  }
}

/** The first problem with `args`, or null. Unknown keys are refused (a prototype name like "constructor" too). */
export function checkArgs(schema: ArgSchema, args: Record<string, unknown>): string | null {
  const known = Object.keys(schema.properties);
  for (const key of Object.keys(args)) {
    if (!Object.hasOwn(schema.properties, key)) {
      return `Unknown argument "${shorten(key)}". ${known.length ? `Allowed: ${known.join(', ')}.` : 'This tool takes no arguments.'}`;
    }
  }
  for (const key of schema.required ?? []) {
    if (args[key] === undefined) return `Missing required argument "${key}".`;
  }
  for (const [key, prop] of Object.entries(schema.properties)) {
    const value = args[key];
    if (value === undefined) continue;
    const problem = checkValue(key, prop, value);
    if (problem) return problem;
  }
  return null;
}
