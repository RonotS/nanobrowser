// Markdown still being revealed is cut part way through its syntax: a table before its |---| row, a code block before
// its closing fence, a link before its address, ** before the words it makes bold. Shown as it is, each flashes as
// raw characters and then turns into what it is. settleMarkdown shows such text as it will be: it holds back what
// cannot be shown yet and closes what is open. Only text still revealing goes through it; finished text never does.

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
/** A line that is only the start of a block (a bullet, a heading's #, a rule or underline in progress, a quote's >). */
const BARE_MARKER = /^\s*(?:[-*+=_]+|#{1,6}|>|\d+[.)]?)\s*$/;
const TABLE_ROW = /^\s*\|/;

export function settleMarkdown(text: string): string {
  const lines = text.split('\n');
  // An open code fence: what follows it is code, closed at the end.
  let fence = '';
  let opened = -1;
  for (const [i, line] of lines.entries()) {
    const m = FENCE.exec(line);
    if (!m) continue;
    if (!fence) {
      // A backtick fence's info string has no backticks: "```a`" is inline code, not a fence.
      if (m[1][0] === '`' && m[2].includes('`')) continue;
      fence = m[1];
      opened = i;
    } else if (m[1][0] === fence[0] && m[1].length >= fence.length && !m[2].trim()) {
      fence = '';
    }
  }
  if (fence) {
    // The opening line itself still arriving (its language part way): it waits for its line end.
    if (opened === lines.length - 1) return settleProse(lines.slice(0, -1).join('\n'));
    // A closing fence part way.
    const last = lines.at(-1)!;
    const code = last && new RegExp(`^ {0,3}\\${fence[0]}+$`).test(last) ? lines.slice(0, -1) : lines;
    const body = code.join('\n');
    return body.endsWith('\n') ? `${body}${fence}` : `${body}\n${fence}`;
  }
  return settleProse(text);
}

function settleProse(text: string): string {
  const lines = text.replace(/\s+$/, '').split('\n');
  if (lines.length === 1 && !lines[0]) return '';
  // A table shows once its |---| row is in and the next row has begun; until then its lines wait.
  let first = lines.length;
  while (first > 0 && TABLE_ROW.test(lines[first - 1])) first--;
  const run = lines.length - first;
  if (run === 1 || run === 2) return settleProse(lines.slice(0, first).join('\n'));
  const last = cutLink(lines.at(-1)!).replace(/\s+$/, '');
  if (!last || BARE_MARKER.test(last)) return settleProse(lines.slice(0, -1).join('\n'));
  lines[lines.length - 1] = balanceInline(last);
  return lines.join('\n');
}

/** The line without a link (or image) at its end that has not all arrived: "[text", "[text]" or "[text](addr". */
function cutLink(line: string): string {
  for (let i = line.length - 1; i >= 0; i--) {
    if (line[i] !== '[' || line[i - 1] === '\\') continue;
    const rest = line.slice(i);
    if (/^\[[^\]]*$/.test(rest) || /^\[[^\]]*\]$/.test(rest) || /^\[[^\]]*\]\([^)]*$/.test(rest)) {
      return line.slice(0, line[i - 1] === '!' ? i - 1 : i);
    }
    return line;
  }
  return line;
}

/**
 * The line with its open inline code and bold or italic closed, and no lone marker at its end, so no ** or ` shows as
 * itself for a moment. Only `*` emphasis is closed: `_` is too often part of a name.
 */
function balanceInline(line: string): string {
  // A marker at the very end has nothing after it yet.
  let out = line.replace(/(?<!\\)[*_~`]+$/, '').replace(/\s+$/, '');
  let code = 0;
  const stack: string[] = [];
  for (let i = 0; i < out.length;) {
    const c = out[i];
    if (c === '\\') {
      i += 2;
      continue;
    }
    if (c === '`') {
      let n = 1;
      while (out[i + n] === '`') n++;
      if (!code) code = n;
      else if (n === code) code = 0;
      i += n;
      continue;
    }
    if (c === '*' && !code) {
      let n = 1;
      while (out[i + n] === '*') n++;
      const before = out[i - 1];
      const after = out[i + n];
      const closes = before !== undefined && !/\s/.test(before);
      const opens = after !== undefined && !/\s/.test(after);
      let left = n;
      while (left > 0 && closes && stack.length) {
        const top = stack.at(-1)!;
        if (top.length > left) break;
        stack.pop();
        left -= top.length;
      }
      if (left > 0 && opens) {
        if (left >= 2) stack.push('**');
        if (left % 2 === 1) stack.push('*');
      }
      i += n;
      continue;
    }
    i++;
  }
  if (code) out = `${out}${'`'.repeat(code)}`;
  if (stack.length) out = `${out.replace(/\s+$/, '')}${stack.reverse().join('')}`;
  return out;
}
