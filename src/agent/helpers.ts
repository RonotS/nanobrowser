// Helpers (Aaron 2026-12-03): the main agent hands a separate job to a helper, an agent of its own that works in a
// background tab while the main agent stays free for the person. Each helper is a conversation of its own, linked to
// the main one (Conversation.helperOf); when it ends, its result shows in the main chat and, on a voice call, is said.
// This file holds the main agent's four helper tools, the rules it gets for them, a helper's own rules, and the text
// those tools answer with. The run manager runs them.
import type { RunStatus } from '@src/store/types';
import type { AgentTool } from './tools';

export const START_HELPER = 'start_helper';
export const CHECK_HELPERS = 'check_helpers';
export const TELL_HELPER = 'tell_helper';
export const STOP_HELPER = 'stop_helper';
export const HELPER_TOOLS = new Set([START_HELPER, CHECK_HELPERS, TELL_HELPER, STOP_HELPER]);

/** Helpers one main conversation may have working at once. */
export const MAX_RUNNING_HELPERS = 3;
const TITLE_MAX = 60;
const TASK_MAX = 4_000;
const MESSAGE_MAX = 2_000;

/** The main agent's helper tools. A helper gets none of them: helpers do not start helpers. */
export function helperAgentTools(): AgentTool[] {
  return [
    {
      name: START_HELPER,
      source: 'agent',
      group: 'working',
      description: `Start a helper: an agent of its own that does one separate job in a background tab while you stay free for the user. It starts at once and works on its own; its result comes back to you, and to the user, when it ends. At most ${MAX_RUNNING_HELPERS} work at once.`,
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'A few words naming the job, e.g. "March spend for Riverside"' },
          task: {
            type: 'string',
            description:
              'The whole job, on its own: the helper sees nothing of this chat. Real names, ids, dates, what to change and what counts as finished.',
          },
        },
        required: ['title', 'task'],
        additionalProperties: false,
      },
    },
    {
      name: CHECK_HELPERS,
      source: 'agent',
      group: 'working',
      description:
        "What this chat's helpers are doing: each one's id, job, state, latest step, and its result when it has ended.",
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
    {
      name: TELL_HELPER,
      source: 'agent',
      group: 'working',
      description:
        'Pass something on to a helper: a change to its job, more detail, or the answer to a question it asked. A helper that has ended starts again with it.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'The helper id, from start_helper or check_helpers' },
          message: { type: 'string' },
        },
        required: ['id', 'message'],
        additionalProperties: false,
      },
    },
    {
      name: STOP_HELPER,
      source: 'agent',
      group: 'working',
      description: 'Stop a helper that is working.',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string', description: 'The helper id' } },
        required: ['id'],
        additionalProperties: false,
      },
    },
  ];
}

/** The main agent's rules for helpers, beside its Command Center section. */
export const HELPERS_PROMPT = `## Helpers

start_helper hands a job to a helper: an agent of its own that works in a background tab while you stay free for the user. Its result reaches you and the user when it ends.

- Start one for a job separate from what you are doing: a new job that comes in while you work, or several jobs asked for at once (one helper each; do none of them yourself). On a voice call, also any job that needs pages: say in one short sentence that a helper is on it, and finish your turn.
- A question you answer yourself, reading as much as you would without helpers.
- "How's that going?" you answer with check_helpers. A change to a helper's job goes to it with tell_helper, and "stop that" with stop_helper. A follow-up to, or a change of, your own work you do yourself.
- Write the task so it stands on its own: the helper sees nothing of this chat. Give the real names and ids you found, dates, and what counts as finished.
- A helper's result comes to you as a [Nanobrowser note]. The user sees it too: mention it only when it changes what you are doing.`;

/** A helper's own rules: who gave it the job, and how to finish. */
export const HELPER_RUN_PROMPT = `## You are a helper

The first message of this chat is a job the main agent wrote for the user while it talks with them; later messages there may pass on more from them. The user is not watching this chat.

- Do the job on your own, start to finish. Ask the user with ask_user only when you cannot go on without them.
- Finish with done. Begin the summary with the result in one or two short plain sentences: it is passed on to the user, and may be read aloud.`;

/**
 * The message that starts a helper's chat: its job, as the main agent wrote it. A message (not a note), so the job is
 * the chat's request everywhere a request counts, compaction included; the chat is kept out of Command Center's
 * history for that reason (src/extension/temporary.ts).
 */
export function helperTaskMessage(title: string, task: string): string {
  return `Job from the main chat ("${title}"):\n\n${task}`;
}

/** What the main agent passed on to a helper, as a message in the helper's chat. */
export function helperFollowUp(message: string): string {
  return `From the main chat: ${message}`;
}

export type StartHelperArgs = { title: string; task: string };

export function checkStartHelper(input: unknown): { ok: true; args: StartHelperArgs } | { ok: false; reason: string } {
  const args = (input ?? {}) as Record<string, unknown>;
  const task = typeof args.task === 'string' ? args.task.trim() : '';
  const title = typeof args.title === 'string' ? oneLine(args.title) : '';
  if (!task) return { ok: false, reason: 'task is empty: say the whole job.' };
  if (task.length > TASK_MAX) return { ok: false, reason: `task is longer than ${TASK_MAX} characters.` };
  return { ok: true, args: { task, title: cut(title || oneLine(task), TITLE_MAX) } };
}

export function checkTellHelper(
  input: unknown,
): { ok: true; id: string; message: string } | { ok: false; reason: string } {
  const args = (input ?? {}) as Record<string, unknown>;
  const id = typeof args.id === 'string' ? args.id.trim() : '';
  const message = typeof args.message === 'string' ? args.message.trim() : '';
  if (!id) return { ok: false, reason: 'id is missing.' };
  if (!message) return { ok: false, reason: 'message is empty.' };
  if (message.length > MESSAGE_MAX) return { ok: false, reason: `message is longer than ${MESSAGE_MAX} characters.` };
  return { ok: true, id, message };
}

const CHAT_PREFIX = 'Helper: ';

/** A helper chat's title in Recent tasks. */
export function helperChatTitle(title: string): string {
  return `${CHAT_PREFIX}${title}`;
}

/** The job's name, from a helper chat's title. */
export function jobTitle(chatTitle: string): string {
  return chatTitle.startsWith(CHAT_PREFIX) ? chatTitle.slice(CHAT_PREFIX.length) : chatTitle;
}

/** What a helper waits on, from the card it opened. */
export function waitingText(kind: string, data: Record<string, unknown>): string {
  const message = typeof data.message === 'string' ? oneLine(data.message) : '';
  if (kind === 'ask-input' && message) return message;
  if (kind === 'ask-takeover' && message) return `a step in its tab: ${message}`;
  if (kind === 'paused') return 'the user, who is using its page: it goes on when they press Continue in its chat';
  if (kind === 'save-file') return 'an OK to save a file, in its chat';
  if (kind === 'write-card' || kind === 'cc-action' || kind === 'confirm' || kind === 'handover') {
    return 'an OK in its chat';
  }
  return message || 'the user, in its chat';
}

/** A helper as the main agent's tools and the panel see it. */
export interface HelperView {
  id: string;
  title: string;
  status: RunStatus;
  /** The question or approval it waits on. */
  waitingOn?: string;
  /** Its latest step, as the tool row reads ("click", "cc_read"). */
  lastStep?: string;
  /** Its latest answer: the result once it has ended. */
  lastReply?: string;
  startedAt: string;
}

const STATE: Record<RunStatus, string> = {
  idle: 'not started',
  running: 'working',
  awaiting_user: 'waiting for the user',
  interrupted: 'cut off (the browser restarted)',
  done: 'finished',
  failed: 'failed',
  stopped: 'stopped',
  capped: 'stopped at the step limit',
};

export function helperState(status: RunStatus): string {
  return STATE[status];
}

/** check_helpers' answer. */
export function helpersReport(helpers: HelperView[]): string {
  if (!helpers.length) return 'check_helpers · this chat has no helpers.';
  const lines = [`check_helpers · ${helpers.length} helper${helpers.length === 1 ? '' : 's'}:`];
  for (const h of helpers) {
    lines.push('', `- ${h.id} · "${h.title}" · ${helperState(h.status)}`);
    if (h.waitingOn) lines.push(`  waiting on: ${cut(oneLine(h.waitingOn), 300)}`);
    if (h.status === 'running' && h.lastStep) lines.push(`  latest step: ${h.lastStep}`);
    if (h.lastReply) lines.push(`  ${h.status === 'running' ? 'latest words' : 'result'}: ${cut(h.lastReply, 1_500)}`);
  }
  return lines.join('\n');
}

/** The note the main agent gets when a helper ends, or stops to wait for the user. */
export function helperEndNote(h: { id: string; title: string; status: RunStatus; text: string }): string {
  const result = h.text.trim() ? `\n\n${cut(h.text.trim(), 3_000)}` : ' It gave no answer.';
  return `helper ${h.id} ("${h.title}") ${helperState(h.status)}.${result}`;
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function cut(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
