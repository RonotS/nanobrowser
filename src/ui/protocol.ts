// The panel protocol: one chrome.runtime Port per panel document, commands from the panel and events from the worker.
// The panel never reads the stores itself; it draws what the worker sends.
import type { ReasoningEffort } from '@src/llm/catalogue';
import type { InstantCommand, InstantOutcome } from '@src/store/instant-command';
import type {
  Conversation,
  ConversationTopic,
  LivePair,
  ModelRef,
  PermissionMode,
  QueuedMessage,
  RunStatus,
  Usage,
} from '@src/store/types';

export const PANEL_PORT_NAME = 'nb-panel';

export interface AttachmentRef {
  id: string;
  name: string;
  mimeType: string;
  size: number;
}

/** Context chips sent with a message: shared tabs and a quoted selection. */
export type ContextRef =
  { kind: 'tab'; tabId: number } | { kind: 'selection'; text: string; url: string; title: string };

export type PanelCommand =
  /** The panel of `tabId` shows the conversation the tab belongs to, or an empty one. */
  | { type: 'subscribe'; tabId: number; conversationId?: string | null; sinceSeq?: number }
  | {
      type: 'send';
      tabId: number;
      conversationId: string | null;
      text: string;
      attachments: AttachmentRef[];
      context: ContextRef[];
      mode: PermissionMode;
      /** The conversation's model and effort: the worker writes them as its live pair. */
      model: ModelRef | null;
      reasoning: ReasoningEffort;
      /** A shortcut's start page: opened in the tab before the run starts. */
      startUrl?: string;
      /** The message is a saved shortcut's, for the usage counts. */
      shortcut?: true;
      /** The first message of a temporary chat: the conversation it starts is never saved (Conversation.temporary). */
      temporary?: true;
      /**
       * The first message of a chat the panel opens for one thing (a video's revision chat, Conversation.topic). With no
       * conversationId, the chat already opened for the same topic is taken up instead of a new one.
       */
      topic?: ConversationTopic;
    }
  | {
      type: 'queue';
      conversationId: string;
      id: string;
      text: string;
      attachments: AttachmentRef[];
      context: ContextRef[];
    }
  | { type: 'unqueue'; conversationId: string; id: string }
  | { type: 'new-chat'; tabId: number }
  | { type: 'compact'; conversationId: string }
  | { type: 'stop' | 'resume' | 'continue'; conversationId: string }
  | { type: 'answer'; promptId: string; answer: unknown }
  | { type: 'edit' | 'restart'; conversationId: string; entryId: string; text?: string }
  | { type: 'retry'; conversationId: string }
  | { type: 'set-mode'; conversationId: string; mode: PermissionMode }
  /** Writes the conversation's live pair, and the settings: the latest choice is the default. */
  | { type: 'set-model'; conversationId: string; model: ModelRef; reasoning: ReasoningEffort }
  | { type: 'history'; query?: string }
  /**
   * Recent tasks shows a conversation in this tab's panel without binding the tab to it. The tab moves to it only when
   * the user takes it up: sends, edits, restarts, retries, continues or resumes.
   */
  | { type: 'open'; conversationId: string; tabId: number }
  | { type: 'rename'; conversationId: string; title: string }
  | { type: 'delete'; conversationId: string; closeAgentTabs?: boolean }
  /** Export as Markdown: answered with an `export` event to this panel. */
  | { type: 'export'; conversationId: string }
  | { type: 'share-tab' | 'unshare-tab'; conversationId: string; tabId: number }
  /** "Screenshot of this tab": taken through the layer, answered with an `attached` event. */
  | { type: 'screenshot-tab'; tabId: number; conversationId: string | null }
  /** "Scroll down", "go back": done at once in the tab the person looks at, answered with an `instant` event. */
  | { type: 'instant'; id: string; tabId: number; command: InstantCommand }
  /** Voice input was used, for the usage counts. */
  | { type: 'voice-used' };

/** A tool row of the activity block. */
export interface ToolRow {
  toolCallId: string;
  tool: string;
  args: unknown;
  status: 'running' | 'done' | 'failed' | 'skipped' | 'waiting';
  /** The layer's structured result, or an agent tool's. */
  result?: unknown;
  /** The text the model saw. */
  text?: string;
  /** How a write was allowed. */
  allowedBy?: 'user' | 'site-rule' | 'auto';
  /** A screenshot's thumbnail, as a data URL. */
  thumbnail?: string;
}

/**
 * The rows of a run's activity block: the outline the loop sent with the user's message comes first, as the page the
 * agent read, and a `done` or a part of the answer that went through is left out, since the answer below it says as
 * much.
 */
export function runRows(tools: ToolRow[], opened?: { messageId: string }): ToolRow[] {
  const shownBelow = (r: ToolRow) => r.tool === 'done' || r.tool === 'answer_part';
  const rows = tools.filter(r => !shownBelow(r) || r.status === 'failed' || r.status === 'skipped');
  if (!opened) return rows;
  const read: ToolRow = {
    toolCallId: `opened:${opened.messageId}`,
    tool: 'opened',
    args: undefined,
    status: 'done',
  };
  return [read, ...rows];
}

/** What the panel draws for one entry. */
export type DisplayEntry =
  | {
      kind: 'user';
      id: string;
      text: string;
      attachments?: AttachmentRef[];
      /** Selections sent with the message. */
      quotes?: Array<{ text: string; url: string; title: string }>;
      /** The page outline the loop sent with the message when the run began. */
      opened?: true;
      at: string;
    }
  | {
      kind: 'assistant';
      id: string;
      text: string;
      at: string;
      model?: ModelRef;
      usage?: Usage;
      durationMs?: number;
      /** When the run that wrote the reply began. */
      runStartedAt?: string;
      stopReason?: string;
      tools: ToolRow[];
    }
  | { kind: 'notice'; id: string; text: string; tone: 'info' | 'warn' | 'error'; at: string }
  /** A file the agent saved, with Open and Show in folder. */
  | { kind: 'download'; id: string; name: string; downloadId: number; bytes: number; at: string }
  /** An image or video the agent generated, kept with the conversation as an attached file; with a preview and Save. */
  | {
      kind: 'media';
      id: string;
      attachmentId: string;
      name: string;
      mimeType: string;
      bytes: number;
      /** The model that made it, as Command Center names it. */
      model: string;
      prompt: string;
      at: string;
    }
  /**
   * A Command Center page's How To video (Command Center's how_to_video), shown in the chat to play there. `play` and
   * `poster` are Command Center's signed links, good for five to six hours; a card opened later asks for new ones.
   */
  | {
      kind: 'how-to';
      id: string;
      videoId: string;
      title: string;
      length: string;
      /** The video's shape, as CSS aspect-ratio ("16 / 9"). */
      aspect: string;
      page: { name: string; url: string };
      play: string | null;
      poster: string | null;
      at: string;
    }
  /**
   * A helper ended, or stopped to wait for the user (src/agent/helpers.ts): its job, how it ended, and its answer, in
   * the main chat. Open shows the helper's own chat.
   */
  | {
      kind: 'helper';
      id: string;
      helperId: string;
      title: string;
      status: RunStatus;
      text: string;
      /** The helper's tab when it ended, which Open brings forward. */
      tabId?: number;
      at: string;
    };

/** A helper of the conversation in view that has not ended, for the strip above the composer. */
export interface HelperItem {
  id: string;
  title: string;
  status: RunStatus;
  tabId?: number;
}

export interface OpenPrompt {
  id: string;
  kind:
    | 'write-card'
    | 'handover'
    | 'ask-takeover'
    | 'ask-input'
    | 'save-file'
    | 'confirm'
    | 'cc-action'
    | 'automation'
    | 'paused';
  conversationId: string;
  tabId?: number;
  /** Everything the card shows; fixed titles and lines are the panel's own strings. */
  data: Record<string, unknown>;
  openedAt: string;
}

export interface ConversationSummary {
  id: string;
  title: string;
  updatedAt: string;
  status: RunStatus;
  /** Tabs the agent opened, which ending the conversation may close. */
  agentTabs: number;
  /**
   * The conversation's tabs in this browser session, the one it started in first. Empty for a past conversation; one
   * that has tabs is opened in its own tab rather than shown in a second panel.
   */
  tabs: number[];
}

export interface ScopeTab {
  tabId: number;
  title: string;
  url: string;
  favIconUrl?: string;
  /** The agent opened it, or the user shared it. */
  origin: 'agent' | 'user' | 'start';
}

export type AgentEvent =
  | { type: 'agent_start'; runId: string }
  | { type: 'agent_end'; runId: string }
  | { type: 'turn_start'; turn: number }
  | { type: 'turn_end'; turn: number }
  /** A model reply begins streaming. `answer`: it is the run's answer (done's summary), not a note between steps. */
  | { type: 'message_start'; id: string; answer?: true }
  /** The text so far of the streaming reply (deltas coalesced to about 50 ms). */
  | { type: 'message_update'; id: string; text: string; answer?: true }
  /** An entry was written: the panel adds or replaces it by id. */
  | { type: 'message_end'; entry: DisplayEntry }
  /**
   * The reply is writing a long call, by its tool's name (a page, a file), which shows only once it is finished. It
   * holds until the reply's entry; null when the reply is asked again.
   */
  | { type: 'writing'; tool: string | null }
  | { type: 'tool_execution_start'; messageId: string; row: ToolRow }
  | { type: 'tool_execution_update'; messageId: string; row: ToolRow }
  | { type: 'tool_execution_end'; messageId: string; row: ToolRow }
  /** Compaction ran. */
  | { type: 'compacted'; tokensBefore: number; tokensAfter: number };

/** Whether what a reply was writing (`writing`) is over: its entry came, or the next reply or the run's end did. */
export function endsWriting(event: { type: string; entry?: { kind: string } }): boolean {
  if (event.type === 'message_end') return event.entry?.kind === 'assistant';
  return event.type === 'message_start' || event.type === 'agent_end';
}

export type PanelEventBody =
  | AgentEvent
  /** `startedAt`: when the conversation's latest run began, for the activity block's elapsed time. */
  | { type: 'run_status'; status: RunStatus; reason?: string; startedAt?: string }
  /** The conversation's record changed: title, mode. */
  | { type: 'conversation'; conversation: Conversation }
  /** The conversation's live model and effort changed. */
  | { type: 'live'; pair: LivePair }
  | { type: 'prompt_open'; prompt: OpenPrompt }
  | { type: 'prompt_closed'; id: string; outcome: string }
  | {
      type: 'snapshot';
      conversation: Conversation | null;
      entries: DisplayEntry[];
      status: RunStatus;
      reason?: string;
      /** When the latest run began. */
      startedAt?: string;
      queue: QueuedMessage[];
      prompts: OpenPrompt[];
      /** The reply streaming now, if any. */
      streaming?: { id: string; text: string; answer?: true };
      /** The long call being written now, if any (`writing`). */
      writing?: string;
      /** The live pair from `storage.session`; absent when there is none and the panel makes one. */
      live?: LivePair;
      /** Its helpers that have not ended. */
      helpers?: HelperItem[];
    }
  | { type: 'queue'; items: QueuedMessage[]; returned?: QueuedMessage[] }
  | { type: 'helpers'; items: HelperItem[] }
  | { type: 'usage'; turn: Usage; total: Usage }
  | { type: 'history'; items: ConversationSummary[] }
  | { type: 'tabs'; tabs: ScopeTab[] }
  /** Text the user selected with "Ask Nanobrowser about this": a quote chip in the composer. */
  | { type: 'selection'; text: string; url: string; title: string }
  /** A file the worker made for the composer (a screenshot of the tab), with a thumbnail. */
  | { type: 'attached'; ref: AttachmentRef; preview?: string }
  /** The conversation this panel now shows: its tab's, a new one, or one opened from Recent tasks. */
  | { type: 'bound'; conversationId: string | null }
  | { type: 'export'; conversationId: string; filename: string; markdown: string }
  /** What came of an `instant` command, by its id. */
  | { type: 'instant'; id: string; outcome: InstantOutcome }
  | { type: 'error'; message: string };

export type PanelEvent = PanelEventBody & { seq: number; conversationId: string | null };

/**
 * Settings → Data deletes everything through the worker, which stops running tasks first:
 * `{ type: DATA_REQUEST, op: 'delete-all' }`, answered with `{ ok: true }`.
 */
export const DATA_REQUEST = 'nb.data';
