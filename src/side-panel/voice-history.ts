// A voice call, saved to Command Center like a chat (Aaron 2026-11-25: "save the voice conversation too"). Before
// this, only the browser tasks a call started were saved; what was said lived on screen and was gone with the panel.
// Each call is its own conversation in Command Center (Assistant → Bash AI chats), titled from its first words: the
// person's lines as their messages, Bash AI's spoken answers as its answers, and a note for each browser task.
import type { ChatForCommandCenter } from '@src/store/command-center';

export interface VoiceRecordLine {
  /** you: the person · ai: Bash AI's spoken answer · task: a note about a browser task */
  who: 'you' | 'ai' | 'task';
  text: string;
  at: string;
  /** The provider's id for the person's words (VoiceLine.id): a newer copy of the same words replaces the line. */
  id?: string;
}

export interface VoiceRecord {
  id: string;
  startedAt: string;
  /** The voice model's name, as the history shows it beside an answer. */
  model: string;
  lines: VoiceRecordLine[];
}

/**
 * Adds a line, or puts it in the place of an earlier copy of the same words: the same id from the provider, or, when
 * the provider gives no ids, the person's last line that this one only carries further (Grok repeats a sentence as it
 * grows). A replaced line keeps when it was first heard. Used for the saved call and the lines on screen.
 */
export function withLine<T extends { who: string; text: string; id?: string; at?: string }>(lines: T[], line: T): T[] {
  const same = line.id
    ? lines.findIndex(l => l.who === line.who && l.id === line.id)
    : (() => {
        const last = lines.length - 1;
        const prev = lines[last];
        const grows = prev && !prev.id && prev.who === 'you' && line.who === 'you' && line.text.startsWith(prev.text);
        return grows ? last : -1;
      })();
  if (same < 0) return [...lines, line];
  const next = [...lines];
  next[same] = { ...line, ...(lines[same].at ? { at: lines[same].at } : {}) };
  return next;
}

/** How much of a call goes along with a request passed to the main agent. */
const CALL_SO_FAR_LINES = 12;
const CALL_SO_FAR_CHARS = 4_000;

/**
 * The call so far, for the main agent: the last things the person and Bash AI's voice said, oldest first, without the
 * notes about tasks. These are speech-to-text, so the main agent reads them as data beside the request passed on: they
 * carry what "it", "that client" and "the same for last month" refer to.
 */
export function callSoFar(lines: Array<Pick<VoiceRecordLine, 'who' | 'text'>>): string {
  const said = lines
    .filter(l => l.who !== 'task' && l.text.trim())
    .slice(-CALL_SO_FAR_LINES)
    .map(l => `${l.who === 'you' ? 'User' : 'Bash AI (voice)'}: ${l.text.replace(/\s+/g, ' ').trim()}`);
  while (said.length > 1 && said.join('\n').length > CALL_SO_FAR_CHARS) said.shift();
  return said.join('\n').slice(-CALL_SO_FAR_CHARS) || '(nothing was written down yet)';
}

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** The call as a chat for Command Center: `ended` false while it goes on. */
export function voiceChat(record: VoiceRecord, ended: boolean): ChatForCommandCenter {
  const first = record.lines.find(l => l.who === 'you')?.text.trim();
  return {
    externalId: `voice-${record.id}`,
    title: first ? `Voice call: ${cut(first.replace(/\s+/g, ' '), 80)}` : 'Voice call',
    status: ended ? 'done' : 'running',
    startedAt: record.startedAt,
    lastMessageAt: record.lines.at(-1)?.at ?? record.startedAt,
    transcript: record.lines.map(line =>
      line.who === 'you'
        ? { kind: 'user', text: line.text, at: line.at }
        : line.who === 'ai'
          ? { kind: 'assistant', text: line.text, at: line.at, model: record.model }
          : { kind: 'notice', text: line.text, at: line.at, tone: 'info' },
    ),
  };
}
