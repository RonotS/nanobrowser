// How a Command Center tool is put into words for a model: its arguments as a signature, one line per argument, and its
// arguments in full after a call it refused. Both agents use these (the browser agent's prompt in src/agent, the voice
// agent's instructions in the side panel), so they live with the connection, which either may import.

/** What these need of a tool. */
export interface DescribedTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/** Command Center's tool that finds a page on its map; `go_to` asks it. */
export const FIND_PAGE = 'find_page';
/** Command Center's tool for a page's How To video, which the panel shows as a card to play (src/store/how-to.ts). */
export const HOW_TO_VIDEO = 'how_to_video';

/** The first sentence of a description, at most `max` characters. */
export function firstSentence(text: string, max = 180): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const end = flat.search(/[.!?](\s|$)/);
  const sentence = end >= 0 ? flat.slice(0, end + 1) : flat;
  return sentence.length > max ? `${sentence.slice(0, max - 1).trimEnd()}…` : sentence;
}

function typeOf(schema: Record<string, unknown>): string {
  if (Array.isArray(schema.enum) && schema.enum.length && schema.enum.length <= 8) {
    return schema.enum.map(v => JSON.stringify(v)).join('|');
  }
  const type = schema.type;
  if (type === 'array') {
    const items = (schema.items ?? {}) as Record<string, unknown>;
    return `${typeOf(items)}[]`;
  }
  if (Array.isArray(type)) return type.filter(t => t !== 'null').join('|') || 'any';
  return typeof type === 'string' ? type : 'any';
}

/** A tool's arguments as one short signature: `get_client(clientId: string, days?: number)`. */
export function signature(tool: Pick<DescribedTool, 'name' | 'inputSchema'>): string {
  const properties = (tool.inputSchema?.properties ?? {}) as Record<string, Record<string, unknown>>;
  const required = new Set((tool.inputSchema?.required as string[] | undefined) ?? []);
  const params = Object.entries(properties).map(
    ([name, schema]) => `${name}${required.has(name) ? '' : '?'}: ${typeOf(schema ?? {})}`,
  );
  return `${tool.name}(${params.join(', ')})`;
}

/** What an argument is for, in a few words: the first sentence of its description. */
function hint(schema: Record<string, unknown>): string {
  return typeof schema.description === 'string' ? firstSentence(schema.description, 120) : '';
}

/**
 * A tool's arguments, one per line, each with what it is for. The signature alone names an argument and its type; in
 * Aaron's tests the agent then passed date ranges under names Command Center does not use ("the performance calls
 * failed on the window names") and read a calendar tool's default month as the whole answer.
 */
export function argumentLines(tool: Pick<DescribedTool, 'inputSchema'>, indent = '    '): string[] {
  const properties = (tool.inputSchema?.properties ?? {}) as Record<string, Record<string, unknown>>;
  return Object.entries(properties)
    .map(([name, schema]) => [name, hint(schema ?? {})] as const)
    .filter(([, text]) => text)
    .map(([name, text]) => `${indent}${name}: ${text}`);
}

/** A tool's arguments in full, added to an answer that refused them, so the next call names them right. */
export function argumentHelp(tool: DescribedTool, max = 1_800): string {
  const properties = (tool.inputSchema?.properties ?? {}) as Record<string, Record<string, unknown>>;
  const required = new Set((tool.inputSchema?.required as string[] | undefined) ?? []);
  const lines = Object.entries(properties).map(
    ([name, schema]) =>
      `- ${name}${required.has(name) ? ' (required)' : ''}: ${typeOf(schema ?? {})}${typeof schema?.description === 'string' ? `. ${schema.description.replace(/\s+/g, ' ').trim()}` : ''}`,
  );
  if (!lines.length) return `${tool.name} takes no arguments.`;
  const text = [`The arguments of ${tool.name}:`, ...lines].join('\n');
  return text.length > max ? `${text.slice(0, max)}…` : text;
}
