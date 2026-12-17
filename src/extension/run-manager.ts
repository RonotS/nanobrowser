// The RunManager: one run per active conversation, the panel commands, run records and statuses. The worker owns the
// run; panels are views that can close and reopen.
import { AgentLoop, REASONING_DROPPED, STOPPED_BY_USER, STOPPED_NOTE } from '@src/agent/loop';
import type { LoopEnd } from '@src/agent/loop';
import type { HostPort } from '@src/agent/ports';
import type { Session, UserStepDetails } from '@src/browser-control';
import { agentSystemPrompt, commandCenterSections } from '@src/agent/prompt';
import { toolsForRun } from '@src/agent/tools';
import type { AgentTool } from '@src/agent/tools';
import {
  argumentHelp,
  asksFirst,
  CC_ACTION,
  CC_READ,
  CHANGE_AUTOMATION,
  commandCenterAgentTools,
  commandCenterPrompt,
  FIND_PAGE,
  firstSentence,
  GO_TO,
  HOW_TO_VIDEO,
  pageOfResult,
  SAVE_AUTOMATION,
  strayAddress,
} from '@src/agent/command-center';
import { runSaveAutomation } from '@src/agent/automations';
import { previewAutomation, saveAutomation } from '@src/store/automations';
import type { ActionChoice } from '@src/store/automations';
import { refreshAutomationBadge } from './automation-badge';
import { howToCards } from '@src/store/how-to';
import {
  allCommandCenterTools,
  callCommandCenterTool,
  commandCenterFetch,
  commandCenterStorage,
  freshBrief,
  freshCommandCenter,
  FRESH_CONNECTION_MS,
  NO_EXTRAS,
  readAdVideoGuide,
  readVideoOptions,
  refreshKnowledge,
  requestAdVideo,
  requestRevision,
  saveChatToCommandCenter,
} from '@src/store/command-center';
import type { CommandCenterConnection, VideoOptions } from '@src/store/command-center';
import {
  AD_VIDEO_GUIDE,
  adVideoAgentTools,
  adVideoPrompt,
  newAdVideoBatch,
  RENDER_AD_VIDEO,
  REVISE_AD_VIDEO,
  runAdVideoGuide,
  runRenderAdVideo,
  runReviseAdVideo,
} from '@src/agent/ad-video';
import type { AdVideoBatch } from '@src/agent/ad-video';
import { historyTranscript } from '@src/agent/history';
import { CLOSED_PANEL_GRACE_MS, inHistory, savedToCommandCenter, temporaryToDrop } from './temporary';
import { commandCenterBaseUrl } from '@src/store/command-center-providers';
import { GENERATE_IMAGE, GENERATE_VIDEO, mediaAgentTools, mediaRequest } from '@src/agent/media';
import { extensionOf, generateImages, generateVideo } from '@src/llm/media';
import type { MediaFile } from '@src/llm/media';
import { toDisplay } from '@src/agent/display';
import {
  CHECK_HELPERS,
  checkStartHelper,
  checkTellHelper,
  HELPER_RUN_PROMPT,
  HELPER_TOOLS,
  helperAgentTools,
  helperEndNote,
  helperFollowUp,
  HELPERS_PROMPT,
  helpersReport,
  helperChatTitle,
  helperTaskMessage,
  jobTitle,
  MAX_RUNNING_HELPERS,
  START_HELPER,
  STOP_HELPER,
  waitingText,
} from '@src/agent/helpers';
import type { HelperView } from '@src/agent/helpers';
import {
  activeBranch,
  appendEntry,
  createConversation,
  deleteConversation,
  deleteEverything,
  findTopicConversation,
  getConversation,
  listConversations,
  getRun,
  listRuns,
  newId,
  putRun,
  setLeaf,
  getBlob,
  listBlobs,
  putBlob,
  titleFrom,
  updateConversation,
} from '@src/store/conversations';
import { checkTopic, topicTitle } from '@src/store/conversation-topic';
import { DEFAULT_SETTINGS, getLive, removeLive, setLive, settingsStorage } from '@src/store/settings';
import { NOTE_LABEL, RunWriter } from '@src/agent/records';
import { planRestore, RESTART_NOTE, takenOver } from '@src/agent/restore';
import { runCompaction } from '@src/agent/compaction';
import { attachmentKind, MAX_CONVERSATION, MAX_FILE, MAX_FILES } from '@src/agent/attachments';
import { toModelMessages } from '@src/agent/context';
import type {
  Conversation,
  EntryOf,
  LivePair,
  MessagePart,
  QueuedMessage,
  RunRecord,
  RunStatus,
} from '@src/store/types';
import { EMPTY_GUARDS, UNFINISHED, ZERO_USAGE, addUsage } from '@src/store/types';
import type { AttachmentRef, DisplayEntry, HelperItem, PanelCommand, PanelEventBody } from '@src/ui/protocol';
import { createAgentSession, layerPort } from './agent-session';
import { TabScope } from './bindings';
import { PageBorder, injectBorder, listenForBorder } from './border';
import { PageComments, listenForComments } from './comments';
import { PageCursor, injectCursor, listenForCursor } from './cursor';
import { runInstant } from './instant';
import { addPromptRoute, controllerReady, ownInput, watchPointer } from './layer';
import { Permissions } from './permissions';
import { injectPersonWatch, listenForPerson, PersonWatch } from './person-input';
import { PromptBroker } from './prompt-broker';
import { RunPause } from './run-pause';
import { StayAwake } from './stay-awake';
import { notifyFinished, notifyNeeds } from './notify';
import { thumbnail } from './thumbnail';
import { isNumberedCopy, saveText } from './downloads';
import { checkSave } from '@src/agent/save-file';
import { conversationMarkdown, exportName } from '@src/agent/export';
import { isBlockedSite, quote } from '@src/browser-control';
import { clearShortcuts, isStartUrl } from '@src/store/shortcuts';
import { OLD_KEYS, UPGRADE_KEY, deleteOldChats } from '@src/store/legacy';
import { upgradeFromOldVersion } from './upgrade';
import { WHATS_NEW_KEY } from '@src/store/whats-new';
import { RATING_ANSWER_KEY, RATING_KEY, afterFinishedRun, ratingStorage } from '@src/store/rating';
import type { ToolCallRequest } from '@src/llm';
import type { DebtEntry } from '@src/agent/completion';
import { Journal } from './journal';
import type { Sink } from './journal';
import { livePair, ModelUnavailable, resolveModel } from './models';
import { count, deleteKeepingChoices, noteActivity, observe, runEnded, runModel, runStarted } from './analytics';
import { endOf } from './analytics-payload';

export interface PanelConnection {
  tabId: number | null;
  conversationId: string | null;
  sink: Sink;
  unsubscribe?: () => void;
}

interface ActiveRun {
  runId: string;
  controller: AbortController;
  done: Promise<void>;
  /** Set once the loop exists: `/compact` asks it for compaction at the next turn boundary. */
  loop?: AgentLoop;
}

export class RunManager {
  readonly journal = new Journal();
  readonly permissions = new Permissions();
  readonly broker: PromptBroker;
  #runs = new Map<string, ActiveRun>();
  #sessions = new Map<string, Session>();
  /** The mode of a conversation with a run, read by the page header each turn (the user may change it). */
  #modes = new Map<string, Conversation['mode']>();
  /**
   * render_ad_video's choices (styles, voices, sizes) as Command Center last said, per person (and person viewed as).
   * Read again after five minutes, and after half a minute when the read failed.
   */
  #videoOptions = new Map<string, { at: number; ttl: number; value: VideoOptions | null }>();
  /**
   * The ad videos each conversation's current request has sent, and the refusal that stopped it: a new request (a
   * new run, not a resumed one) starts empty.
   */
  #adVideoBatches = new Map<string, AdVideoBatch>();
  #records = new Map<string, RunRecord>();
  /** Each working run's pause, for when the person uses the page it works in (./run-pause). */
  #pauses = new Map<string, RunPause>();
  readonly person: PersonWatch;
  /** Keeps the worker through a model's long silence (./stay-awake). */
  #awake = new StayAwake();
  readonly scope: TabScope;
  /** The glow on the pages a working run acts on. */
  readonly border: PageBorder;
  readonly cursor: PageCursor;
  /** Page comments: the pins on pages, out of the agent's way while a run works in a tab (./comments). */
  readonly comments: PageComments;
  /** Messages typed while the agent works: one queue per conversation, in the worker. */
  #queues = new Map<string, QueuedMessage[]>();
  /**
   * Conversations whose run has ended but is still closing (saving, detaching): a message queued now is sent by the
   * close itself. Once a run is neither working nor closing, a message that reaches the queue is sent at once.
   */
  #closing = new Set<string>();
  /** App notes for a working run, taken at its next turn (a helper's result for the main agent). */
  #notes = new Map<string, string[]>();
  /** The open panels, for what goes to one tab's panel only (a selection). */
  readonly connections = new Set<PanelConnection>();
  /** Selections for a tab whose panel is not open yet, delivered when it subscribes. */
  #selections = new Map<number, Array<{ text: string; url: string; title: string }>>();
  /** When Command Center's route list was last read again because an address was not on it. */
  #routesReadAt = 0;
  /**
   * Queued messages of runs restored after a restart: they go back to the composer. The stored record keeps them too
   * until a panel has them, so a second restart before that does not lose them.
   */
  #returned = new Map<string, QueuedMessage[]>();

  constructor() {
    this.scope = new TabScope({
      blocked: () => this.permissions.blockedSites(),
      changed: (conversationId, added, removed) => void this.#scopeChanged(conversationId, added, removed),
    });
    this.border = new PageBorder({
      conversationOf: tabId => this.scope.conversationOf(tabId),
      tabsOf: conversationId => this.scope.tabsOf(conversationId),
      scopedTabs: () => this.scope.scopedTabs(),
      enabled: async () => ((await settingsStorage.get()) ?? DEFAULT_SETTINGS).pageBorder,
      inject: injectBorder,
    });
    listenForBorder(this.border);
    // A worker that stopped during a run leaves its pages with a border, and the extension id they check is still
    // there: no run works at worker start, so every scoped tab loses it.
    void this.border.start().catch(() => undefined);
    this.cursor = new PageCursor({
      conversationOf: tabId => this.scope.conversationOf(tabId),
      tabsOf: conversationId => this.scope.tabsOf(conversationId),
      scopedTabs: () => this.scope.scopedTabs(),
      enabled: async () => ((await settingsStorage.get()) ?? DEFAULT_SETTINGS).agentCursor !== false,
      inject: injectCursor,
    });
    listenForCursor(this.cursor);
    // The layer's mouse input reaches the page after the cursor got there (./cursor, watchPointerInput).
    watchPointer((tabId, input) => this.cursor.input(tabId, input));
    void this.cursor.start().catch(() => undefined);
    this.person = new PersonWatch(
      {
        inject: injectPersonWatch,
        used: (tabId, how) => {
          const conversationId = this.#conversationOfSessionTab(tabId);
          if (conversationId) this.#pauses.get(conversationId)?.used({ tabId, how });
        },
      },
      ownInput,
    );
    listenForPerson(this.person);
    this.comments = new PageComments({
      conversationOf: tabId => this.scope.conversationOf(tabId),
      tabsOf: conversationId => this.scope.tabsOf(conversationId),
    });
    listenForComments(this.comments);
    this.broker = new PromptBroker({
      emit: (conversationId, body) => this.emit(conversationId, body),
      waiting: (conversationId, open) => void this.#waiting(conversationId, open.length > 0),
      conversationOf: tabId => this.#conversationOfSessionTab(tabId),
      tabUrl: async tabId => (await chrome.tabs.get(tabId).catch(() => null))?.url ?? '',
      remember: site => this.permissions.allow(site),
    });
    // The layer's prompts for tabs a conversation's session holds come to the broker.
    addPromptRoute({ owns: tabId => this.#conversationOfSessionTab(tabId) !== null, prompt: this.broker.userPrompt() });
    // Cancel on Chrome's debugger bar is Stop.
    chrome.debugger.onDetach.addListener((source, reason) => {
      if (reason !== 'canceled_by_user' || source.tabId === undefined) return;
      const conversationId = this.#conversationOfSessionTab(source.tabId);
      if (conversationId) this.#stop(conversationId);
    });
    // A site the user blocks is refused in every open session at once.
    this.permissions.onBlockedChange(() => {
      for (const session of this.#sessions.values()) {
        void session.setUrlPolicy({ allow: [], deny: [], blocked: this.permissions.blockedSites() });
      }
    });
  }

  /** The scope changed: the panels get the new list, and a session in a run gains or loses the tab. */
  async #scopeChanged(conversationId: string, added: number[], removed: number[]): Promise<void> {
    void this.border.tabsChanged(added, removed).catch(() => undefined);
    void this.cursor.tabsChanged(removed).catch(() => undefined);
    void this.comments.tabsChanged(added, removed).catch(() => undefined);
    const session = this.#sessions.get(conversationId);
    if (session) {
      for (const tabId of added) if (!session.hasTab(tabId)) await session.share(tabId).catch(() => undefined);
      for (const tabId of removed) if (session.hasTab(tabId)) await session.unshareTab(tabId).catch(() => undefined);
    }
    this.emit(conversationId, { type: 'tabs', tabs: await this.scope.scopeTabs(conversationId) });
    // A tab that joined, by @ or by a drag, brings its open panel along: the panel shows the tab's conversation,
    // whichever it showed before.
    for (const connection of this.connections) {
      if (connection.tabId !== null && added.includes(connection.tabId) && connection.conversationId !== conversationId)
        await this.#subscribe(connection, connection.tabId, conversationId);
    }
  }

  /** A panel of the conversation is open and the user is on one of its tabs. */
  async #inView(conversationId: string): Promise<boolean> {
    return this.journal.hasSubscribers(conversationId) && (await this.scope.watching(conversationId));
  }

  #queueWrites: Promise<void> = Promise.resolve();

  #emitQueue(conversationId: string, returned?: QueuedMessage[]): void {
    // The queue is kept in the run record too, so a worker restart hands it back to the composer.
    const items = [...(this.#queues.get(conversationId) ?? [])];
    this.#queueWrites = this.#queueWrites
      .then(async () => {
        const run = await getRun(conversationId);
        if (run && UNFINISHED.has(run.status)) await putRun({ ...run, steering: items });
      })
      .catch(() => undefined);
    this.emit(conversationId, {
      type: 'queue',
      items: [...(this.#queues.get(conversationId) ?? [])],
      ...(returned ? { returned } : {}),
    });
  }

  /**
   * Stop: the run aborts; queued messages go back to the composer rather than being sent. It is also how the user takes
   * the page back: there is no Take over, and a message afterwards carries the task on.
   */
  #stop(conversationId: string): void {
    this.#runs.get(conversationId)?.controller.abort();
    this.broker.withdrawAll(conversationId);
    const returned = this.#queues.get(conversationId)?.splice(0) ?? [];
    this.#emitQueue(conversationId, returned);
  }

  #conversationOfSessionTab(tabId: number): string | null {
    for (const [conversationId, session] of this.#sessions) if (session.hasTab(tabId)) return conversationId;
    return null;
  }

  /** A card opened or closed: the run waits for the user while one is open. */
  async #waiting(conversationId: string, open: boolean): Promise<void> {
    const record = this.#records.get(conversationId);
    if (!record || !this.#runs.has(conversationId)) return;
    // The card a run waits on is kept in its record, so a restart knows what to open again. The hand-over's own record,
    // with the call's partial result, is written by the loop.
    const newest = this.broker.promptsOf(conversationId).at(-1);
    const stored = await getRun(conversationId);
    if (stored && stored.runId === record.runId && stored.pendingPrompt?.kind !== 'handover') {
      const pendingPrompt =
        newest?.kind === 'write-card'
          ? { kind: 'write-card' as const, request: newest.data, openedAt: newest.openedAt }
          : newest?.kind === 'ask-takeover' || newest?.kind === 'ask-input'
            ? {
                kind: 'ask-user' as const,
                request: {
                  kind: newest.kind === 'ask-takeover' ? 'takeover' : 'input',
                  ...newest.data,
                  tabId: newest.tabId,
                },
                openedAt: newest.openedAt,
              }
            : undefined;
      await putRun({ ...stored, pendingPrompt });
    }
    const status: RunStatus = open ? 'awaiting_user' : 'running';
    if (record.status !== status && (record.status === 'running' || record.status === 'awaiting_user')) {
      await this.#setStatus(record, status);
      // Out of view, the user hears about it.
      const prompt = this.broker.promptsOf(conversationId).at(-1);
      if (open && prompt && !(await this.#inView(conversationId))) {
        await notifyNeeds(prompt, (await this.scope.tabsOf(conversationId))[0]);
      }
      // A helper that waits on the person says so in its main chat.
      if (open) await this.#helperNews(conversationId, 'awaiting_user').catch(() => undefined);
    }
  }

  /** The loop's hand-over, as a card. A page prompt must be answered before Done is taken. */
  #host(conversationId: string, session: Session): HostPort {
    return {
      handover: async (request, signal) => {
        const details: UserStepDetails = request.details;
        // While the user holds the tab, a file chooser they open is Chrome's own dialog.
        await session.controller.setFileChooserInterception(request.tabId, false);
        try {
          const answer = await this.broker.open<'given-back' | 'cancelled'>(
            conversationId,
            'handover',
            { ...details, tabId: request.tabId },
            signal,
            {
              tabId: request.tabId,
              check: async a => {
                if (a !== 'given-back' || details.reason !== 'prompt') return null;
                const pending = session.controller.tabState(request.tabId).pending;
                return pending.some(p => p.kind === 'dialog') ? 'dialog-waiting' : null;
              },
            },
          );
          return answer === 'given-back' ? 'given-back' : 'cancelled';
        } finally {
          await session.controller.setFileChooserInterception(request.tabId, true);
        }
      },
    };
  }

  /** A run's pause: the card in its chat, and the listening in the tab it acts in. */
  #pauseOf(conversationId: string, record: RunRecord, signal: AbortSignal): RunPause {
    const card = () => this.broker.promptsOf(conversationId).find(p => p.kind === 'paused');
    return new RunPause({
      working: () => record.status === 'running' && !signal.aborted,
      answering: () => !!this.journal.streaming(conversationId)?.answer,
      open: use => this.broker.open(conversationId, 'paused', { how: use.how }, signal, { tabId: use.tabId }),
      close: () => {
        const open = card();
        if (open) void this.broker.answer(open.id, 'continue');
      },
      watch: tabId => this.person.watch(tabId),
      unwatch: tabId => this.person.unwatch(tabId),
    });
  }

  /** The conversation's layer session for a run, holding the tabs bound to it. */
  /** A helper's session (`background`) never brings its tabs forward: the person is on the main chat's tabs. */
  async #openSession(conversationId: string, background = false): Promise<Session> {
    const controller = await controllerReady;
    await this.permissions.ready();
    const session = createAgentSession(controller, {
      decideWrite: question => this.permissions.decide(this.#modes.get(conversationId) ?? 'ask', question),
      urlPolicy: { allow: [], deny: [], blocked: this.permissions.blockedSites() },
      // The watching rule: a tab becomes visible only while the user is on the conversation's tabs.
      // The view follows the agent while the person is on one of its tabs, and always with "Show what Bash AI is doing".
      reveal: async () =>
        !background &&
        (((await settingsStorage.get()) ?? DEFAULT_SETTINGS).followAgent !== false ||
          this.scope.watching(conversationId)),
      onTabJoined: (tabId, how) => {
        if (how === 'shared') return;
        void (async () => {
          const watching = await this.scope.watching(conversationId);
          await this.scope.add(conversationId, tabId, 'agent');
          // Chrome brings a page-opened tab forward; out of view, the user's tab goes back on top.
          if (how === 'page-opened' && !watching) await this.scope.restoreView(tabId);
        })();
      },
    });
    this.#sessions.set(conversationId, session);
    for (const tabId of await this.scope.tabsOf(conversationId)) {
      // A tab on a blocked site stays out; the run says so through the layer's refusals.
      await session.share(tabId).catch(() => undefined);
    }
    return session;
  }

  async #closeSession(conversationId: string): Promise<void> {
    const session = this.#sessions.get(conversationId);
    this.#sessions.delete(conversationId);
    if (session) await (await controllerReady).closeSession(session);
  }

  isRunning(conversationId: string): boolean {
    return this.#runs.has(conversationId);
  }

  emit(conversationId: string, body: PanelEventBody): void {
    this.journal.emit(conversationId, body);
    observe(body);
  }

  /**
   * Worker start: every run that has not finished is restored by the restore table. The worker calls no model and runs
   * no tool on its own; a card that was open opens again with a new ID, and the run continues only when the user
   * answers it, or presses Resume.
   */
  async restore(): Promise<void> {
    for (const run of await listRuns()) {
      if (this.#runs.has(run.conversationId)) continue;
      if (!(UNFINISHED.has(run.status) || takenOver(run))) {
        // Restored before, and its queued messages have not reached a panel yet.
        if (run.steering.length) this.#returned.set(run.conversationId, run.steering);
        continue;
      }
      const conversationId = run.conversationId;
      const branch = await activeBranch(conversationId);
      const plan = planRestore(run, branch);
      const writer = new RunWriter(conversationId, run.runId);
      for (const r of plan.results) {
        const delivered = r.text.includes('delivery unknown') ? 'unknown' : false;
        await writer.toolResult(r.toolCallId, r.toolName, r.text, true, {
          ok: false,
          error: { code: 'INTERRUPTED', message: r.text, delivered, hint: '' },
        });
      }
      // One note per restart, not one per wake-up of the worker: an interrupted run can wait a long time.
      const last = [...branch].reverse().find(e => e.type === 'message');
      const noted =
        last?.type === 'message' &&
        !!last.appOwned &&
        last.message.parts.some(p => p.type === 'text' && p.text === `${NOTE_LABEL} ${RESTART_NOTE}]`);
      if (!noted && (plan.results.length > 0 || plan.reopen || run.status === 'running'))
        await writer.appNote(plan.note);
      if (run.steering.length) this.#returned.set(conversationId, run.steering);
      const record: RunRecord = {
        ...run,
        status: plan.status,
        reason: plan.reason,
        pendingPrompt: plan.reopen ? run.pendingPrompt : undefined,
      };
      await putRun(record);
      // A run the restart ended is counted once, as interrupted; one already interrupted was counted before.
      if (plan.status === 'interrupted' && run.status !== 'interrupted') runEnded(record, {});
      await updateConversation(conversationId, { status: plan.status });
      await this.scope.status(conversationId, plan.status, (await getConversation(conversationId))?.title ?? '');
      // A panel that subscribed before the restore got the stored status; it gets the restored one, and the queued
      // messages, now.
      this.emit(conversationId, {
        type: 'run_status',
        status: plan.status,
        reason: plan.reason,
        startedAt: run.startedAt,
      });
      this.#handBack(
        conversationId,
        [...this.connections].find(c => c.conversationId === conversationId),
      );
      if (plan.reopen) void this.#reopen(conversationId, record, plan.reopen);
    }
    await this.#watchdog();
  }

  /** One alarm, while any run is unfinished, wakes the worker so an interrupted run is found. */
  async #watchdog(): Promise<void> {
    if (!globalThis.chrome?.alarms) return;
    const unfinished = this.#runs.size > 0 || (await listRuns()).some(r => UNFINISHED.has(r.status));
    if (unfinished) await chrome.alarms.create('nb-watchdog', { periodInMinutes: 0.5 });
    else await chrome.alarms.clear('nb-watchdog');
  }

  /** A card that was open when the worker stopped opens again; its answer continues the run. */
  async #reopen(
    conversationId: string,
    record: RunRecord,
    prompt: NonNullable<RunRecord['pendingPrompt']> & { toolCallId?: string },
  ): Promise<void> {
    const writer = new RunWriter(conversationId, record.runId);
    const request = (prompt.request ?? {}) as Record<string, unknown>;
    const tabId = request.tabId as number | undefined;
    const toolCallId = prompt.toolCallId!;
    // The result answers the call that met the step, under that call's own tool name.
    const branch = await activeBranch(conversationId);
    let toolName = prompt.kind === 'ask-user' ? 'ask_user' : 'fill_form';
    for (const e of branch) {
      if (e.type !== 'message' || e.message.role !== 'assistant') continue;
      for (const p of e.message.parts) if (p.type === 'tool-call' && p.toolCallId === toolCallId) toolName = p.toolName;
    }
    if (prompt.kind === 'handover') {
      const details = (request.details ?? {}) as Record<string, unknown>;
      const answer = await this.broker.open<string>(
        conversationId,
        'handover',
        { ...details, tabId, restarted: true },
        new AbortController().signal,
        { tabId },
      );
      // The call that met the step is answered by the hand-over and never sent again: its partial result, the
      // outcome, and on Done a fresh observation.
      const partial = prompt.answers?.partialResult;
      const fields = (partial as { data?: { receipts?: unknown[] } } | undefined)?.data?.receipts?.length;
      const before = fields ? `fill_form: ${fields} fields were set before the step.` : '';
      const tab = tabId !== undefined ? await chrome.tabs.get(tabId).catch(() => null) : null;
      if (!tab) {
        await writer.toolResult(
          toolCallId,
          toolName,
          [
            before,
            'outcome unknown: the tab is gone, and the step may have been completed; do not repeat it; ask the user.',
          ]
            .filter(Boolean)
            .join('\n'),
          true,
          partial,
        );
        await this.#setStatus(
          { ...record, pendingPrompt: undefined },
          'interrupted',
          'The tab of the hand-over is gone.',
        );
        return;
      }
      let text: string;
      if (answer === 'given-back') {
        const controller = await controllerReady;
        const session = createAgentSession(controller, {
          urlPolicy: { allow: [], deny: [], blocked: this.permissions.blockedSites() },
        });
        session.shareTab(tab.id!);
        const seen = await session.call('snapshot', { tabId: tab.id });
        await controller.closeSession(session);
        text = [
          before,
          `hand-over: the user did the step (${String(details.reason)}) and gave the tab back.`,
          seen.text,
        ]
          .filter(Boolean)
          .join('\n');
      } else {
        text = [
          before,
          'hand-over: the user cancelled the step. Do not try to do it another way: ask the user, or finish.',
        ]
          .filter(Boolean)
          .join('\n');
      }
      await writer.toolResult(toolCallId, toolName, text, answer !== 'given-back', partial);
      await putRun({ ...record, pendingPrompt: undefined });
      if (answer === 'given-back' || answer === 'cancelled') this.#launch(conversationId, record);
      return;
    }
    if (prompt.kind === 'ask-user') {
      const kind = request.kind === 'takeover' ? 'ask-takeover' : 'ask-input';
      const answer = await this.broker.open<{ outcome: string; data?: string }>(
        conversationId,
        kind,
        { message: request.message, site: request.site },
        new AbortController().signal,
        { tabId },
      );
      const continued = answer !== 'withdrawn' && answer.outcome === 'continue';
      const text = continued
        ? ['ask_user · the user continued', ...(answer.data !== undefined ? [`answer: ${answer.data}`] : [])].join('\n')
        : 'error USER_DECLINED (nothing dispatched)\nThe user cancelled the step.';
      await writer.toolResult(toolCallId, toolName, text, !continued);
      await putRun({ ...record, pendingPrompt: undefined });
      if (answer !== 'withdrawn') this.#launch(conversationId, record);
    }
  }

  async handle(connection: PanelConnection, command: PanelCommand): Promise<void> {
    switch (command.type) {
      case 'subscribe':
        // A panel opened: what Command Center offers (models, tools) is read again when the copy is more than 15 minutes
        // old, and the brief when it is more than ten, so a chat or a voice call started from it has what Command
        // Center added or learned since (not waited for).
        void freshCommandCenter().finally(() => void freshBrief());
        // The number on the icon, too: whoever opens the panel is about to look.
        void refreshAutomationBadge();
        return this.#subscribe(connection, command.tabId, command.conversationId, command.sinceSeq);
      case 'send':
        return this.#send(connection, command);
      case 'stop':
        this.#stop(command.conversationId);
        return;
      case 'queue': {
        const queue = this.#queues.get(command.conversationId) ?? [];
        queue.push({ id: command.id, text: command.text, attachments: [], at: new Date().toISOString() });
        this.#queues.set(command.conversationId, queue);
        this.#emitQueue(command.conversationId);
        // A run paused because the person used the page goes on with what they say.
        this.#pauses.get(command.conversationId)?.goOn();
        // The run ended between the panel's send and now: nothing would take the message, and it waited under "Sent
        // when the current action finishes" for good (Marlon, Dec 9 2026). It goes now, as the next message.
        if (!this.#runs.has(command.conversationId) && !this.#closing.has(command.conversationId)) {
          await this.#sendQueued(command.conversationId);
        }
        return;
      }
      case 'unqueue': {
        const queue = this.#queues.get(command.conversationId) ?? [];
        this.#queues.set(
          command.conversationId,
          queue.filter(q => q.id !== command.id),
        );
        this.#emitQueue(command.conversationId);
        return;
      }
      case 'continue':
        if (!(await this.#takeUp(connection, command.conversationId))) return;
        return this.#continue(command.conversationId, 'capped', 'the user pressed Continue; go on with the task.');
      case 'resume':
        if (!(await this.#takeUp(connection, command.conversationId))) return;
        return this.#continue(
          command.conversationId,
          'interrupted',
          'the user resumed the run; observe before acting.',
        );
      case 'answer':
        await this.broker.answer(command.promptId, command.answer);
        return;
      case 'compact':
        return this.#compact(command.conversationId);
      case 'export': {
        const conversation = await getConversation(command.conversationId);
        if (!conversation) return;
        this.journal.direct(command.conversationId, connection.sink, {
          type: 'export',
          conversationId: command.conversationId,
          filename: exportName(conversation),
          markdown: conversationMarkdown(conversation, await activeBranch(command.conversationId)),
        });
        return;
      }
      case 'screenshot-tab':
        return this.#screenshotTab(connection, command.tabId, command.conversationId);
      case 'instant': {
        const outcome = await runInstant(command.command, command.tabId, {
          working: async tabId => {
            const owner = await this.scope.conversationOf(tabId);
            return owner !== null && this.#runs.has(owner);
          },
          blocked: async url => {
            await this.permissions.ready();
            return isBlockedSite(url, this.permissions.blockedSites());
          },
        });
        this.journal.direct(connection.conversationId, connection.sink, { type: 'instant', id: command.id, outcome });
        return;
      }
      case 'edit':
      case 'restart':
        return this.#rebranch(connection, command.conversationId, command.type, command.entryId, command.text);
      case 'retry':
        return this.#rebranch(connection, command.conversationId, 'retry');
      case 'new-chat': {
        // The panel asks first when its own conversation works; a panel that shows another one, opened from Recent
        // tasks, cannot know, so the worker refuses while the tab's conversation works in it.
        const owner = await this.scope.conversationOf(command.tabId);
        if (owner && owner !== connection.conversationId && this.#runs.has(owner)) {
          this.journal.direct(connection.conversationId, connection.sink, {
            type: 'error',
            message: 'scope.ownerRunning',
          });
          return;
        }
        await this.scope.detach(command.tabId);
        return this.#subscribe(connection, command.tabId, null);
      }
      case 'set-mode':
        // A mode chosen in the composer is the default for new conversations too.
        if (!(await getConversation(command.conversationId))) return;
        await this.#setMode(command.conversationId, command.mode);
        await settingsStorage.set(s => ({ ...s, defaultMode: command.mode }));
        return;
      case 'set-model':
        await this.#setModel(command.conversationId, { model: command.model, reasoning: command.reasoning });
        return;
      case 'history':
        return this.#history(connection, command.query);
      case 'rename': {
        const title = command.title.replace(/\s+/g, ' ').trim();
        if (!title) return;
        const updated = await updateConversation(command.conversationId, { title, titleByUser: true });
        if (updated) this.emit(command.conversationId, { type: 'conversation', conversation: updated });
        void this.saveHistory(command.conversationId);
        return this.#history(connection);
      }
      case 'delete':
        await this.#delete(command.conversationId, !!command.closeAgentTabs);
        return this.#history(connection);
      case 'share-tab':
        await this.#shareTab(connection, command.conversationId, command.tabId, 'user');
        return;
      case 'unshare-tab':
        await this.scope.remove(command.conversationId, command.tabId);
        return;
      case 'open': {
        // A conversation with tabs of its own is shown there: the panel brings its first tab to the front, and a panel
        // on that tab that shows another conversation goes back to it. This panel stays as it is.
        const own = await this.scope.tabsOf(command.conversationId);
        if (own.length && !own.includes(command.tabId)) {
          for (const other of [...this.connections]) {
            if (other.tabId === own[0] && other.conversationId !== command.conversationId)
              await this.#subscribe(other, own[0], command.conversationId);
          }
          return;
        }
        // Otherwise Recent tasks shows the conversation in this panel and leaves the tab, its group and its panel as
        // they are. The panel keeps Recent tasks closed while the tab's own conversation works; this is the worker's
        // side of that rule.
        const owner = await this.scope.conversationOf(command.tabId);
        if (owner && owner !== command.conversationId && this.#runs.has(owner)) {
          this.journal.direct(connection.conversationId, connection.sink, {
            type: 'error',
            message: 'scope.ownerRunning',
          });
          return;
        }
        return this.#subscribe(connection, command.tabId, command.conversationId);
      }
      default:
        this.journal.direct(connection.conversationId, connection.sink, {
          type: 'error',
          message: `The command ${(command as { type: string }).type} is not available.`,
        });
    }
  }

  /**
   * A conversation opened from Recent tasks is only shown until the user takes it up in this panel: then the tab moves
   * to it from the conversation it belonged to, keeping its panel, and the run has this tab. The tab stays where it is
   * while that conversation works in it, or when it is on a blocked site. Returns whether the command may go on.
   */
  async #takeUp(connection: PanelConnection, conversationId: string): Promise<boolean> {
    const tabId = connection.tabId;
    if (tabId === null || connection.conversationId !== conversationId) return true;
    const owner = await this.scope.conversationOf(tabId);
    if (owner === conversationId) return true;
    if (owner && this.#runs.has(owner)) {
      this.journal.direct(conversationId, connection.sink, { type: 'error', message: 'scope.ownerRunning' });
      return false;
    }
    const result = await this.scope.add(conversationId, tabId, 'start', { move: true });
    if (!result.ok) {
      // A tab on a blocked site stays out, and the run does not start without it.
      this.journal.direct(conversationId, connection.sink, {
        type: 'error',
        message: result.reason === 'blocked' ? 'scope.blocked' : 'scope.gone',
      });
      return false;
    }
    return true;
  }

  async #subscribe(
    connection: PanelConnection,
    tabId: number,
    requested?: string | null,
    sinceSeq?: number,
  ): Promise<void> {
    connection.tabId = tabId;
    const left = connection.conversationId;
    const conversationId =
      requested !== undefined && requested !== null ? requested : await this.scope.conversationOf(tabId);
    connection.unsubscribe?.();
    connection.unsubscribe = undefined;
    connection.conversationId = conversationId;
    // The panel moved on from a conversation: a temporary one that no panel shows now goes.
    if (left && left !== conversationId) this.#checkTemporary();
    if (!conversationId || !(await getConversation(conversationId))) {
      connection.conversationId = null;
      this.journal.direct(null, connection.sink, { type: 'bound', conversationId: null });
      this.journal.direct(null, connection.sink, {
        type: 'snapshot',
        conversation: null,
        entries: [],
        status: 'idle',
        queue: [],
        prompts: [],
      });
      this.#deliverSelections(connection, tabId);
      return;
    }
    await this.journal.ready(conversationId);
    // A later subscribe of the same panel, made while this one waited, has the last word.
    if (connection.conversationId !== conversationId) return;
    // Another subscribe to the same conversation may have finished meanwhile; its subscription goes.
    // (Read through a second reference: the compiler keeps the `undefined` it saw before the await.)
    const current: PanelConnection = connection;
    current.unsubscribe?.();
    connection.unsubscribe = this.journal.subscribe(conversationId, connection.sink);
    const missed = sinceSeq !== undefined ? this.journal.since(conversationId, sinceSeq) : null;
    if (missed) {
      for (const event of missed) connection.sink(event);
      const streaming = this.journal.streaming(conversationId);
      if (streaming) this.journal.direct(conversationId, connection.sink, { type: 'message_update', ...streaming });
      return;
    }
    this.journal.direct(conversationId, connection.sink, { type: 'bound', conversationId });
    this.journal.direct(conversationId, connection.sink, await this.snapshot(conversationId));
    this.journal.direct(conversationId, connection.sink, {
      type: 'tabs',
      tabs: await this.scope.scopeTabs(conversationId),
    });
    this.#deliverSelections(connection, tabId);
    this.#handBack(conversationId, connection);
  }

  /**
   * The queued messages of a restored run go back to one panel's composer, and then out of the stored record, so a
   * later restart does not hand them back again.
   */
  #handBack(conversationId: string, connection: PanelConnection | undefined): void {
    const returned = this.#returned.get(conversationId);
    if (!returned?.length || !connection) return;
    this.#returned.delete(conversationId);
    this.journal.direct(conversationId, connection.sink, { type: 'queue', items: [], returned });
    this.#queueWrites = this.#queueWrites
      .then(async () => {
        const run = await getRun(conversationId);
        if (run?.steering.length && !this.#runs.has(conversationId)) await putRun({ ...run, steering: [] });
      })
      .catch(() => undefined);
  }

  async #history(connection: PanelConnection, query?: string): Promise<void> {
    const items = inHistory(await listConversations(query)).map(c => ({
      id: c.id,
      title: c.title,
      updatedAt: c.updatedAt,
      status: c.status,
      agentTabs: 0,
      tabs: [] as number[],
    }));
    for (const item of items) {
      item.agentTabs = await this.scope.agentTabCount(item.id);
      item.tabs = await this.scope.tabsOf(item.id);
    }
    this.journal.direct(connection.conversationId, connection.sink, { type: 'history', items });
  }

  /**
   * Settings → Data → Delete everything: every conversation as above, then the stores, the shortcuts, and the settings,
   * models, keys and site rules, and whatever the old Nanobrowser left. The layer's own state is not the user's data and
   * stays.
   */
  async deleteAll(): Promise<void> {
    // A move from the old Nanobrowser that is still running would write its data back after the deletion.
    await upgradeFromOldVersion().catch(() => undefined);
    // Analytics keeps the user's two switches through it, and clears its own keys.
    await deleteKeepingChoices(async () => {
      for (const c of await listConversations()) await this.#delete(c.id, false);
      await deleteEverything();
      await clearShortcuts();
      // The old conversations go first: with them still there and the upgrade record gone, a worker start in between
      // would run the move again.
      await deleteOldChats();
      await chrome.storage.local.remove([
        'nb.settings',
        'nb.providers',
        'nb.keys',
        'nb.siteRules',
        UPGRADE_KEY,
        WHATS_NEW_KEY,
        RATING_KEY,
        RATING_ANSWER_KEY,
        ...OLD_KEYS,
      ]);
    });
  }

  /**
   * Deletes a conversation: its run stops and its tabs are unbound. Its panels go back to an empty chat, and a panel
   * that only showed it, opened from Recent tasks, goes back to its tab's own conversation.
   */
  async #delete(conversationId: string, closeAgentTabs: boolean): Promise<void> {
    const run = this.#runs.get(conversationId);
    if (run) {
      run.controller.abort();
      await run.done.catch(() => undefined);
    }
    const showing = [...this.connections].filter(c => c.conversationId === conversationId);
    await this.scope.release(conversationId, closeAgentTabs);
    await deleteConversation(conversationId);
    await removeLive(conversationId);
    for (const connection of showing) {
      if (connection.tabId !== null) await this.#subscribe(connection, connection.tabId, null);
    }
    this.emit(conversationId, { type: 'bound', conversationId: null });
    this.emit(conversationId, {
      type: 'snapshot',
      conversation: null,
      entries: [],
      status: 'idle',
      queue: [],
      prompts: [],
    });
    this.journal.forget(conversationId);
  }

  async snapshot(conversationId: string): Promise<PanelEventBody> {
    const conversation = (await getConversation(conversationId)) ?? null;
    const live = await getLive(conversationId);
    const branch = await activeBranch(conversationId);
    const run = await getRun(conversationId);
    return {
      type: 'snapshot',
      conversation,
      entries: toDisplay(branch),
      status: run?.status ?? 'idle',
      reason: run?.reason,
      ...(run ? { startedAt: run.startedAt } : {}),
      queue: this.#queues.get(conversationId) ?? [],
      prompts: this.broker.promptsOf(conversationId),
      streaming: this.journal.streaming(conversationId),
      writing: this.journal.writing(conversationId),
      ...(live ? { live } : {}),
      helpers: await this.#runningHelpers(conversationId),
    };
  }

  async #send(connection: PanelConnection, command: Extract<PanelCommand, { type: 'send' }>): Promise<void> {
    const text = command.text.trim();
    if (!text && !command.attachments.length && !command.context.some(c => c.kind === 'selection')) return;
    // A shortcut's start page is a web address on a site the user has not blocked.
    const startUrl = command.startUrl;
    if (startUrl) {
      await this.permissions.ready();
      if (!isStartUrl(startUrl) || isBlockedSite(startUrl, this.permissions.blockedSites())) {
        this.journal.direct(command.conversationId, connection.sink, { type: 'error', message: 'shortcut.blocked' });
        return;
      }
    }
    let conversation: Conversation | undefined;
    if (command.conversationId) {
      conversation = await getConversation(command.conversationId);
      if (conversation && !(await this.#takeUp(connection, conversation.id))) return;
    }
    // A chat the panel opens for one thing (a video's revision chat): the one already opened for it is taken up, as if
    // it were opened from Recent tasks and the message sent there, so the same video finds the same chat.
    const topic = command.conversationId ? null : checkTopic(command.topic);
    if (!conversation && topic) {
      const existing = await findTopicConversation(topic);
      if (existing) {
        await this.#subscribe(connection, command.tabId, existing.id);
        if (!(await this.#takeUp(connection, existing.id))) return;
        conversation = existing;
        // It now follows the version it was opened on again ("Revision: BathPlanet v2"), unless the user renamed it.
        const updated = await updateConversation(existing.id, {
          topic,
          ...(existing.titleByUser ? {} : { title: topicTitle(topic) }),
        });
        if (updated) {
          conversation = updated;
          this.emit(existing.id, { type: 'conversation', conversation: updated });
        }
      }
    }
    if (!conversation) {
      // A new conversation starts from a fresh copy of Command Center's tools and models and a fresh brief (a short wait
      // at most for each): the tools added since and the lessons from earlier chats are in it.
      await freshCommandCenter(FRESH_CONNECTION_MS, 2_500);
      await freshBrief();
      conversation = await createConversation({
        mode: command.mode,
        tabs: [command.tabId],
        ...(command.temporary ? { temporary: true } : {}),
        ...(topic && !command.temporary ? { topic, title: topicTitle(topic) } : {}),
      });
      // The live pair is written before the conversation's state is published.
      if (command.model) await setLive(conversation.id, { model: command.model, reasoning: command.reasoning });
      await this.#subscribe(connection, command.tabId, conversation.id);
      await this.scope.add(conversation.id, command.tabId, 'start', { move: true });
    }
    const conversationId = conversation.id;
    // Every send writes the live pair it carries; a run started now uses it, a run going on keeps its own (5.2).
    if (command.model) await this.#writeLive(conversationId, { model: command.model, reasoning: command.reasoning });
    // Tabs picked with @ before the first message join now.
    for (const c of command.context) {
      if (c.kind === 'tab' && c.tabId !== command.tabId)
        await this.#shareTab(connection, conversationId, c.tabId, 'user');
    }
    if (this.#runs.has(conversationId)) {
      // A message sent while the agent works joins the queue.
      return this.handle(connection, {
        type: 'queue',
        conversationId,
        id: newId(),
        text,
        attachments: [],
        context: [],
      });
    }
    if (command.mode !== conversation.mode) await this.#setMode(conversationId, command.mode);
    const { files, warnings } = await this.#takeAttachments(conversationId, conversation, command.attachments);
    // Quotes from "Ask Nanobrowser about this" go with the message, as page text.
    const quotes = command.context.flatMap(c =>
      c.kind === 'selection'
        ? [{ type: 'selection' as const, text: c.text.slice(0, 20_000), url: c.url, title: c.title }]
        : [],
    );
    if (!text && !files.length && !quotes.length) return;
    const entry = await appendEntry(conversationId, {
      type: 'message',
      message: { role: 'user', parts: [...(text ? [{ type: 'text' as const, text }] : []), ...quotes, ...files] },
    });
    if (!conversation.title && !conversation.titleByUser) {
      const updated = await updateConversation(conversationId, {
        title: titleFrom(text || quotes[0]?.text || files[0]?.name || 'Conversation'),
      });
      if (updated) this.emit(conversationId, { type: 'conversation', conversation: updated });
    }
    this.emit(conversationId, {
      type: 'message_end',
      entry: {
        kind: 'user',
        id: entry.id,
        text,
        ...(files.length
          ? { attachments: files.map(f => ({ id: f.id, name: f.name, mimeType: f.mimeType, size: f.size })) }
          : {}),
        ...(quotes.length ? { quotes: quotes.map(q => ({ text: q.text, url: q.url, title: q.title })) } : {}),
        at: entry.at,
      },
    });
    // What happened to the files is said after the message they came with.
    for (const warning of warnings) await this.#notice(conversationId, warning, 'warn');
    if (startUrl) await openStartPage(command.tabId, startUrl);
    // The run takes the pair this message carried, whatever was chosen since.
    this.#launch(
      conversationId,
      undefined,
      command.model ? { model: command.model, reasoning: command.reasoning } : undefined,
    );
  }

  /**
   * The files sent with a message. The panel wrote each one to the blob store; here each is checked again (it exists,
   * belongs to no other conversation, is an image or a text file, 25 MB at most, 100 MB at most for the conversation)
   * and moved to the conversation. A refused file gets a notice and is left out.
   */
  async #takeAttachments(
    conversationId: string,
    conversation: Conversation,
    refs: AttachmentRef[],
  ): Promise<{ files: Array<Extract<MessagePart, { type: 'attachment' }>>; warnings: string[] }> {
    const warnings: string[] = [];
    if (!refs.length) return { files: [], warnings };
    const out: Array<Extract<MessagePart, { type: 'attachment' }>> = [];
    let total = (await listBlobs(conversationId)).reduce((n, b) => n + b.size, 0);
    const vision = await resolveModel(await livePair(conversationId))
      .then(m => m.profile.vision)
      .catch(() => true);
    for (const ref of refs) {
      const blob = await getBlob(ref.id);
      if (!blob || (blob.conversationId && blob.conversationId !== conversationId)) continue;
      const kind = attachmentKind(blob.name, blob.mimeType);
      if ('refused' in kind) {
        warnings.push(`${blob.name}: ${kind.refused}`);
        continue;
      }
      if (blob.size > MAX_FILE) {
        warnings.push(`${blob.name} is larger than 25 MB and was not attached.`);
        continue;
      }
      if (out.length >= MAX_FILES) {
        warnings.push(`${blob.name} was not attached: a message holds at most ${MAX_FILES} files.`);
        continue;
      }
      if (blob.conversationId !== conversationId) {
        if (total + blob.size > MAX_CONVERSATION) {
          warnings.push(`${blob.name} was not attached: a conversation holds at most 100 MB of files.`);
          continue;
        }
        total += blob.size;
        await putBlob({ ...blob, conversationId });
      }
      if (kind.kind === 'image' && !vision) {
        warnings.push(`This model cannot see images: ${blob.name} is kept with the conversation but not sent.`);
      }
      out.push({ type: 'attachment', id: blob.id, name: blob.name, mimeType: blob.mimeType, size: blob.size });
    }
    return { files: out, warnings };
  }

  /**
   * Edit, Restart from here and Retry: a new branch from a user message, run with the conversation's mode and model.
   * The old branch stays in the tree.
   */
  async #rebranch(
    connection: PanelConnection,
    conversationId: string,
    kind: 'edit' | 'restart' | 'retry',
    entryId?: string,
    text?: string,
  ): Promise<void> {
    if (this.#runs.has(conversationId)) {
      this.journal.direct(conversationId, connection.sink, { type: 'error', message: 'run.stopFirst' });
      return;
    }
    if (!(await this.#takeUp(connection, conversationId))) return;
    const branch = await activeBranch(conversationId);
    const userMessages = branch.filter(
      (e): e is EntryOf<'message'> => e.type === 'message' && e.message.role === 'user' && !e.appOwned,
    );
    if (kind === 'edit') {
      const entry = userMessages.find(e => e.id === entryId);
      const edited = text?.trim();
      if (!entry || !edited) return;
      await setLeaf(conversationId, entry.parentId);
      // The edited message keeps its files; they are added again at the start of the run.
      const files = entry.message.parts.flatMap(p => (p.type === 'attachment' ? [{ ...p, inlined: false }] : []));
      await appendEntry(conversationId, {
        type: 'message',
        message: { role: 'user', parts: [{ type: 'text', text: edited }, ...files] },
      });
    } else {
      // Restart answers the given user message again, dropping what came after it; Retry, the last one.
      const user = kind === 'restart' ? userMessages.find(e => e.id === entryId) : userMessages.at(-1);
      if (!user) return;
      await setLeaf(conversationId, user.id);
    }
    this.emit(conversationId, await this.snapshot(conversationId));
    this.#launch(conversationId);
  }

  #deliverSelections(connection: PanelConnection, tabId: number): void {
    const selections = this.#selections.get(tabId);
    if (!selections?.length) return;
    this.#selections.delete(tabId);
    for (const s of selections)
      this.journal.direct(connection.conversationId, connection.sink, { type: 'selection', ...s });
  }

  /** "Ask Nanobrowser about this": the selection becomes a quote chip in the tab's panel. */
  addSelection(tabId: number, selection: { text: string; url: string; title: string }): void {
    const open = [...this.connections].filter(c => c.tabId === tabId);
    if (!open.length) {
      this.#selections.set(tabId, [...(this.#selections.get(tabId) ?? []), selection]);
      return;
    }
    for (const c of open) this.journal.direct(c.conversationId, c.sink, { type: 'selection', ...selection });
  }

  /**
   * The agent tools the worker runs: `save_file`. It follows the mode: in Ask mode the Save file card asks; in Auto
   * mode the file is saved. Either way an existing file is never overwritten. Saving needs Chrome's downloads
   * permission, which only a user's click can allow: until it is allowed, the card asks in Auto mode too, and the file
   * is never saved without it.
   */
  async #agentTool(
    conversationId: string,
    call: ToolCallRequest,
    signal: AbortSignal,
    wrap: (text: string, source: { site: string }) => string,
  ): Promise<{ text: string; isError: boolean }> {
    if (call.toolName === CC_READ || call.toolName === CC_ACTION) {
      return this.#commandCenterTool(conversationId, call, signal, wrap);
    }
    if (HELPER_TOOLS.has(call.toolName)) return this.#helperTool(conversationId, call);
    if (call.toolName === GENERATE_IMAGE || call.toolName === GENERATE_VIDEO) {
      return this.#generateMedia(conversationId, call, signal);
    }
    if (call.toolName === RENDER_AD_VIDEO) return this.#renderAdVideo(conversationId, call, signal, wrap);
    if (call.toolName === AD_VIDEO_GUIDE) return this.#adVideoGuide(call, signal, wrap);
    if (call.toolName === REVISE_AD_VIDEO) return this.#reviseAdVideo(conversationId, call, signal, wrap);
    if (call.toolName !== 'save_file') return { text: `error: ${call.toolName} is not available.`, isError: true };
    const args = (call.input ?? {}) as Record<string, unknown>;
    const check = checkSave(args);
    if (!check.ok) return { text: `error INVALID_ARGUMENT (nothing saved)\n${check.reason}`, isError: true };
    const content = String(args.content);
    let saveAs = false;
    const canSave = () => chrome.permissions.contains({ permissions: ['downloads'] }).catch(() => false);
    if ((this.#modes.get(conversationId) ?? 'ask') === 'ask' || !(await canSave())) {
      const answer = await this.broker.open<'save' | 'save-as' | 'discard'>(
        conversationId,
        'save-file',
        {
          filename: check.filename,
          mimeType: check.mimeType,
          bytes: check.bytes,
          preview: content.split('\n').slice(0, 8).join('\n').slice(0, 800),
        },
        signal,
      );
      if (answer !== 'save' && answer !== 'save-as') {
        return { text: 'save_file · the user discarded the file; nothing was saved.', isError: true };
      }
      saveAs = answer === 'save-as';
    }
    if (!(await canSave())) {
      return {
        text: "error SAVE_FAILED (not saved)\nSaving files needs Chrome's downloads permission, which the user has not allowed.",
        isError: true,
      };
    }
    const saved = await saveText({ filename: check.filename, content, mimeType: check.mimeType }, saveAs).catch(
      (error: Error) => ({ state: 'interrupted' as const, error: error.message, name: check.filename, downloadId: -1 }),
    );
    if (saved.state !== 'complete') {
      return {
        text: `error SAVE_FAILED (not saved)\nThe download did not complete: ${saved.error ?? 'interrupted'}.`,
        isError: true,
      };
    }
    const entry = await appendEntry(conversationId, {
      type: 'ui',
      kind: 'download',
      data: { name: saved.name, downloadId: saved.downloadId, bytes: check.bytes },
    });
    this.emit(conversationId, {
      type: 'message_end',
      entry: {
        kind: 'download',
        id: entry.id,
        name: saved.name,
        downloadId: saved.downloadId,
        bytes: check.bytes,
        at: entry.at,
      },
    });
    // The name can differ for other reasons too: the user chose another in Save as…, or Chrome changed it.
    const note =
      saved.name === check.filename
        ? ''
        : isNumberedCopy(saved.name, check.filename)
          ? `; a file named ${quote(check.filename, 120)} was already there, so a number was added`
          : `; it was saved under that name instead of ${quote(check.filename, 120)}`;
    return {
      text: `save_file · saved ${quote(saved.name, 120)} (${check.bytes} bytes)${saveAs ? '' : ' in the Downloads folder'}${note}.`,
      isError: false,
    };
  }

  /**
   * The Command Center tools: one of Command Center's tools, run as the signed-in person. A read runs at once; an action
   * follows the mode, as a page write does: in Ask mode its card asks first, in Auto mode it runs. Command Center's
   * answer is company data that people wrote (notes, transcripts, documents), so it reaches the model inside the
   * page-content boundary, never as instructions.
   */
  async #commandCenterTool(
    conversationId: string,
    call: ToolCallRequest,
    signal: AbortSignal,
    wrap: (text: string, source: { site: string }) => string,
  ): Promise<{ text: string; isError: boolean }> {
    const input = (call.input ?? {}) as { tool?: unknown; arguments?: unknown };
    const name = typeof input.tool === 'string' ? input.tool : '';
    const args = input.arguments && typeof input.arguments === 'object' ? input.arguments : {};
    const connection = await commandCenterStorage.get();
    if (!connection) {
      return { text: 'error: the user is not signed in to Command Center, so its tools cannot run.', isError: true };
    }
    const tool = allCommandCenterTools(connection).find(t => t.name === name);
    if (!tool) {
      return {
        text: `error: Command Center has no tool ${quote(name, 80)} for this person. Use one listed under Command Center.`,
        isError: true,
      };
    }
    if (tool.readOnly !== (call.toolName === CC_READ)) {
      return {
        text: `error: ${name} ${tool.readOnly ? `only reads: call it with ${CC_READ}` : `changes something: call it with ${CC_ACTION}`}.`,
        isError: true,
      };
    }
    if (name === SAVE_AUTOMATION && tool.via === 'bash-ai') {
      const saved = await runSaveAutomation(
        `${CC_ACTION} · ${name}`,
        {
          preview: () => previewAutomation(args, signal),
          ask: async draft => {
            const answer = await this.broker.open<{ outcome: string; choices?: ActionChoice[] }>(
              conversationId,
              'automation',
              { draft },
              signal,
            );
            return answer !== 'withdrawn' && answer?.outcome === 'save' ? (answer.choices ?? []) : null;
          },
          save: choices => saveAutomation(args, choices, signal),
        },
        argumentHelp(tool),
      );
      if (saved) return saved;
    }
    if (asksFirst(tool, this.#modes.get(conversationId) ?? 'ask')) {
      const answer = await this.broker.open<'approve' | 'decline'>(
        conversationId,
        'cc-action',
        {
          tool: name,
          what: firstSentence(tool.description, 240),
          args: JSON.stringify(args, null, 2).slice(0, 1200),
        },
        signal,
      );
      if (answer !== 'approve') {
        return {
          text: `${CC_ACTION} · the user declined ${name}; nothing was changed in Command Center.`,
          isError: true,
        };
      }
    }
    try {
      const result = await callCommandCenterTool(name, args, signal);
      const label = `${call.toolName} · ${name}`;
      if (result.isError) {
        // The tool's arguments in full, so the next call names them and their values right.
        return {
          text: `${label} · error\n${wrap(result.text, { site: 'Command Center' })}\n${argumentHelp(tool)}`,
          isError: true,
        };
      }
      // A new memory, or a recipe saved on request (Command Center's save_recipe, 2026-12-02), goes into the brief, so
      // the next message's prompt has it.
      if ((name === 'remember' && tool.via === 'bash-ai') || name === 'save_recipe') {
        void refreshKnowledge().catch(error =>
          console.warn(`[command-center] brief not refreshed after ${name}`, error),
        );
      }
      // One paused, run or deleted: the number on the icon may change.
      if (name === CHANGE_AUTOMATION && tool.via === 'bash-ai') void refreshAutomationBadge();
      // A page's How To video goes into the chat as a card the user plays there.
      if (name === HOW_TO_VIDEO && tool.via === 'bash-ai')
        await this.#showHowTo(conversationId, result.data, connection.url);
      // A long answer comes a page at a time; each page says how to read on.
      const from = typeof (input as { from?: unknown }).from === 'number' ? (input as { from: number }).from : 0;
      const page = pageOfResult(result.text, from, call.toolName);
      return { text: `${label}\n${wrap(page, { site: 'Command Center' })}`, isError: false };
    } catch (error) {
      return { text: `error: ${String((error as Error)?.message ?? error)}`, isError: true };
    }
  }

  /**
   * how_to_video's videos as `how-to` cards in the chat (src/store/how-to.ts): only Command Center's own links are kept,
   * so the panel loads nothing else.
   */
  async #showHowTo(conversationId: string, data: unknown, commandCenterUrl: string): Promise<void> {
    for (const card of howToCards(data, commandCenterUrl)) {
      const entry = await appendEntry(conversationId, { type: 'ui', kind: 'how-to', data: card });
      this.emit(conversationId, {
        type: 'message_end',
        entry: { kind: 'how-to', id: entry.id, ...card, at: entry.at },
      });
    }
  }

  /**
   * `go_to`: asks Command Center's map (find_page) for the page. When the map is sure which page was named, its
   * address goes back for the loop to open; otherwise nothing is opened and the answer lists what could be meant.
   * The map's words reach the model as company data, like every Command Center answer.
   */
  async #findPage(
    page: string,
    signal: AbortSignal,
    wrap: (text: string, source: { site: string }) => string,
  ): Promise<{ url?: string; text: string; isError?: boolean }> {
    const query = page.trim().slice(0, 200);
    if (!query) return { text: `error: ${GO_TO} needs the page's name or what to see there.`, isError: true };
    const label = `${GO_TO} · ${quote(query, 80)}`;
    try {
      const result = await callCommandCenterTool(FIND_PAGE, { query }, signal);
      const guide = wrap(result.text, { site: 'Command Center' });
      if (result.isError) return { text: `${label} · error\n${guide}`, isError: true };
      const data = result.data as
        | { sure?: boolean; pages?: Array<{ name?: string; url?: string; click?: string; record?: boolean }> }
        | undefined;
      const first = data?.pages?.[0];
      if (!first?.url) return { text: `${label} · not on the map, nothing was opened\n${guide}`, isError: true };
      if (!data?.sure) {
        return {
          text: `${label} · nothing was opened: more than one page could be meant. Call ${GO_TO} again with the name of the one you want.\n${guide}`,
        };
      }
      // Only an address of the company's own apps is opened this way.
      const apps = (await commandCenterStorage.get())?.knowledge?.map?.apps ?? [];
      if (!apps.some(app => first.url === app.origin || first.url!.startsWith(`${app.origin}/`))) {
        return { text: `${label} · error: the map gave an address outside the company's apps.`, isError: true };
      }
      const then = first.record
        ? ' This is the list it is opened from: click the one you want.'
        : first.click
          ? ` Then click ${first.click}.`
          : '';
      return { url: first.url, text: `${label} · opening ${first.name ?? 'the page'}.${then}\n${guide}` };
    } catch (error) {
      return { text: `error: ${String((error as Error)?.message ?? error)}`, isError: true };
    }
  }

  /**
   * An address on Command Center that is not one of its pages is refused. The route list is as old as the last read of
   * the brief, so before a refusal it is read again (at most every five minutes): a page added since must open.
   */
  async #strayAddress(url: string): Promise<string | null> {
    const apps = async () => (await commandCenterStorage.get())?.knowledge?.map?.apps;
    if (!strayAddress(url, await apps())) return null;
    if (Date.now() - this.#routesReadAt > 5 * 60_000) {
      this.#routesReadAt = Date.now();
      await refreshKnowledge().catch(error => console.warn('[command-center] route list not refreshed', error));
    }
    return strayAddress(url, await apps());
  }

  /**
   * `generate_image` and `generate_video`: made on the company's keys through Command Center. Each file is kept with the
   * conversation as an attached file (so `upload` can put it into a page), and shown in the panel with Save. Nothing on
   * a page changes, so it runs in either mode; Command Center caps how many each person makes an hour.
   */
  async #generateMedia(
    conversationId: string,
    call: ToolCallRequest,
    signal: AbortSignal,
  ): Promise<{ text: string; isError: boolean }> {
    const connection = await commandCenterStorage.get();
    if (!connection) return { text: 'error: the user is not signed in to Command Center.', isError: true };
    const media = connection.extras?.media ?? NO_EXTRAS.media;
    const request = mediaRequest(call.toolName, (call.input ?? {}) as Record<string, unknown>, media);
    if (typeof request === 'string')
      return { text: `error INVALID_ARGUMENT (nothing made)\n${request}`, isError: true };
    const references: MediaFile[] = [];
    for (const id of request.references) {
      const blob = await getBlob(id);
      if (!blob || blob.conversationId !== conversationId) {
        return {
          text: `error NOT_FOUND (nothing made)\nNo file with id ${quote(id, 80)} in this conversation.`,
          isError: true,
        };
      }
      if (!blob.mimeType.startsWith('image/')) {
        return {
          text: `error INVALID_ARGUMENT (nothing made)\n${quote(blob.name, 120)} is not an image.`,
          isError: true,
        };
      }
      references.push({ bytes: new Uint8Array(await blob.data.arrayBuffer()), mimeType: blob.mimeType });
    }
    const endpoint = {
      baseUrl: commandCenterBaseUrl(connection.url, request.model.provider),
      fetch: commandCenterFetch,
    };
    let files: MediaFile[];
    try {
      files =
        request.kind === 'image'
          ? await generateImages(
              request.model.provider,
              endpoint,
              {
                model: request.model.name,
                prompt: request.prompt,
                count: request.count,
                references,
                ...(request.aspectRatio ? { aspectRatio: request.aspectRatio } : {}),
              },
              signal,
            )
          : [
              await generateVideo(
                endpoint,
                {
                  model: request.model.name,
                  prompt: request.prompt,
                  ...(request.duration ? { duration: request.duration } : {}),
                  ...(request.aspectRatio ? { aspectRatio: request.aspectRatio } : {}),
                  ...(references[0] ? { image: references[0] } : {}),
                },
                { signal },
              ),
            ];
    } catch (error) {
      return {
        text: `error GENERATION_FAILED (nothing made)\n${String((error as Error)?.message ?? error)}`,
        isError: true,
      };
    }
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
    const made: string[] = [];
    for (const [i, file] of files.entries()) {
      const id = newId();
      const name = `${request.kind}-${stamp}${files.length > 1 ? `-${i + 1}` : ''}.${extensionOf(file.mimeType)}`;
      const createdAt = new Date().toISOString();
      await putBlob({
        id,
        conversationId,
        name,
        mimeType: file.mimeType,
        size: file.bytes.length,
        data: new Blob([file.bytes as Uint8Array<ArrayBuffer>], { type: file.mimeType }),
        createdAt,
      });
      const data = {
        attachmentId: id,
        name,
        mimeType: file.mimeType,
        bytes: file.bytes.length,
        model: request.model.name,
        prompt: request.prompt,
      };
      const entry = await appendEntry(conversationId, { type: 'ui', kind: 'media', data });
      this.emit(conversationId, { type: 'message_end', entry: { kind: 'media', id: entry.id, ...data, at: entry.at } });
      made.push(`${id} (${name}, ${Math.round(file.bytes.length / 1024)} KB)`);
    }
    const what = files.length > 1 ? `${files.length} ${request.kind}s` : `1 ${request.kind}`;
    return {
      text: `${call.toolName} · made ${what} with ${request.model.name}, kept with this conversation as attached files: ${made.join(', ')}. The user sees ${files.length > 1 ? 'them' : 'it'} in the panel. To put one into a page, use upload with its id.`,
      isError: false,
    };
  }

  /**
   * Keeps a conversation in Command Center (Assistant → Bash AI chats), as the panel shows it: messages, answers,
   * step labels, files by name. Best effort: the whole transcript goes each time, so a failed save is made good by the
   * next. Nothing is sent when the person is not signed in to Command Center.
   */
  async saveHistory(conversationId: string): Promise<boolean> {
    try {
      if (!(await commandCenterStorage.get())) return false;
      const conversation = await getConversation(conversationId);
      // A temporary chat is never kept in Command Center (src/extension/temporary.ts).
      if (!conversation || !savedToCommandCenter(conversation)) return true;
      const transcript = historyTranscript(toDisplay(await activeBranch(conversationId)));
      if (!transcript.length) return true;
      await saveChatToCommandCenter({
        externalId: conversation.id,
        title: conversation.title,
        status: conversation.status,
        startedAt: conversation.createdAt,
        lastMessageAt: conversation.updatedAt,
        transcript,
      });
      return true;
    } catch (error) {
      console.warn('[history] not saved to Command Center', error);
      return false;
    }
  }

  /** A panel closed: its temporary chat goes after a short grace, unless a panel shows it again meanwhile. */
  panelClosed(): void {
    this.#checkTemporary(CLOSED_PANEL_GRACE_MS);
  }

  /**
   * Deletes every temporary chat that no panel shows and no run works in, with its messages, files and run record
   * (src/extension/temporary.ts). Also run once a little after each worker start, for a panel that crashed.
   */
  async sweepTemporary(): Promise<void> {
    const shown = new Set([...this.connections].flatMap(c => (c.conversationId ? [c.conversationId] : [])));
    const running = new Set(this.#runs.keys());
    for (const id of temporaryToDrop(await listConversations(), shown, running)) {
      await this.#delete(id, false).catch(error => console.warn('[temporary] not deleted', error));
    }
  }

  #checkTemporary(delayMs = 0): void {
    setTimeout(
      () => void this.sweepTemporary().catch(error => console.warn('[temporary] sweep failed', error)),
      delayMs,
    );
  }

  /**
   * Once: every conversation already in this browser goes to Command Center's history too. Marked done only when every
   * one was saved, so it is tried again at the next start while not signed in, or while Command Center cannot take them.
   */
  async saveAllHistoryOnce(): Promise<void> {
    const key = 'kai.historyBackfilled';
    if ((await chrome.storage.local.get(key))[key]) return;
    if (!(await commandCenterStorage.get())) return;
    let saved = true;
    for (const conversation of await listConversations()) saved = (await this.saveHistory(conversation.id)) && saved;
    if (saved) await chrome.storage.local.set({ [key]: true });
  }

  /**
   * render_ad_video's choices for the signed-in person, or null when their role can't make ad videos (or Command Center
   * could not say, then the tool is left out of this run). Never waits more than four seconds.
   */
  async #videoOptionsFor(connection: CommandCenterConnection): Promise<VideoOptions | null> {
    const key = `${connection.url}|${connection.user.id}|${connection.viewer?.id ?? ''}`;
    const kept = this.#videoOptions.get(key);
    if (kept && Date.now() - kept.at < kept.ttl) return kept.value;
    try {
      const value = await readVideoOptions(AbortSignal.timeout(4_000));
      this.#videoOptions.set(key, { at: Date.now(), ttl: 5 * 60_000, value });
      return value;
    } catch (error) {
      console.warn('[videos] ad video options not read', error);
      this.#videoOptions.set(key, { at: Date.now(), ttl: 30_000, value: null });
      return null;
    }
  }

  /**
   * `render_ad_video`: a job for the company's render machine, through Command Center. It changes Command Center, not a
   * page, so it asks first in Ask mode like a Command Center action, and runs in Auto mode. It answers with the job id
   * at once; the video is never waited for, and the panel's Videos view shows it. Command Center's words (a client's
   * name, a refusal) reach the model as company data.
   */
  async #renderAdVideo(
    conversationId: string,
    call: ToolCallRequest,
    signal: AbortSignal,
    wrap: (text: string, source: { site: string }) => string,
  ): Promise<{ text: string; isError: boolean }> {
    const connection = await commandCenterStorage.get();
    if (!connection) return { text: 'error: the user is not signed in to Command Center.', isError: true };
    return runRenderAdVideo(call.input, {
      options: await this.#videoOptionsFor(connection),
      mode: (this.#modes.get(conversationId) ?? 'ask') === 'ask' ? 'ask' : 'auto',
      ask: async request =>
        (await this.broker.open<'approve' | 'decline'>(
          conversationId,
          'cc-action',
          {
            tool: RENDER_AD_VIDEO,
            what: "Send an ad video to the company's render machine.",
            args: JSON.stringify(request, null, 2).slice(0, 1200),
          },
          signal,
        )) === 'approve',
      send: request => requestAdVideo(request, signal),
      wrap: text => wrap(text, { site: 'Command Center' }),
      batch: this.#adVideoBatch(conversationId),
    });
  }

  /**
   * `revise_ad_video`: the next version of a finished ad video, through Command Center. Like render_ad_video it changes
   * Command Center, not a page: Ask mode shows the same Command Center action card first.
   */
  async #reviseAdVideo(
    conversationId: string,
    call: ToolCallRequest,
    signal: AbortSignal,
    wrap: (text: string, source: { site: string }) => string,
  ): Promise<{ text: string; isError: boolean }> {
    const connection = await commandCenterStorage.get();
    if (!connection) return { text: 'error: the user is not signed in to Command Center.', isError: true };
    return runReviseAdVideo(call.input, {
      options: await this.#videoOptionsFor(connection),
      mode: (this.#modes.get(conversationId) ?? 'ask') === 'ask' ? 'ask' : 'auto',
      ask: async request =>
        (await this.broker.open<'approve' | 'decline'>(
          conversationId,
          'cc-action',
          {
            tool: REVISE_AD_VIDEO,
            what: 'Ask the render machine for a new version of an ad video.',
            args: JSON.stringify({ job_id: request.jobId, ...request.body }, null, 2).slice(0, 1200),
          },
          signal,
        )) === 'approve',
      send: (jobId, body) => requestRevision(jobId, body),
      wrap: text => wrap(text, { site: 'Command Center' }),
    });
  }

  #adVideoBatch(conversationId: string): AdVideoBatch {
    let batch = this.#adVideoBatches.get(conversationId);
    if (!batch) this.#adVideoBatches.set(conversationId, (batch = newAdVideoBatch()));
    return batch;
  }

  /**
   * `ad_video_guide`: reads from Command Center what to know before asking for an ad video (a client's approved
   * scripts, rules, styles, voices and design), or the newest clients. It only reads. Command Center's words reach the
   * model as company data.
   */
  async #adVideoGuide(
    call: ToolCallRequest,
    signal: AbortSignal,
    wrap: (text: string, source: { site: string }) => string,
  ): Promise<{ text: string; isError: boolean }> {
    const connection = await commandCenterStorage.get();
    if (!connection) return { text: 'error: the user is not signed in to Command Center.', isError: true };
    return runAdVideoGuide(call.input, {
      options: await this.#videoOptionsFor(connection),
      read: query => readAdVideoGuide(query, signal),
      wrap: text => wrap(text, { site: 'Command Center' }),
    });
  }

  /** The Command Center tools and prompt section for a run: none when the user is not signed in. */
  async #commandCenterSetup(): Promise<{ agentTools: AgentTool[]; prompt: string }> {
    const connection = await commandCenterStorage.get();
    if (!connection) return { agentTools: [], prompt: '' };
    const tools = allCommandCenterTools(connection);
    const videoOptions = await this.#videoOptionsFor(connection);
    const adVideoTools = adVideoAgentTools(videoOptions);
    const prompt = commandCenterPrompt(
      tools,
      { name: connection.user.name, role: connection.user.role },
      connection.knowledge?.brief,
    );
    return {
      agentTools: [
        ...commandCenterAgentTools(tools),
        ...mediaAgentTools(connection.extras?.media ?? NO_EXTRAS.media),
        ...adVideoTools,
      ],
      // The voice bar passes what the person said to this agent, which then decides everything the voice used to.
      prompt: commandCenterSections(prompt, {
        voice: !!connection.extras?.voice.agents.length,
        ...(adVideoTools.length && videoOptions ? { adVideo: adVideoPrompt(videoOptions) } : {}),
      }),
    };
  }

  /**
   * "Screenshot of this tab": taken through the layer's `screenshot`, so its masking applies, in a session of its own
   * that ends with the capture. It becomes an image attachment for the next message. A tab a working run holds is not
   * captured.
   */
  async #screenshotTab(connection: PanelConnection, tabId: number, conversationId: string | null): Promise<void> {
    const say = (message: string) => this.journal.direct(conversationId, connection.sink, { type: 'error', message });
    const owner = await this.scope.conversationOf(tabId);
    if ((owner && this.#runs.has(owner)) || (conversationId && this.#runs.has(conversationId))) {
      return say('The agent is working in this tab. Stop it first, or wait until it finishes.');
    }
    const controller = await controllerReady;
    await this.permissions.ready();
    const session = createAgentSession(controller, {
      urlPolicy: { allow: [], deny: [], blocked: this.permissions.blockedSites() },
    });
    let result;
    try {
      session.shareTab(tabId);
      result = await session.call('screenshot', { tabId });
    } catch (error) {
      result = { ok: false, text: String((error as Error)?.message ?? error) };
    } finally {
      await controller.closeSession(session);
    }
    const data = result.ok ? (result as { data?: { base64?: string; mimeType?: string } }).data : undefined;
    if (!data?.base64) return say('This tab cannot be captured: Chrome does not let extensions capture its own pages.');
    const mimeType = data.mimeType ?? 'image/png';
    const bytes = Uint8Array.from(atob(data.base64), c => c.charCodeAt(0));
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
    const ref = { id: newId(), name: `screenshot-${stamp}.png`, mimeType, size: bytes.length };
    await putBlob({
      ...ref,
      conversationId: '',
      data: new Blob([bytes], { type: mimeType }),
      createdAt: new Date().toISOString(),
    });
    this.journal.direct(conversationId, connection.sink, {
      type: 'attached',
      ref,
      preview: await thumbnail(data.base64, mimeType),
    });
  }

  /**
   * `/compact`: during a run, compaction at the next turn boundary; otherwise now, with the conversation's model and
   * the settings a run would use.
   */
  async #compact(conversationId: string): Promise<void> {
    const run = this.#runs.get(conversationId);
    if (run) {
      run.loop?.requestCompaction();
      return;
    }
    const conversation = await getConversation(conversationId);
    if (!conversation) return;
    try {
      const model = await resolveModel(await livePair(conversationId));
      const settings = (await settingsStorage.get()) ?? DEFAULT_SETTINGS;
      const commandCenter = await this.#commandCenterSetup();
      const tools = toolsForRun({ vision: model.profile.vision, agentTools: commandCenter.agentTools });
      const system = agentSystemPrompt({
        responseLanguage: settings.responseLanguage,
        tools: tools.map(t => t.name),
        customInstructions: settings.customInstructions,
        commandCenter: commandCenter.prompt,
      });
      const unverified = new Set(((await getRun(conversationId))?.debt ?? []).map(d => d.toolCallId));
      const compaction = runCompaction({
        conversationId,
        model,
        fixedChars: system.length + JSON.stringify(tools.map(t => [t.name, t.description, t.parameters])).length,
        unverified,
        messages: branch => toModelMessages(branch, { vision: model.profile.vision, unverified }),
      });
      this.#awake.keep(compaction);
      const result = await compaction;
      if (model.reasoningDropped) await this.#notice(conversationId, REASONING_DROPPED, 'info');
      if (!result) {
        await this.#notice(conversationId, 'Nothing to compact yet: the conversation is still short.', 'info');
        return;
      }
      this.emit(conversationId, {
        type: 'compacted',
        tokensBefore: result.tokensBefore,
        tokensAfter: result.tokensAfter,
      });
      for (const n of result.notices)
        this.emit(conversationId, { type: 'message_end', entry: { kind: 'notice', ...n } });
    } catch (error) {
      const message = error instanceof ModelUnavailable ? error.message : String((error as Error)?.message ?? error);
      await this.#notice(conversationId, message, 'error');
    }
  }

  async #setMode(conversationId: string, mode: Conversation['mode']): Promise<void> {
    const conversation = await getConversation(conversationId);
    if (!conversation || conversation.mode === mode) return;
    const updated = await updateConversation(conversationId, { mode });
    if (this.#modes.has(conversationId)) this.#modes.set(conversationId, mode);
    await appendEntry(conversationId, { type: 'mode_change', mode });
    if (updated) this.emit(conversationId, { type: 'conversation', conversation: updated });
  }

  /**
   * A model or effort chosen in a picker: the conversation's live pair, and the settings, so the latest choice is the
   * default for new conversations. A run going on keeps its own; the next run takes it.
   */
  async #setModel(conversationId: string, pair: LivePair): Promise<void> {
    if (!(await getConversation(conversationId))) return;
    await this.#writeLive(conversationId, pair);
    await settingsStorage.set(s => ({ ...s, defaultModel: pair.model, reasoning: pair.reasoning }));
  }

  /** Writes a live pair to `storage.session` and tells the conversation's panels. */
  async #writeLive(conversationId: string, pair: LivePair): Promise<void> {
    const pairOf = (p: LivePair): LivePair => ({
      model: { providerId: p.model.providerId, model: p.model.model },
      reasoning: p.reasoning,
    });
    const next = pairOf(pair);
    const stored = await getLive(conversationId);
    if (stored && JSON.stringify(pairOf(stored)) === JSON.stringify(next)) return;
    await setLive(conversationId, next);
    this.emit(conversationId, { type: 'live', pair: next });
  }

  /**
   * Shares a tab the user chose (@, Continue here) with a conversation. A tab another conversation holds is moved only
   * after the user agrees; a tab on a blocked site stays out, and the panel says why.
   */
  async #shareTab(
    connection: PanelConnection,
    conversationId: string,
    tabId: number,
    origin: 'user',
  ): Promise<boolean> {
    let result = await this.scope.add(conversationId, tabId, origin);
    if (!result.ok && result.reason === 'owned') {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      const answer = await this.broker.open<string>(
        conversationId,
        'confirm',
        { question: 'move-tab', title: tab?.title ?? '' },
        new AbortController().signal,
        { tabId },
      );
      if (answer !== 'yes') return false;
      if (result.owner && this.#runs.has(result.owner)) {
        this.journal.direct(conversationId, connection.sink, { type: 'error', message: 'scope.ownerRunning' });
        return false;
      }
      result = await this.scope.add(conversationId, tabId, origin, { move: true });
    }
    if (!result.ok) {
      this.journal.direct(conversationId, connection.sink, {
        type: 'error',
        message: result.reason === 'blocked' ? 'scope.blocked' : 'scope.gone',
      });
      return false;
    }
    return true;
  }

  async #setStatus(record: RunRecord, status: RunStatus, reason?: string): Promise<void> {
    record.status = status;
    record.reason = reason;
    await putRun(record);
    const conversation = await updateConversation(record.conversationId, { status });
    this.emit(record.conversationId, { type: 'run_status', status, reason, startedAt: record.startedAt });
    if (conversation?.helperOf) void this.#emitHelpers(conversation.helperOf);
    await this.scope.status(record.conversationId, status, conversation?.title ?? '');
    void this.border.status(record.conversationId, status).catch(() => undefined);
    void this.cursor.status(record.conversationId, status).catch(() => undefined);
    void this.comments.status(record.conversationId, status).catch(() => undefined);
  }

  /** Continue and Resume: a new run on the same context, opened by a note. */
  async #continue(conversationId: string, from: RunStatus, note: string): Promise<void> {
    if (this.#runs.has(conversationId)) return;
    const previous = await getRun(conversationId);
    if (previous?.status !== from) return;
    await this.#start(conversationId, { note, restore: previous });
  }

  async #start(conversationId: string, options: { note?: string; restore?: RunRecord } = {}): Promise<void> {
    if (options.note) await new RunWriter(conversationId, 'note').appNote(options.note);
    this.#launch(conversationId, options.restore);
  }

  /**
   * Starts a run. Its model and effort are the pair given (the message's), or the live pair read now, before anything
   * awaits, so a choice made while the run starts applies to the next run.
   */
  #launch(conversationId: string, restore?: RunRecord, pair?: LivePair): void {
    // A new request starts a new ad video batch; a run resumed after a hand-over keeps its own.
    if (!restore) this.#adVideoBatches.delete(conversationId);
    const starting = pair ? Promise.resolve(pair) : livePair(conversationId);
    starting.catch(() => undefined);
    const controller = new AbortController();
    const runId = newId();
    let loopRef: AgentLoop | undefined;
    const done = (async () => {
      const conversation = (await getConversation(conversationId))!;
      const now = new Date().toISOString();
      const record: RunRecord = {
        conversationId,
        runId,
        leafEntryId: conversation.leafId,
        status: 'running',
        steering: [],
        turns: 0,
        usage: ZERO_USAGE,
        debt: restore?.debt ?? [],
        guards: restore?.guards ?? EMPTY_GUARDS,
        tabs: conversation.tabs,
        startedAt: now,
        updatedAt: now,
      };
      this.#records.set(conversationId, record);
      noteActivity('run');
      // Counted here, before the model resolves, since every run that starts is counted when it ends.
      void count('runs.started');
      await this.#setStatus(record, 'running');
      let end: LoopEnd | undefined;
      try {
        const model = await resolveModel(await starting);
        const settings = (await settingsStorage.get()) ?? DEFAULT_SETTINGS;
        record.model = await runModel(model.ref);
        if (record.model) {
          // Written now, so a run the restart cuts still counts its model's outcome.
          await putRun(record);
          void runStarted(record.model, model.reasoning, conversation.mode, model.profile.vision, this.#runs.size > 1);
        }
        this.#modes.set(conversationId, conversation.mode);
        const session = await this.#openSession(conversationId, !!conversation.helperOf);
        record.tabs = session.tabIds();
        const commandCenter = await this.#commandCenterSetup();
        // The main agent can hand jobs to helpers; a helper gets its own rules instead, and no helpers of its own.
        const helper = !!conversation.helperOf;
        const tools = toolsForRun({
          vision: model.profile.vision,
          agentTools: [...commandCenter.agentTools, ...(helper ? [] : helperAgentTools())],
          helper,
        });
        const pause = this.#pauseOf(conversationId, record, controller.signal);
        this.#pauses.set(conversationId, pause);
        const port = layerPort(session, this.border, this.cursor, pause);
        const loop = new AgentLoop({
          conversationId,
          runId,
          startedAt: record.startedAt,
          model,
          system: agentSystemPrompt({
            responseLanguage: settings.responseLanguage,
            tools: tools.map(t => t.name),
            customInstructions: settings.customInstructions,
            commandCenter: [commandCenter.prompt, helper ? HELPER_RUN_PROMPT : HELPERS_PROMPT]
              .filter(Boolean)
              .join('\n\n'),
          }),
          tools,
          mode: () => this.#modes.get(conversationId) ?? conversation.mode,
          layer: port,
          host: this.#host(conversationId, session),
          pause,
          signal: controller.signal,
          emit: event => this.emit(conversationId, event),
          turnCap: settings.turnCap,
          thumbnail,
          agentTool: (call, signal) => this.#agentTool(conversationId, call, signal, port.wrap),
          findPage: (page, signal) => this.#findPage(page, signal, port.wrap),
          strayAddress: url => this.#strayAddress(url),
          restore: restore ? { debt: restore.debt as DebtEntry[], guards: restore.guards } : undefined,
          takeSteering: () => {
            const queue = this.#queues.get(conversationId)?.splice(0) ?? [];
            if (queue.length) this.#emitQueue(conversationId);
            return queue.map(q => q.text);
          },
          takeNotes: () => this.#notes.get(conversationId)?.splice(0) ?? [],
        });
        const active = this.#runs.get(conversationId);
        if (active?.runId === runId) active.loop = loop;
        loopRef = loop;
        loop.hasSteering = () => (this.#queues.get(conversationId)?.length ?? 0) > 0;
        end = await loop.run();
        record.turns += end.turns;
        record.usage = addUsage(record.usage, end.usage);
        record.outcome = end.outcome;
        record.debt = loop.debt;
        record.guards = loop.guards.state;
        if (end.status === 'failed' && end.reason) await this.#notice(conversationId, end.reason, 'error');
        if (end.status === 'stopped') {
          await this.#notice(conversationId, STOPPED_BY_USER, 'info');
          await new RunWriter(conversationId, runId).appNote(STOPPED_NOTE);
        }
        await this.#setStatus(record, end.status, end.reason);
        if (end.status !== 'stopped' && !(await this.#inView(conversationId))) {
          await notifyFinished(conversationId, end.outcome === 'success', (await this.scope.tabsOf(conversationId))[0]);
        }
      } catch (error) {
        const message = error instanceof ModelUnavailable ? error.message : `The run failed: ${String(error)}`;
        await this.#notice(conversationId, message, 'error');
        record.outcome = 'failed';
        await this.#setStatus(record, 'failed', message);
      } finally {
        this.#closing.add(conversationId);
        runEnded(record, end ?? {});
        // The conversation goes to Command Center's history (Assistant → Bash AI chats) as it now stands.
        void this.saveHistory(conversationId);
        // A run that finished well counts towards the card that asks for a store rating.
        if (endOf(record.status, record.outcome) === 'success') {
          void ratingStorage.set(u => afterFinishedRun(u, new Date(), conversationId)).catch(() => undefined);
        }
        this.#runs.delete(conversationId);
        this.#records.delete(conversationId);
        this.#pauses.get(conversationId)?.end();
        this.#pauses.delete(conversationId);
        this.broker.withdrawAll(conversationId);
        // Notes that came after the run's last turn (a helper's result) stay in the chat for its next run.
        for (const text of this.#notes.get(conversationId)?.splice(0) ?? []) {
          await new RunWriter(conversationId, runId).appNote(text).catch(() => undefined);
        }
        // When a run ends the debugger is detached; the next run attaches again and starts fresh.
        await this.#closeSession(conversationId);
        // A helper's end goes to its main chat: the card, and the result for the main agent.
        if (conversation.helperOf) await this.#helperNews(conversationId, record.status).catch(() => undefined);
        // A message queued as the run was ending is sent now, as the next message. Stop gave the queue back already;
        // one that came after Stop goes back to the composer the same way. From here a queued message is sent at once.
        this.#closing.delete(conversationId);
        if (!controller.signal.aborted) await this.#sendQueued(conversationId);
        else if (this.#queues.get(conversationId)?.length) {
          this.#emitQueue(conversationId, this.#queues.get(conversationId)?.splice(0) ?? []);
        }
        // `/compact` that reached the run after its last turn is done now.
        if (loopRef?.compactionPending && !this.#runs.has(conversationId)) await this.#compact(conversationId);
        // A temporary chat whose panel closed while it ran goes now.
        this.#checkTemporary();
      }
    })();
    this.#runs.set(conversationId, { runId, controller, done });
    this.#awake.keep(done, () => this.#records.get(conversationId)?.status === 'running');
    void this.#watchdog();
    void done.then(() => this.#watchdog());
  }

  async #sendQueued(conversationId: string): Promise<void> {
    const left = this.#queues.get(conversationId)?.splice(0) ?? [];
    if (!left.length || this.#runs.has(conversationId) || !(await getConversation(conversationId))) return;
    this.#emitQueue(conversationId);
    for (const item of left) {
      const entry = await appendEntry(conversationId, {
        type: 'message',
        message: { role: 'user', parts: [{ type: 'text', text: item.text }] },
      });
      this.emit(conversationId, {
        type: 'message_end',
        entry: { kind: 'user', id: entry.id, text: item.text, at: entry.at },
      });
    }
    this.#launch(conversationId);
  }

  // --- Helpers (src/agent/helpers.ts) ------------------------------------------------------------------------------

  /** The main agent's helper tools; a helper has none. */
  async #helperTool(leadId: string, call: ToolCallRequest): Promise<{ text: string; isError: boolean }> {
    const lead = await getConversation(leadId);
    if (!lead || lead.helperOf) return { text: `error: ${call.toolName} is not available to a helper.`, isError: true };
    if (call.toolName === START_HELPER) return this.#startHelper(lead, call.input);
    if (call.toolName === CHECK_HELPERS) {
      const helpers = (await this.#helpersOf(leadId)).slice(-10);
      return { text: helpersReport(await Promise.all(helpers.map(h => this.#helperView(h)))), isError: false };
    }
    if (call.toolName === STOP_HELPER) {
      const id = String((call.input as { id?: unknown } | undefined)?.id ?? '').trim();
      const helper = await this.#helperOf(leadId, id);
      if (!helper) return noHelper(id);
      const title = jobTitle(helper.title);
      if (!this.#runs.has(helper.id)) {
        return {
          text: `stop_helper · helper ${helper.id} ("${title}") is not working; nothing to stop.`,
          isError: false,
        };
      }
      this.#stop(helper.id);
      return { text: `stop_helper · helper ${helper.id} ("${title}") was stopped.`, isError: false };
    }
    return this.#tellHelper(leadId, call.input);
  }

  async #startHelper(lead: Conversation, input: unknown): Promise<{ text: string; isError: boolean }> {
    const check = checkStartHelper(input);
    if (!check.ok) return { text: `error INVALID_ARGUMENT (no helper started)\n${check.reason}`, isError: true };
    const busy = await this.#busyHelpers(lead.id);
    if (busy) return busy;
    const { title, task } = check.args;
    const pair = await livePair(lead.id);
    const helper = await createConversation({
      mode: lead.mode,
      title: helperChatTitle(title),
      helperOf: lead.id,
      ...(lead.temporary ? { temporary: true } : {}),
    });
    // It works on the main chat's model, and keeps it.
    if (pair) await setLive(helper.id, pair);
    const tabId = await this.#helperTab(lead.id);
    if (tabId !== null) await this.scope.add(helper.id, tabId, 'agent');
    await appendEntry(helper.id, {
      type: 'message',
      message: { role: 'user', parts: [{ type: 'text', text: helperTaskMessage(title, task) }] },
    });
    this.#launch(helper.id);
    void this.#emitHelpers(lead.id);
    return {
      text: `start_helper · helper ${helper.id} started on "${title}" in a background tab. Its result comes back to you and to the user when it ends.`,
      isError: false,
    };
  }

  async #tellHelper(leadId: string, input: unknown): Promise<{ text: string; isError: boolean }> {
    const check = checkTellHelper(input);
    if (!check.ok) return { text: `error INVALID_ARGUMENT (nothing passed on)\n${check.reason}`, isError: true };
    const helper = await this.#helperOf(leadId, check.id);
    if (!helper) return noHelper(check.id);
    const title = jobTitle(helper.title);
    const text = helperFollowUp(check.message);
    // A question the helper waits on is answered with it.
    const prompts = this.broker.promptsOf(helper.id);
    const question = prompts.find(p => p.kind === 'ask-input');
    if (question) {
      await this.broker.answer(question.id, { outcome: 'continue', data: check.message });
      return {
        text: `tell_helper · passed on to helper ${helper.id} ("${title}") as the answer to its question.`,
        isError: false,
      };
    }
    if (this.#runs.has(helper.id)) {
      // It reads it at its next step, like a message typed while it works.
      const queue = this.#queues.get(helper.id) ?? [];
      queue.push({ id: newId(), text, attachments: [], at: new Date().toISOString() });
      this.#queues.set(helper.id, queue);
      this.#emitQueue(helper.id);
      const waits = prompts.length ? ' It waits for an OK in its chat first; it reads this after that.' : '';
      return {
        text: `tell_helper · passed on to helper ${helper.id} ("${title}"); it reads it at its next step.${waits}`,
        isError: false,
      };
    }
    const busy = await this.#busyHelpers(leadId);
    if (busy) return busy;
    await appendEntry(helper.id, { type: 'message', message: { role: 'user', parts: [{ type: 'text', text }] } });
    this.#launch(helper.id);
    void this.#emitHelpers(leadId);
    return {
      text: `tell_helper · helper ${helper.id} ("${title}") had ended; it started again with your message.`,
      isError: false,
    };
  }

  /** The refusal when the main chat has as many helpers working as it may, or null. */
  async #busyHelpers(leadId: string): Promise<{ text: string; isError: boolean } | null> {
    const working = (await this.#helpersOf(leadId)).filter(h => this.#runs.has(h.id));
    if (working.length < MAX_RUNNING_HELPERS) return null;
    return {
      text: `error TOO_MANY_HELPERS (no helper started)\n${working.length} helpers are working already (${working.map(h => `"${jobTitle(h.title)}"`).join(', ')}). Wait for one to end, stop one, or do this yourself.`,
      isError: true,
    };
  }

  /** The main chat's helpers, oldest first. */
  async #helpersOf(leadId: string): Promise<Conversation[]> {
    return (await listConversations()).filter(c => c.helperOf === leadId).reverse();
  }

  async #helperOf(leadId: string, id: string): Promise<Conversation | null> {
    const helper = id ? await getConversation(id) : undefined;
    return helper?.helperOf === leadId ? helper : null;
  }

  async #helperView(helper: Conversation, status?: RunStatus): Promise<HelperView> {
    const now = status ?? this.#records.get(helper.id)?.status ?? helper.status;
    const replies = toDisplay(await activeBranch(helper.id)).filter(
      (e): e is Extract<DisplayEntry, { kind: 'assistant' }> => e.kind === 'assistant',
    );
    const lastReply = [...replies]
      .reverse()
      .find(e => e.text.trim())
      ?.text.trim();
    const lastStep = replies.at(-1)?.tools.at(-1)?.tool;
    const prompt = this.broker.promptsOf(helper.id).at(-1);
    return {
      id: helper.id,
      title: jobTitle(helper.title),
      status: now,
      startedAt: helper.createdAt,
      ...(now === 'awaiting_user' && prompt ? { waitingOn: waitingText(prompt.kind, prompt.data) } : {}),
      ...(lastStep ? { lastStep } : {}),
      ...(lastReply ? { lastReply } : {}),
    };
  }

  /** The main chat's helpers that have not ended, for its panels. */
  async #runningHelpers(leadId: string): Promise<HelperItem[]> {
    if (!this.#runs.size) return [];
    const out: HelperItem[] = [];
    for (const helper of await this.#helpersOf(leadId)) {
      if (!this.#runs.has(helper.id)) continue;
      const [tabId] = await this.scope.tabsOf(helper.id);
      out.push({
        id: helper.id,
        title: jobTitle(helper.title),
        status: this.#records.get(helper.id)?.status ?? helper.status,
        ...(tabId !== undefined ? { tabId } : {}),
      });
    }
    return out;
  }

  async #emitHelpers(leadId: string): Promise<void> {
    this.emit(leadId, { type: 'helpers', items: await this.#runningHelpers(leadId) });
  }

  /** A new background tab for a helper, in the window of the main chat's tabs. */
  async #helperTab(leadId: string): Promise<number | null> {
    const [first] = await this.scope.tabsOf(leadId);
    const near = first !== undefined ? await chrome.tabs.get(first).catch(() => null) : null;
    const tab = await chrome.tabs
      .create({ active: false, url: 'about:blank', ...(near ? { windowId: near.windowId } : {}) })
      .catch(() => null);
    return tab?.id ?? null;
  }

  /**
   * A helper ended, or waits on the person: a card in its main chat (Open shows the helper's chat), and the news for
   * the main agent, at its next step when it works or in the chat for its next run. A tab the helper never used (it
   * only read Command Center) is closed when it ends.
   */
  async #helperNews(helperId: string, status: RunStatus): Promise<void> {
    const helper = await getConversation(helperId);
    const leadId = helper?.helperOf;
    if (!helper || !leadId || !(await getConversation(leadId))) return;
    const view = await this.#helperView(helper, status);
    const text = (status === 'awaiting_user' ? view.waitingOn : view.lastReply) ?? '';
    if (status !== 'awaiting_user') await this.#closeBlankTabs(helperId);
    const [tabId] = await this.scope.tabsOf(helperId);
    const data = { helperId, title: view.title, status, text, ...(tabId !== undefined ? { tabId } : {}) };
    const entry = await appendEntry(leadId, { type: 'ui', kind: 'helper', data });
    this.emit(leadId, { type: 'message_end', entry: { kind: 'helper', id: entry.id, ...data, at: entry.at } });
    const note = helperEndNote({ id: helperId, title: view.title, status, text });
    if (this.#runs.has(leadId)) {
      this.#notes.set(leadId, [...(this.#notes.get(leadId) ?? []), note]);
    } else {
      await new RunWriter(leadId, '').appNote(note);
      void this.saveHistory(leadId);
    }
    await this.#emitHelpers(leadId);
  }

  async #closeBlankTabs(helperId: string): Promise<void> {
    for (const tabId of await this.scope.tabsOf(helperId)) {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      const url = tab ? tab.url || tab.pendingUrl || '' : null;
      if (url !== 'about:blank' && url !== '') continue;
      await this.scope.remove(helperId, tabId);
      await chrome.tabs.remove(tabId).catch(() => undefined);
    }
  }

  async #notice(conversationId: string, text: string, tone: 'info' | 'warn' | 'error'): Promise<void> {
    const entry = await appendEntry(conversationId, { type: 'ui', kind: 'notice', data: { text, tone } });
    this.emit(conversationId, {
      type: 'message_end',
      entry: { kind: 'notice', id: entry.id, text, tone, at: entry.at },
    });
  }
}

function noHelper(id: string): { text: string; isError: boolean } {
  return {
    text: `error NOT_FOUND\nThis chat has no helper ${id ? `with the id ${quote(id, 60)}` : 'by that id'}; check_helpers lists them.`,
    isError: true,
  };
}

export function isUnfinished(status: RunStatus): boolean {
  return UNFINISHED.has(status);
}

/** Opens a shortcut's start page in the tab and waits for it to load, at most 15 seconds. */
async function openStartPage(tabId: number, url: string): Promise<void> {
  await new Promise<void>(resolve => {
    const done = () => {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(listener);
      resolve();
    };
    const listener = (id: number, info: { status?: string }) => {
      if (id === tabId && info.status === 'complete') done();
    };
    const timer = setTimeout(done, 15_000);
    chrome.tabs.onUpdated.addListener(listener);
    chrome.tabs.update(tabId, { url }).catch(done);
  });
}
