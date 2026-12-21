// What the panel draws for a branch: the user's messages, the agent's replies with a row per tool call, and notices.
// Notes for the model (app-owned messages) are not shown.
import type { AttachmentRef, DisplayEntry, ToolRow } from '@src/ui/protocol';
import { joinCut } from '@src/ui/join-cut';
import type { Entry, EntryOf, RunStatus } from '@src/store/types';
import { ANSWER_PART, SHOWN_TOOLS } from './answer';

export function userText(entry: EntryOf<'message'>): string {
  return entry.message.parts
    .filter(p => p.type === 'text' && !p.attached)
    .map(p => (p as { text: string }).text)
    .join('\n');
}

/** The files attached to a user message, as the panel shows them. */
export function attachmentRefs(entry: EntryOf<'message'>): AttachmentRef[] {
  return entry.message.parts.flatMap(p =>
    p.type === 'attachment' ? [{ id: p.id, name: p.name, mimeType: p.mimeType, size: p.size }] : [],
  );
}

/** A user message as the panel shows it: the words, the files and selections, and the page read at the run's start. */
export function userDisplay(entry: EntryOf<'message'>): Extract<DisplayEntry, { kind: 'user' }> {
  const attachments = attachmentRefs(entry);
  const quotes = entry.message.parts.flatMap(p =>
    p.type === 'selection' ? [{ text: p.text, url: p.url, title: p.title }] : [],
  );
  // Each run of the message (a Restart, a Retry) attaches its own outline.
  const outline = entry.message.parts.findLast(p => p.type === 'text' && p.attached?.kind === 'outline');
  return {
    kind: 'user',
    id: entry.id,
    text: userText(entry),
    ...(attachments.length ? { attachments } : {}),
    ...(quotes.length ? { quotes } : {}),
    ...(outline ? { opened: true as const } : {}),
    at: entry.at,
  };
}

export type AssistantDisplay = Extract<DisplayEntry, { kind: 'assistant' }>;

/** What the model wrote as plain text in a reply. */
function plainText(entry: EntryOf<'message'>): string {
  return entry.message.parts
    .filter(p => p.type === 'text')
    .map(p => (p as { text: string }).text)
    .join('');
}

/** The calls of a reply whose text the user reads: the parts of an answer, and what was kept of a cut `done`. */
function shownCalls(entry: EntryOf<'message'>): string[] {
  return entry.message.parts.flatMap(p => {
    if (p.type !== 'tool-call' || !(p.toolName === ANSWER_PART || (p.toolName === 'done' && p.cut))) return [];
    const text = (p.input as Record<string, unknown> | null)?.[SHOWN_TOOLS[p.toolName]];
    return typeof text === 'string' && text.trim() ? [text] : [];
  });
}

/** Whether a reply was cut off inside its `done`: what it shows stands only if the next reply goes on with it. */
const isCutDone = (entry: EntryOf<'message'>) =>
  entry.message.parts.some(p => p.type === 'tool-call' && p.toolName === 'done' && p.cut);

/**
 * A cut answer with the reply that goes on with it (`meta.continues`), as one entry: the rest of the text joins on, and
 * the reply's steps are added. After a cut call, what the reply wrote before the call with the rest only led up to it.
 */
export function continueDisplay(into: AssistantDisplay, entry: EntryOf<'message'>): AssistantDisplay {
  const next = assistantDisplay(entry);
  const shown = shownCalls(entry);
  const finishes = entry.message.parts.some(p => p.type === 'tool-call' && p.toolName === 'done');
  const plain = plainText(entry);
  const text =
    entry.meta?.continues?.in === 'text'
      ? [joinCut(into.text, plain), ...shown].join('\n\n')
      : joinCut(into.text, shown.length ? shown.join('\n\n') : finishes ? '' : plain);
  return {
    ...into,
    text,
    at: next.at,
    stopReason: next.stopReason ?? into.stopReason,
    tools: [...into.tools, ...next.tools],
  };
}

export function assistantDisplay(entry: EntryOf<'message'>): AssistantDisplay {
  const text = [plainText(entry), ...shownCalls(entry)].filter(t => t.trim()).join('\n\n');
  const tools: ToolRow[] = entry.message.parts
    .filter(p => p.type === 'tool-call')
    .map(p => {
      const call = p as Extract<typeof p, { type: 'tool-call' }>;
      return { toolCallId: call.toolCallId, tool: call.toolName, args: call.input, status: 'running' };
    });
  return {
    kind: 'assistant',
    id: entry.id,
    text,
    at: entry.at,
    model: entry.meta?.model,
    usage: entry.meta?.usage,
    durationMs: entry.meta?.durationMs,
    runStartedAt: entry.meta?.runStartedAt,
    stopReason: entry.meta?.stopReason,
    tools,
  };
}

/** Builds the display entries of a branch. */
export function toDisplay(branch: Entry[]): DisplayEntry[] {
  const out: DisplayEntry[] = [];
  const rows = new Map<string, ToolRow>();
  // The cut `done` that nothing has gone on with yet.
  let cutDone: string | null = null;
  const place = (id: string | null | undefined) =>
    id ? out.findIndex(d => d.kind === 'assistant' && d.id === id) : -1;
  for (const e of branch) {
    if (e.type === 'message') {
      if (e.appOwned) continue;
      if (e.message.role === 'user') {
        cutDone = null;
        out.push(userDisplay(e));
      } else if (e.message.role === 'assistant') {
        const at = place(e.meta?.continues?.entry);
        const display = at >= 0 ? continueDisplay(out[at] as AssistantDisplay, e) : assistantDisplay(e);
        for (const row of display.tools) rows.set(row.toolCallId, row);
        if (at >= 0) {
          out[at] = display;
          // Its last words are in: the plain text of the end, not another call.
          if (!e.message.parts.some(p => p.type === 'tool-call')) cutDone = null;
          continue;
        }
        // The model went on with other work instead, and gives the whole answer later: the cut one goes.
        const left = place(cutDone);
        if (left >= 0) out[left] = { ...(out[left] as AssistantDisplay), text: '' };
        cutDone = isCutDone(e) ? e.id : null;
        out.push(display);
      } else {
        for (const p of e.message.parts) {
          if (p.type !== 'tool-result') continue;
          const row = rows.get(p.toolCallId);
          if (!row) continue;
          row.text = p.text;
          row.result = e.result;
          const image = e.message.parts.find(x => x.type === 'image');
          if (image?.type === 'image' && image.thumb) row.thumbnail = image.thumb;
          const skipped = p.text.startsWith('skipped:');
          row.status = skipped ? 'skipped' : p.isError ? 'failed' : 'done';
        }
      }
    } else if (e.type === 'ui' && e.kind === 'download') {
      const data = e.data as { name: string; downloadId: number; bytes: number };
      out.push({
        kind: 'download',
        id: e.id,
        name: data.name,
        downloadId: data.downloadId,
        bytes: data.bytes,
        at: e.at,
      });
    } else if (e.type === 'ui' && e.kind === 'media') {
      const data = e.data as {
        attachmentId: string;
        name: string;
        mimeType: string;
        bytes: number;
        model: string;
        prompt: string;
      };
      out.push({ kind: 'media', id: e.id, ...data, at: e.at });
    } else if (e.type === 'ui' && e.kind === 'replaced') {
      // An answer the final one says again (the loop's `#hideRepeated`): its steps stay, its words go.
      const at = place((e.data as { entry?: string }).entry);
      if (at >= 0) out[at] = { ...(out[at] as AssistantDisplay), text: '' };
    } else if (e.type === 'ui' && e.kind === 'how-to') {
      const data = e.data as Omit<Extract<DisplayEntry, { kind: 'how-to' }>, 'kind' | 'id' | 'at'>;
      out.push({ kind: 'how-to', id: e.id, ...data, at: e.at });
    } else if (e.type === 'ui' && e.kind === 'helper') {
      const data = e.data as { helperId: string; title: string; status: RunStatus; text: string; tabId?: number };
      out.push({
        kind: 'helper',
        id: e.id,
        helperId: data.helperId,
        title: data.title,
        status: data.status,
        text: data.text,
        ...(data.tabId !== undefined ? { tabId: data.tabId } : {}),
        at: e.at,
      });
    } else if (e.type === 'ui' && e.kind === 'notice') {
      const data = e.data as { text: string; tone?: 'info' | 'warn' | 'error' };
      out.push({ kind: 'notice', id: e.id, text: data.text, tone: data.tone ?? 'info', at: e.at });
    }
  }
  return out;
}
