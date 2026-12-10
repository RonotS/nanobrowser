// Half of an emoji in a request. Text cut at a character count can end between the two UTF-16 halves of an emoji (a
// "surrogate pair"). JSON.stringify writes the lone half as an escape such as `\ud83d`, and Anthropic refuses the whole
// request body: "The request body is not valid JSON: unexpected end of hex escape at line 1 column …". The half stays
// in the conversation, so every later message in that chat failed the same way (Marlon's chat, Dec 8 2026: a Command
// Center answer cut at 24,000 characters through an emoji). The cuts now keep whole characters (`safeEnd`), and every
// model request is cleaned on its way out (`wellFormedFetch`), which also brings such a chat back.

const LONE_HALF = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** The text with each lone half of a split character replaced by U+FFFD, the replacement character. */
export function wellFormed(text: string): string {
  return text.replace(LONE_HALF, '\uFFFD');
}

/** An end for `text.slice(…, end)` that does not split a character in two: one earlier when `end` falls inside a pair. */
export function safeEnd(text: string, end: number): number {
  if (end <= 0 || end >= text.length) return end;
  const before = text.charCodeAt(end - 1);
  const after = text.charCodeAt(end);
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff ? end - 1 : end;
}

// In JSON text: an escaped backslash (taken whole, so the scan never starts inside one), an escaped pair, or an escaped
// half on its own. JSON.stringify writes a whole pair as the character itself and only a lone half as an escape.
const ESCAPES = /\\\\|\\u[dD][89abAB][0-9a-fA-F]{2}\\u[dD][c-fC-F][0-9a-fA-F]{2}|\\u[dD][89a-fA-F][0-9a-fA-F]{2}/g;

/** JSON text with each escaped lone half (`\ud83d` with no partner) written as U+FFFD's escape, a raw one as U+FFFD. */
export function wellFormedJson(json: string): string {
  // Only a lone half's escape is six characters long (a backslash is two, a pair twelve).
  const escaped = json.includes('\\u')
    ? json.replace(ESCAPES, match => (match.length === 6 ? '\\ufffd' : match))
    : json;
  return wellFormed(escaped);
}

/** A fetch whose JSON request bodies never carry half a character. Bodies that are not text pass as they are. */
export function wellFormedFetch(base?: typeof fetch): typeof fetch {
  // The global fetch is looked up at each call, as the SDK does when it is given none.
  const send: typeof fetch = base ?? ((input, init) => globalThis.fetch(input, init));
  return (input, init) => {
    const body = init?.body;
    if (typeof body !== 'string') return send(input, init);
    const clean = wellFormedJson(body);
    return send(input, clean === body ? init : { ...init, body: clean });
  };
}
