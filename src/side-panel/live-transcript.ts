// What the person said on a GPT-Live call, as the side panel needs it. Pure: no browser, no network.
//
// GPT-Live sends what it hears as pieces of text with the time they were said (session.input_transcript.delta:
// delta, start_ms, end_ms) and nothing that marks the end of a sentence or a turn. When it hands a request over
// (session.delegation.created) it sends no text either, only the time the request ended (offset_ms): the request is
// whatever the person said since the last hand-over, up to that time. Checked live 2026-12-02.

export interface TranscriptPiece {
  delta: string;
  start_ms: number;
  end_ms: number;
}

/** Pieces of transcript joined as text: each piece carries its own leading space. */
export function joinPieces(pieces: TranscriptPiece[]): string {
  return pieces
    .map(p => p.delta)
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Allowance for a piece that ends a little after the hand-over's time (the last word's timing is rounded). */
const SLACK_MS = 400;

/** Everything the person said in a call, and how much of it was already handed over. */
export class TranscriptBuffer {
  #pieces: TranscriptPiece[] = [];
  /** The end of the last piece handed over. */
  #cut = -1;

  add(piece: TranscriptPiece): void {
    if (!piece.delta) return;
    this.#pieces.push(piece);
  }

  /** The end time of the newest piece heard, or -1. */
  get latestEnd(): number {
    return this.#pieces.length ? this.#pieces[this.#pieces.length - 1].end_ms : -1;
  }

  /** What was said after the last hand-over and up to `offsetMs`, and marks it handed over. */
  takeUntil(offsetMs: number): string {
    const taken = this.#pieces.filter(p => p.end_ms > this.#cut && p.start_ms <= offsetMs + SLACK_MS);
    if (!taken.length) return '';
    this.#cut = Math.max(this.#cut, ...taken.map(p => p.end_ms));
    return joinPieces(taken);
  }
}

/**
 * Whether what the person just said asks to stop the work: a short sentence with "stop", "cancel", "never mind" and
 * the like. GPT-Live answers "Okay, stopping." to it by itself without handing it over (checked live 2026-12-02), so
 * the panel stops the work itself when it hears this. A longer sentence ("stop the ads for Northgate and ...") is a
 * request, not this, and goes to the main agent.
 */
export function isStopRequest(text: string): boolean {
  const words = text.toLowerCase().match(/[a-z']+/g) ?? [];
  if (!words.length || words.length > 8) return false;
  const said = words.join(' ');
  return /\b(stop|cancel|abort|halt)\b|\bnever ?mind\b|\bforget (it|that)\b|\bhold on\b|\bthat's enough\b/.test(said);
}

/**
 * GPT-Live takes at most 500 tokens in one piece of text it is given to say (more is refused with "Context append text
 * must not exceed 500 tokens", checked live 2026-12-02). Spoken answers are short anyway: the answer goes as far as
 * this many characters, cut at the end of a sentence, and says where the rest is.
 */
export const SPOKEN_LIMIT = 1_400;

/** The main agent's answer as it is given to the voice to say: links out, and short enough to be taken. */
export function spokenAnswer(answer: string, limit = SPOKEN_LIMIT): string {
  const plain = answer
    .replace(/\[([^\]]+)\]\((?:https?:\/\/|mailto:)[^)]+\)/g, '$1')
    .replace(/<?(?:https?:\/\/|www\.)[^\s>)\]]+>?/g, '(link in the side panel)')
    .replace(/[*_`#>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (plain.length <= limit) return plain;
  const head = plain.slice(0, limit);
  const end = Math.max(head.lastIndexOf('. '), head.lastIndexOf('? '), head.lastIndexOf('! '));
  const cut = end > limit / 3 ? head.slice(0, end + 1) : `${head.slice(0, head.lastIndexOf(' '))}…`;
  return `${cut} The rest is in the side panel.`;
}

/** One line of the call so far, or a note for the voice, given to GPT-Live when a call starts. */
export interface LiveInputItem {
  role: 'user' | 'assistant' | 'developer';
  text: string;
}

/**
 * GPT-Live takes up to 128 lines and 8,192 tokens at the start; Command Center refuses more than 24,000 characters in
 * all, so the call so far gets at most this many, and less when a meeting's brief comes with it.
 */
export const START_CHARS = 20_000;

/**
 * The call so far as lines to start a new call with (a call that starts over for a meeting brief), newest kept when
 * there is too much. Notes about the work are left out: they are the panel's, not what was said.
 */
export function startingLines(
  lines: Array<{ who: string; text: string }>,
  max = 100,
  budget = START_CHARS,
): LiveInputItem[] {
  const items: LiveInputItem[] = [];
  let chars = 0;
  for (const line of [...lines].reverse()) {
    if (line.who !== 'you' && line.who !== 'ai') continue;
    const text = line.text.trim().slice(0, 2_000);
    if (!text) continue;
    if (items.length >= max || chars + text.length > budget) break;
    chars += text.length;
    items.push({ role: line.who === 'you' ? 'user' : 'assistant', text });
  }
  return items.reverse();
}
