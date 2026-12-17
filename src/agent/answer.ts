// An answer as the user sees it while the model writes it, and what becomes of it when the reply that carries it is cut
// off: by the output limit, or by the connection (Command Center restarting for a deploy, Railway's 15 minutes). What
// was written is kept and the next reply goes on from there, in the same place on the screen. Before (Dec 16 2026), a
// cut answer was thrown away and written again from its first word, and a reply cut while it was still thinking ended
// the run with nothing.
//
// A long job also goes out in parts (`answer_part`): each piece is a reply of its own, with the whole limit to itself,
// and the user reads it while the next one is written.
import { partialStringField } from '@src/llm';
import type { ToolCallRequest, TurnResult, WrittenCall } from '@src/llm';
import { newId } from '@src/store/conversations';
import type { AgentEvent, DisplayEntry } from '@src/ui/protocol';
import { joinCut } from '@src/ui/join-cut';
import { CC_ACTION, CC_READ } from './command-center';

export const ANSWER_PART = 'answer_part';

/** The tools whose text is for the user, with the argument that holds it: shown while the model writes it. */
export const SHOWN_TOOLS: Readonly<Record<string, string>> = { done: 'summary', [ANSWER_PART]: 'text' };

/**
 * From how many characters on a call counts as something being written (a page, a document, a file), which the user is
 * told: it shows only once it is finished, up to a minute later. Shorter ones are over before they could be read.
 */
const LONG_CALL = 300;

/** How many times one answer is gone on with after a cut, and how many times a reply of only thinking is asked again. */
export const MAX_CONTINUES = 3;
export const MAX_RETHINKS = 2;

type Outcome = 'success' | 'partial' | 'failed';
type AssistantDisplay = Extract<DisplayEntry, { kind: 'assistant' }>;

/** An answer that was cut off, for the next reply to go on with. */
export interface OpenAnswer {
  /** What it was written in: the reply's plain text, or one of the tools. */
  in: 'text' | 'done' | typeof ANSWER_PART;
  /** The entry it is shown in, as the panel has it. */
  display: AssistantDisplay;
  /** For `done`: the outcome it had given. */
  outcome?: Outcome;
}

/**
 * The part of a cut text that is whole: up to its last finished line or sentence, so what comes next starts cleanly and
 * the two read as one. With neither near its end, up to the last word; a text without spaces stays as it is.
 */
export function keepWhole(text: string): string {
  let at = text.lastIndexOf('\n') + 1;
  for (const m of text.matchAll(/[.!?:;][)\]"'”’*_]*\s+|[。！？；]/g)) {
    // The number of a list's line ("2. ") ends no sentence.
    const line = text.slice(text.lastIndexOf('\n', m.index) + 1, m.index);
    if (!/^[\s>*-]*\w{1,3}$/.test(line)) at = Math.max(at, m.index + m[0].length);
  }
  if (at > 0 && text.length - at <= 1_000) return text.slice(0, at);
  const word = text.lastIndexOf(' ') + 1;
  return word > 0 ? text.slice(0, word) : text;
}

const CUT_BY = {
  length: 'it reached the limit of one reply',
  interrupted: 'the connection dropped',
} as const;

/**
 * What the model is told to go on from a cut answer. `kept` is what the user has of it: its end is quoted, since the
 * last unfinished line or sentence was left out.
 */
export function resumeNote(where: OpenAnswer['in'], finish: 'length' | 'interrupted', kept: string): string {
  const why = CUT_BY[finish];
  const end = JSON.stringify(kept.trimEnd().slice(-160));
  const rest =
    'only what comes next, starting exactly there. Do not apologise, sum up or repeat anything; inside a list, a table or a code block, carry on inside it.';
  if (where === 'text')
    return `your reply was cut off: ${why}. The user has it up to ${end}. Go on from there: write ${rest}`;
  const call = where === 'done' ? 'done again, with the same outcome and a summary that holds' : `${where} again with`;
  return `not finished: your reply was cut off (${why}). The user has what you wrote here up to ${end}. Call ${call} ${rest}`;
}

/** After a reply cut off between two steps: nothing of what it had begun next ran. */
export const GO_ON_NOTE =
  'the connection dropped after what you wrote above; nothing you began after it was run. Go on with the next step.';

/** After a reply that used everything on thinking. */
export const RETHINK_NOTE =
  'your last reply was cut off while you were still thinking, and nothing of it reached the user. Think less this time: take the next step now, or write the first piece of the answer. Give a long answer in parts, and think about one part at a time.';

/** After a cut `done` the model did not go on with: what it had written is off the screen. */
export const NOT_KEPT_NOTE =
  'the start of the answer you had written before it was cut off is no longer shown, since you went on with other work. When you finish, give the whole answer.';

/** The notice under an answer that was cut off more often than it is gone on with. */
export const ANSWER_UNFINISHED =
  'This answer is not complete: it was cut off too many times. Write "continue" to get the rest.';

/** One shown text in a reply: done's summary, or the reply's parts together. */
interface Bubble {
  id: string;
  tool: string;
  /** It goes on with the open answer. */
  joins: boolean;
  calls: Array<{ toolCallId: string; text: string; json: string }>;
}

/** What is kept of a cut reply: the open answer's text, and the call it was in with the arguments it is stored with. */
export interface Kept {
  in: OpenAnswer['in'];
  text: string;
  call?: ToolCallRequest;
  outcome?: Outcome;
}

/** One reply as the user sees it being written. */
export class ReplyView {
  readonly id = newId();
  #text = '';
  #bubbles: Bubble[] = [];
  #writing: string | null = null;
  readonly #began = Date.now();

  constructor(
    private readonly emit: (event: AgentEvent) => void,
    private readonly open: OpenAnswer | null,
    private readonly startedAt?: string,
  ) {
    // The rest of an open answer streams into its own entry, so there is nothing new to start.
    if (!open) emit({ type: 'message_start', id: this.id });
  }

  /**
   * Whether the reply went on with the open answer: in the tool that was in, or in plain text. After a cut `done`, text
   * beside other calls is the model going back to work, not the rest of the answer.
   */
  goesOn(reply: Pick<TurnResult, 'toolCalls'>): boolean {
    if (!this.open) return false;
    if (this.#bubbles.some(b => b.joins)) return true;
    // A provider that sends a call whole has shown nothing of it on the way.
    if (reply.toolCalls.some(c => !c.invalid && c.toolName === this.open?.in)) return true;
    if (!this.#text.trim() || this.open.in === ANSWER_PART) return false;
    return this.open.in === 'text' || !reply.toolCalls.length;
  }

  /** The id done's summary is shown under, for the answer to keep; '' when none was. */
  get summaryId(): string {
    return this.#bubbles.find(b => b.tool === 'done')?.id ?? '';
  }

  onText(delta: string): void {
    this.#text += delta;
    // Text after the answer began is written with the reply when its stream ends.
    if (this.#bubbles.length) return;
    const { open } = this;
    if (open?.in === 'text')
      this.emit({ type: 'message_update', id: open.display.id, text: joinCut(open.display.text, this.#text) });
    // After a cut call, text may only lead up to the next one: it is shown once the reply has ended without one.
    else if (!open) this.emit({ type: 'message_update', id: this.id, text: this.#text });
  }

  onCall(input: { toolCallId: string; toolName: string; json: string }): void {
    const { toolCallId, toolName, json } = input;
    const next = partialStringField(json, SHOWN_TOOLS[toolName]);
    if (!next) return;
    let bubble = this.#bubbles.find(b => b.tool === toolName);
    // One answer to a reply: a second `done` in it is skipped by the loop.
    if (bubble && toolName === 'done' && bubble.calls[0].toolCallId !== toolCallId) return;
    if (!bubble) bubble = this.#begin(toolName);
    let call = bubble.calls.find(c => c.toolCallId === toolCallId);
    if (!call) bubble.calls.push((call = { toolCallId, text: '', json }));
    call.json = json;
    if (call.text === next) return;
    call.text = next;
    this.emit({
      type: 'message_update',
      id: bubble.id,
      text: this.#shown(bubble),
      ...(toolName === 'done' ? { answer: true as const } : {}),
    });
  }

  /** A long call is being written: the panel says so, by the tool's name (Command Center's own, for one of its). */
  onWriting({ toolName, head, chars }: WrittenCall): void {
    if (chars < LONG_CALL || toolName in SHOWN_TOOLS) return;
    const inner = toolName === CC_ACTION || toolName === CC_READ ? /^\s*\{\s*"tool"\s*:\s*"(\w+)"/.exec(head) : null;
    const tool = inner?.[1] ?? toolName;
    if (tool === this.#writing) return;
    this.#writing = tool;
    this.emit({ type: 'writing', tool });
  }

  #begin(tool: string): Bubble {
    const joins = this.open?.in === tool && !this.#bubbles.length;
    // Parts are shown in the reply's own entry, after what the model wrote before them. The answer gets an entry of
    // its own, and what was shown before it keeps its place above it.
    const own = tool === ANSWER_PART && !joins;
    const before = this.#bubbles.at(-1);
    const bubble: Bubble = {
      id: joins ? this.open!.display.id : own ? this.id : newId(),
      tool,
      joins,
      calls: [],
    };
    if (!own) {
      if (before) this.#settle(before.id, this.#shown(before));
      else if (this.#text && this.open?.in === 'text')
        this.#settle(this.open.display.id, joinCut(this.open.display.text, this.#text));
      else if (this.#text && !this.open) this.#settle(this.id, this.#text);
      if (!joins) this.emit({ type: 'message_start', id: bubble.id, answer: true });
    }
    this.#bubbles.push(bubble);
    return bubble;
  }

  #shown(bubble: Bubble): string {
    const written = bubble.calls.map(c => c.text).join('\n\n');
    if (bubble.joins) return joinCut(this.open!.display.text, written);
    return bubble.id === this.id && this.#text.trim() ? `${this.#text}\n\n${written}` : written;
  }

  #settle(id: string, text: string): void {
    this.emit({
      type: 'message_end',
      entry: {
        kind: 'assistant',
        id,
        text,
        at: new Date().toISOString(),
        durationMs: Date.now() - this.#began,
        ...(this.startedAt ? { runStartedAt: this.startedAt } : {}),
        tools: [],
      },
    });
  }

  /** The reply is asked again from the start: what was shown of it goes, and an open answer is as it was. */
  restart(): void {
    const { open } = this;
    const ids = new Set([this.id, ...this.#bubbles.map(b => b.id)]);
    for (const id of ids) {
      if (id === open?.display.id) continue;
      if (id === this.id && open && !this.#text) continue;
      const answer = this.#bubbles.some(b => b.id === id && b.tool === 'done');
      this.emit({ type: 'message_update', id, text: '', ...(answer ? { answer: true as const } : {}) });
    }
    if (open) this.emit({ type: 'message_update', id: open.display.id, text: open.display.text });
    if (this.#writing) this.emit({ type: 'writing', tool: null });
    this.#writing = null;
    this.#text = '';
    this.#bubbles = [];
  }

  /** Whether a cut reply is worth going on from: the user has read something of it. */
  canContinue(): boolean {
    if (this.#text.trim() && keepWhole(this.#text).trim()) return true;
    return this.#bubbles.some(b => b.calls.some(c => keepWhole(c.text).trim()));
  }

  /**
   * What is kept of a reply that was cut off inside its answer; null when it was cut elsewhere: while thinking, between
   * two steps, in another call's arguments, or with other calls beside the answer, which then all have to be made again.
   */
  keep(reply: TurnResult): Kept | null {
    const whole = new Set(reply.toolCalls.filter(c => !c.invalid).map(c => c.toolCallId));
    if (reply.toolCalls.some(c => !c.invalid && c.toolName !== ANSWER_PART)) return null;
    const bubble = this.#bubbles.at(-1);
    const call = bubble?.calls.at(-1);
    if (bubble && call && !whole.has(call.toolCallId)) {
      const text = keepWhole(call.text);
      if (!text.trim()) return null;
      const said = partialStringField(call.json, 'outcome');
      const outcome = (['success', 'partial', 'failed'] as const).find(o => o === said);
      const input = bubble.tool === 'done' ? { ...(outcome ? { outcome } : {}), summary: text } : { text };
      return {
        in: bubble.tool as OpenAnswer['in'],
        text,
        call: { toolCallId: call.toolCallId, toolName: bubble.tool, input },
        ...(outcome ? { outcome } : {}),
      };
    }
    if (reply.toolCalls.length || reply.lastIn !== 'text') return null;
    const text = keepWhole(reply.text);
    return text.trim() ? { in: 'text', text } : null;
  }
}
