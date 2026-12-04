// Reading a tool call's arguments while they stream: the model sends them as JSON a few characters at a time, and the
// panel shows one string field (done's summary) as it grows. Only the top-level object is read; nothing is validated.

interface ReadString {
  value: string;
  /** The index after the closing quote. */
  end: number;
  closed: boolean;
}

const ESCAPES: Record<string, string> = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };

/** The JSON string that starts at `start` (its opening quote), decoded as far as it has arrived. */
function readString(json: string, start: number): ReadString {
  let value = '';
  let i = start + 1;
  while (i < json.length) {
    const c = json[i];
    if (c === '"') return { value, end: i + 1, closed: true };
    if (c !== '\\') {
      value += c;
      i++;
      continue;
    }
    // An escape cut off at the end waits for the rest of it.
    if (i + 1 >= json.length) break;
    const e = json[i + 1];
    if (e === 'u') {
      const hex = json.slice(i + 2, i + 6);
      if (hex.length < 4) break;
      if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
        value += hex;
        i += 6;
        continue;
      }
      value += String.fromCharCode(parseInt(hex, 16));
      i += 6;
      continue;
    }
    value += ESCAPES[e] ?? e;
    i += 2;
  }
  // Half of a surrogate pair waits for the other half.
  const last = value.charCodeAt(value.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) value = value.slice(0, -1);
  return { value, end: json.length, closed: false };
}

/** The index after the value that starts at `start`, or -1 when it has not all arrived. */
function skipValue(json: string, start: number): number {
  const c = json[start];
  if (c === '"') {
    const read = readString(json, start);
    return read.closed ? read.end : -1;
  }
  if (c === '{' || c === '[') {
    let depth = 0;
    for (let i = start; i < json.length; i++) {
      const d = json[i];
      if (d === '"') {
        const read = readString(json, i);
        if (!read.closed) return -1;
        i = read.end - 1;
      } else if (d === '{' || d === '[') depth++;
      else if (d === '}' || d === ']') {
        depth--;
        if (depth === 0) return i + 1;
      }
    }
    return -1;
  }
  // A number, true, false or null: it ends at the next comma, brace or space.
  for (let i = start; i < json.length; i++) if (/[,}\]\s]/.test(json[i])) return i;
  return -1;
}

/**
 * The value of one top-level string field of a JSON object that may still be arriving, decoded as far as it has come.
 * Null while the field has not started, or when its value is not a string.
 */
export function partialStringField(json: string, key: string): string | null {
  const n = json.length;
  let i = 0;
  const space = () => {
    while (i < n && /\s/.test(json[i])) i++;
  };
  space();
  if (json[i] !== '{') return null;
  i++;
  for (;;) {
    space();
    if (i >= n || json[i] === '}') return null;
    if (json[i] === ',') {
      i++;
      continue;
    }
    if (json[i] !== '"') return null;
    const name = readString(json, i);
    if (!name.closed) return null;
    i = name.end;
    space();
    if (json[i] !== ':') return null;
    i++;
    space();
    if (i >= n) return null;
    if (name.value === key) return json[i] === '"' ? readString(json, i).value : null;
    i = skipValue(json, i);
    if (i < 0) return null;
  }
}
