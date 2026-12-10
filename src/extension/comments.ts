// Page comments in the worker (Aaron 2026-12-08: "a Markup clone … inside Bash AI"). The worker is the only part that
// talks to Command Center about a page's comments, so the page's layer (src/ui/comment-layer.ts, put into a tab from
// here) and the side panel's Comments view stay thin:
//
// - It keeps the short list of pages that have an open comment (`commentPagesStorage`) and puts the layer into a tab
//   only when the tab is on one of them, or when the person pressed Add comment there. A page's comments are asked
//   for only then, so the addresses a person browses never reach Command Center.
// - Every change made on the page (a new comment, a reply, done, an edit) goes through here, and every tab showing
//   the same page gets the new list.
// - While a run of the agent works in a tab the layer is hidden there: a pin must never take the agent's click, and
//   the model's view of the page must not hold the pins.
// - A comment's own picture is taken here when the comment is made (`shoot`): the part of the screen the comment is
//   on, cut from a capture of the tab, with the boxes the layer names (card numbers, codes) painted over. It is kept
//   in Command Center with the comment, and shown under it in the checklist and in the thread on the page.
// - A share link's pictures are taken here (`capture`): each screen of a page with the shared pins on it, and only
//   when the person makes a link.
// - Who a comment is for (Aaron 2026-12-09: "it should also be assigned to other people, to other staff members"):
//   the layer asks here for the team (`people`, read only when the person writes or opens a thread) and sends the
//   pick with the new comment or from the thread (`assign`); Command Center tells the teammate on Discord. The last
//   pick is remembered (`commentsForStorage`), so a run of comments for one person needs it picked once.
import { DEFAULT_SETTINGS, settingsStorage } from '@src/store/settings';
import { setLanguage, t } from '@src/ui/i18n';
import {
  COMMENT_PAGES_MS,
  commentPagesStorage,
  commentPinsStorage,
  commentTabsStorage,
  commentsForStorage,
  createComment,
  pageKeyOf,
  readCommentPages,
  readCommentPeople,
  readCommentPicture,
  readPageComments,
  removeComment,
  replyToComment,
  saveCommentPicture,
  sendComments,
  updateComment,
} from '@src/store/page-comments';
import { cropPlan } from '@src/store/pin-anchor';
import type {
  CommentPerson,
  CommentTab,
  CommentTabs,
  CommentsPageMessage,
  CommentsRefusal,
  CommentsRequest,
  CommentsTabCommand,
  PageComment,
  SharePicture,
} from '@src/store/page-comments';
import type { Box } from '@src/store/pin-anchor';
import type { RunStatus } from '@src/store/types';
import type { LayerLabels } from '@src/ui/comment-layer';

export interface CommentPorts {
  /** The conversation a tab belongs to, if any. */
  conversationOf(tabId: number): Promise<string | null>;
  /** A conversation's tabs. */
  tabsOf(conversationId: string): Promise<number[]>;
}

/** A refusal the panel says in the person's own language. */
export class CommentsRefused extends Error {
  constructor(readonly code: CommentsRefusal) {
    super(code);
  }
}

/** After Command Center could not be read, it is not asked again for this long. */
const RETRY_MS = 60_000;
/** A tab the person comes back to is read again, but not more often than this. */
const REVISIT_MS = 20_000;
/** Chrome allows two captures of the visible tab a second. */
const CAPTURE_GAP_MS = 600;
/** A share's pictures: this many at most for one page and in all, each at most this wide and this heavy. */
export const PICTURES_PER_PAGE = 12;
export const PICTURES_IN_ALL = 24;
const PICTURE_WIDTH = 1_600;
const PICTURE_BYTES = 1_400_000;
/** A comment's own picture (a part of one screen): at most this wide and this heavy. */
const SHOT_WIDTH = 1_280;
const SHOT_BYTES = 500_000;
/** A picture just taken waits this long for its comment; a picture read for a thread is kept this long, this many. */
const SHOT_KEPT_MS = 3 * 60_000;
const PICTURE_KEPT_MS = 10 * 60_000;
const PICTURES_KEPT = 24;
/** The team for "For", read again after this long. */
const PEOPLE_MS = 10 * 60_000;

/** A picture as the worker holds it. */
interface Picture {
  dataUrl: string;
  width: number;
  height: number;
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** The order the pages of a share are photographed in: the page the person is on first, then as they were picked. */
export function capturePlan<C extends { pageKey: string }>(picked: C[], currentKey: string | null): C[][] {
  const groups = new Map<string, C[]>();
  for (const comment of picked) groups.set(comment.pageKey, [...(groups.get(comment.pageKey) ?? []), comment]);
  return [...groups.entries()]
    .sort(([a], [b]) => Number(b === currentKey) - Number(a === currentKey))
    .map(([, group]) => group);
}

/** A tab's entry after it moved to `url`: picking and what was not found belong to the page they were on. */
export function tabAfterMove(before: CommentTab | null, url: string, newDocument: boolean): CommentTab | null {
  const pageKey = pageKeyOf(url);
  if (!pageKey) return null;
  const same = before?.pageKey === pageKey;
  return {
    url,
    pageKey,
    picking: Boolean(before?.picking) && same && !newDocument,
    missing: same && !newDocument ? (before?.missing ?? []) : [],
    moved: same && !newDocument ? (before?.moved ?? []) : [],
  };
}

export class PageComments {
  /** Conversations whose run is working now. */
  #running = new Set<string>();
  /** One read of the page list at a time, and when the last one failed. */
  #reading: Promise<Record<string, number>> | null = null;
  #failedAt = 0;
  /** Writes to the per-tab record, one after another: two at once would lose one. */
  #writing: Promise<void> = Promise.resolve();
  /** A tab sent to a comment's page from the checklist: that page's comments are read whatever the list says. */
  #asked = new Map<number, string>();
  #visited = new Map<number, number>();
  #labels: { language: string; labels: LayerLabels } | null = null;
  /** When the visible tab was last captured: Chrome allows two a second. */
  #captured = 0;
  /** Pictures taken for a comment being written, by token, until the comment is made. */
  #shots = new Map<string, Picture & { tabId: number; at: number }>();
  /** Comments' pictures read for a thread on a page. */
  #pictures = new Map<string, { dataUrl: string | null; at: number }>();
  /** The team a comment can be for, and when it was read. */
  #people: { at: number; list: CommentPerson[] } | null = null;

  constructor(private readonly ports: CommentPorts) {}

  /* ── The record of each tab ──────────────────────────────────────── */

  #write(change: (state: CommentTabs) => CommentTabs): Promise<void> {
    this.#writing = this.#writing.then(() => commentTabsStorage.set(change)).catch(() => undefined);
    return this.#writing;
  }

  async #tab(tabId: number): Promise<CommentTab | null> {
    await this.#writing;
    return (await commentTabsStorage.get()).tabs[String(tabId)] ?? null;
  }

  #setTab(tabId: number, change: (before: CommentTab | null) => CommentTab | null): Promise<void> {
    return this.#write(state => {
      const tabs = { ...state.tabs };
      const next = change(tabs[String(tabId)] ?? null);
      if (next) tabs[String(tabId)] = next;
      else delete tabs[String(tabId)];
      return { ...state, tabs };
    });
  }

  /** A comment changed: every open Comments view reads again. */
  #tick(): Promise<void> {
    return this.#write(state => ({ ...state, tick: state.tick + 1 }));
  }

  /* ── Command Center ──────────────────────────────────────────────── */

  /** The pages with an open comment. A list Command Center could not give keeps the one there was. */
  async #pages(fresh = false): Promise<Record<string, number>> {
    const stored = await commentPagesStorage.get();
    const old = !stored || Date.now() - stored.at > COMMENT_PAGES_MS;
    if (!fresh && !old) return stored.pages;
    if (!fresh && Date.now() - this.#failedAt < RETRY_MS) return stored?.pages ?? {};
    this.#reading ??= readCommentPages()
      .then(
        next => {
          this.#failedAt = 0;
          return next.pages;
        },
        () => {
          this.#failedAt = Date.now();
          return stored?.pages ?? {};
        },
      )
      .finally(() => (this.#reading = null));
    return this.#reading;
  }

  /**
   * A page's comments. Asked of Command Center only for a page on the list, or one the person acted on (`whatever`):
   * a comment just made there, or a comment of the checklist they opened.
   */
  async #commentsOn(tabId: number, url: string, whatever = false): Promise<PageComment[]> {
    const key = pageKeyOf(url);
    if (!key) return [];
    if (!whatever && this.#asked.get(tabId) !== key && !(await this.#pages())[key]) return [];
    try {
      return await readPageComments(url);
    } catch {
      return [];
    }
  }

  async #layerLabels(): Promise<LayerLabels | undefined> {
    const language = ((await settingsStorage.get()) ?? DEFAULT_SETTINGS).uiLanguage;
    if (this.#labels?.language === language) return this.#labels.labels;
    try {
      await setLanguage(language);
    } catch {
      // A catalogue the worker cannot load: the layer has English of its own.
      return undefined;
    }
    const labels: LayerLabels = {
      comment: t('comments.layer.comment'),
      commentPlaceholder: t('comments.layer.commentPlaceholder'),
      reply: t('comments.layer.reply'),
      replyPlaceholder: t('comments.layer.replyPlaceholder'),
      cancel: t('comments.layer.cancel'),
      done: t('comments.layer.done'),
      reopen: t('comments.layer.reopen'),
      edit: t('comments.layer.edit'),
      save: t('comments.layer.save'),
      remove: t('comments.layer.remove'),
      removeSure: t('comments.layer.removeSure'),
      close: t('comments.layer.close'),
      picking: t('comments.layer.picking'),
      stop: t('comments.layer.stop'),
      moved: t('comments.layer.moved'),
      failed: t('comments.layer.failed'),
      rectangle: t('comments.layer.rectangle'),
      circle: t('comments.layer.circle'),
      picture: t('comments.layer.picture'),
      forWho: t('comments.layer.forWho'),
      nobody: t('comments.layer.nobody'),
      me: t('comments.layer.me'),
    };
    this.#labels = { language, labels };
    return labels;
  }

  /* ── The layer in a tab ──────────────────────────────────────────── */

  async #tell<A = { ok?: boolean }>(tabId: number, command: CommentsTabCommand): Promise<A | null> {
    try {
      return ((await chrome.tabs.sendMessage(tabId, command, { frameId: 0 })) as A | undefined) ?? null;
    } catch {
      // No layer in the tab, or the tab is gone.
      return null;
    }
  }

  async #alive(tabId: number): Promise<boolean> {
    return (await this.#tell(tabId, { type: 'kai-comments-tab', op: 'ping' }))?.ok === true;
  }

  /** Puts the layer into the tab's top frame and waits until it answers. False where Chrome lets no extension in. */
  async #ensureLayer(tabId: number): Promise<boolean> {
    if (await this.#alive(tabId)) return true;
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: ['content-scripts/comments.js'] });
    } catch {
      return false;
    }
    for (let tries = 0; tries < 20; tries++) {
      if (await this.#alive(tabId)) return true;
      await sleep(100);
    }
    return false;
  }

  async #hiddenFor(tabId: number): Promise<boolean> {
    const conversationId = await this.ports.conversationOf(tabId).catch(() => null);
    return conversationId !== null && this.#running.has(conversationId);
  }

  /** Gives a tab's layer the page's comments as they are now. */
  async #show(tabId: number, url: string, whatever = false): Promise<void> {
    const [comments, pins, labels] = await Promise.all([
      this.#commentsOn(tabId, url, whatever),
      commentPinsStorage.get(),
      this.#layerLabels(),
    ]);
    await this.#tell(tabId, { type: 'kai-comments-tab', op: 'show', comments, show: pins.show, labels });
    await this.#tell(tabId, { type: 'kai-comments-tab', op: 'hide', hidden: await this.#hiddenFor(tabId) });
  }

  /**
   * A tab is somewhere (a new document, an app's own navigation, the person came back to it): its record follows,
   * and the layer is put in when the page has comments. A layer already there gets the list again.
   */
  async sync(tabId: number, options: { newDocument?: boolean; fresh?: boolean } = {}): Promise<CommentTab | null> {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    const url = tab?.url ?? '';
    const key = pageKeyOf(url);
    if (this.#asked.get(tabId) !== key) this.#asked.delete(tabId);
    await this.#setTab(tabId, before => tabAfterMove(before, url, options.newDocument === true));
    if (!key) return null;
    this.#visited.set(tabId, Date.now());
    const pages = await this.#pages(options.fresh);
    const state = await this.#tab(tabId);
    const wanted = Boolean(pages[key]) || state?.picking === true || this.#asked.get(tabId) === key;
    if (await this.#alive(tabId)) await this.#show(tabId, url);
    // A layer that starts asks for its comments itself ('ready').
    else if (wanted) await this.#ensureLayer(tabId);
    return state;
  }

  /** Every tab on a page gets its comments again; all tabs when no page is named. */
  async #refresh(pageKey: string | null, except?: number): Promise<void> {
    await this.#writing;
    const { tabs } = await commentTabsStorage.get();
    await Promise.all(
      Object.entries(tabs)
        .filter(([id, tab]) => Number(id) !== except && (pageKey === null || tab.pageKey === pageKey))
        .map(([id, tab]) => this.#show(Number(id), tab.url)),
    );
  }

  /* ── The agent ───────────────────────────────────────────────────── */

  /** A run's status changed: the layer is out of the agent's way while it works in a tab. */
  async status(conversationId: string, status: RunStatus): Promise<void> {
    if (status === 'running') this.#running.add(conversationId);
    else this.#running.delete(conversationId);
    for (const tabId of await this.ports.tabsOf(conversationId)) {
      void this.#tell(tabId, { type: 'kai-comments-tab', op: 'hide', hidden: status === 'running' });
    }
  }

  /** Tabs joined or left a conversation. */
  async tabsChanged(added: number[], removed: number[]): Promise<void> {
    for (const tabId of added) {
      void this.#tell(tabId, { type: 'kai-comments-tab', op: 'hide', hidden: await this.#hiddenFor(tabId) });
    }
    for (const tabId of removed) void this.#tell(tabId, { type: 'kai-comments-tab', op: 'hide', hidden: false });
  }

  /** At worker start: no run works yet, and tabs closed while the worker slept are forgotten. */
  async start(): Promise<void> {
    const open = new Set((await chrome.tabs.query({})).map(tab => String(tab.id)));
    await this.#write(state => ({
      ...state,
      tabs: Object.fromEntries(Object.entries(state.tabs).filter(([id]) => open.has(id))),
    }));
    for (const id of Object.keys((await commentTabsStorage.get()).tabs)) {
      void this.#tell(Number(id), { type: 'kai-comments-tab', op: 'hide', hidden: false });
    }
  }

  closed(tabId: number): void {
    this.#asked.delete(tabId);
    this.#visited.delete(tabId);
    void this.#setTab(tabId, () => null);
  }

  /** The person came back to a tab: its comments may have changed meanwhile. */
  revisited(tabId: number): void {
    if (Date.now() - (this.#visited.get(tabId) ?? 0) < REVISIT_MS) return;
    void this.sync(tabId).catch(() => undefined);
  }

  /** The team a comment can be for. One that could not be read keeps the list there was. */
  async #team(): Promise<CommentPerson[]> {
    if (this.#people && Date.now() - this.#people.at < PEOPLE_MS) return this.#people.list;
    try {
      this.#people = { at: Date.now(), list: await readCommentPeople() };
    } catch (error) {
      if (!this.#people) throw error;
    }
    return this.#people.list;
  }

  /**
   * After Command Center made or changed a comment: when it did not take who the comment is for (a Command Center
   * from before), the comment is sent to them the old way, which tells them on Discord too.
   */
  async #sendIfIgnored(comment: PageComment, to: string | null | undefined): Promise<void> {
    if (!to || comment.assignee?.id === to) return;
    await sendComments([comment.id], to, '');
  }

  /* ── What the page's layer asks ──────────────────────────────────── */

  async fromPage(message: CommentsPageMessage, tabId: number, tabUrl: string): Promise<Record<string, unknown>> {
    if (message.op === 'ready') {
      // An app's own navigation is noticed by the layer first: the record follows it here.
      await this.#setTab(tabId, before => tabAfterMove(before, message.url, false));
      const [comments, pins, labels, state] = await Promise.all([
        this.#commentsOn(tabId, message.url),
        commentPinsStorage.get(),
        this.#layerLabels(),
        this.#tab(tabId),
      ]);
      void this.#hiddenFor(tabId).then(hidden => {
        if (hidden) void this.#tell(tabId, { type: 'kai-comments-tab', op: 'hide', hidden });
      });
      return { comments, show: pins.show, picking: state?.picking ?? false, labels };
    }
    if (message.op === 'report') {
      await this.#setTab(tabId, before =>
        before && before.pageKey === pageKeyOf(message.url)
          ? { ...before, missing: message.missing, moved: message.moved }
          : before,
      );
      return {};
    }
    if (message.op === 'picking') {
      await this.#setTab(tabId, before => (before ? { ...before, picking: message.on } : before));
      return {};
    }
    if (message.op === 'shoot') return { shot: await this.#shoot(tabId, message.region, message.masks, message.view) };
    if (message.op === 'picture') return { picture: await this.#pictureOf(message.id) };
    if (message.op === 'people') {
      const [people, last] = await Promise.all([this.#team(), commentsForStorage.get()]);
      // The last pick counts only while that teammate is still on the team.
      return { people, to: people.some(p => p.id === last.to) ? last.to : null };
    }
    let url = tabUrl;
    if (message.op === 'create') {
      url = message.pageUrl;
      const to = message.to || undefined;
      const made = await createComment({
        pageUrl: message.pageUrl,
        pageTitle: message.pageTitle,
        anchor: message.anchor,
        excerpt: message.excerpt,
        body: message.body,
        ...(to ? { to } : {}),
      });
      void commentsForStorage.set({ to: to ?? null });
      const shot = message.shot ? this.#shots.get(message.shot) : undefined;
      if (message.shot) this.#shots.delete(message.shot);
      if (shot && shot.tabId === tabId) {
        // The comment is kept whether or not its picture is.
        await saveCommentPicture(made.id, shot).catch(error =>
          console.warn('[comments] a picture was not kept', error),
        );
      }
      // The comment is kept whether or not it reached the teammate; its thread shows who it is for.
      await this.#sendIfIgnored(made, to).catch(error => console.warn('[comments] not sent to the teammate', error));
    } else if (message.op === 'reply') await replyToComment(message.id, message.body);
    else if (message.op === 'status') await updateComment(message.id, { status: message.status });
    else if (message.op === 'edit') await updateComment(message.id, { body: message.body });
    else if (message.op === 'assign') {
      await this.#sendIfIgnored(await updateComment(message.id, { to: message.to }), message.to);
    } else if (message.op === 'reanchor') {
      await updateComment(message.id, { anchor: message.anchor, excerpt: message.excerpt });
    } else {
      await removeComment(message.id);
      this.#pictures.delete(message.id);
    }
    return { comments: await this.#afterChange(tabId, url) };
  }

  /** One capture of a window's visible tab, never sooner after the last than Chrome allows. Null when it refused. */
  async #screen(windowId: number, quality: number): Promise<string | null> {
    await sleep(Math.max(0, this.#captured + CAPTURE_GAP_MS - Date.now()));
    this.#captured = Date.now();
    try {
      return await chrome.tabs.captureVisibleTab(windowId, { format: 'jpeg', quality });
    } catch (error) {
      console.warn('[comments] the screen was not captured', error);
      return null;
    }
  }

  /**
   * The picture for a comment being written: `region` of the tab as it is on screen now, with `masks` painted over.
   * Kept here under a token until the comment is made (the page never holds the picture). Null when there is none:
   * the tab is not the one on screen, a run of the agent works in it, or the browser refused the capture.
   */
  async #shoot(tabId: number, region: Box, masks: Box[], view: { w: number; h: number }): Promise<string | null> {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab?.active || (await this.#hiddenFor(tabId))) return null;
    const screen = await this.#screen(tab.windowId, 90);
    // The tab on screen must still be this one: a capture is of whatever the window shows.
    if (!screen || !(await chrome.tabs.get(tabId).catch(() => null))?.active) return null;
    const picture = await shrink(screen, { region, masks, view }, { width: SHOT_WIDTH, bytes: SHOT_BYTES });
    if (!picture) return null;
    const now = Date.now();
    for (const [token, shot] of this.#shots) if (now - shot.at > SHOT_KEPT_MS) this.#shots.delete(token);
    const token = crypto.randomUUID();
    this.#shots.set(token, { ...picture, tabId, at: now });
    return token;
  }

  /** A comment's picture as a data URL, for its thread on the page; null when it has none or it could not be read. */
  async #pictureOf(id: string): Promise<string | null> {
    const now = Date.now();
    const known = this.#pictures.get(id);
    if (known && now - known.at < PICTURE_KEPT_MS) return known.dataUrl;
    let dataUrl: string | null = null;
    try {
      const blob = await readCommentPicture(id);
      if (blob) dataUrl = toDataUrl(new Uint8Array(await blob.arrayBuffer()), blob.type);
    } catch {
      // Not read this time: asked again the next time the thread opens.
      return null;
    }
    this.#pictures.set(id, { dataUrl, at: now });
    for (const key of [...this.#pictures.keys()].slice(0, Math.max(0, this.#pictures.size - PICTURES_KEPT))) {
      this.#pictures.delete(key);
    }
    return dataUrl;
  }

  /** After a change: the page list and every view are brought up to date; answers the page's comments now. */
  async #afterChange(tabId: number, url: string): Promise<PageComment[]> {
    const [comments] = await Promise.all([this.#commentsOn(tabId, url, true), this.#pages(true)]);
    void this.#tick();
    void this.#refresh(pageKeyOf(url), tabId).catch(() => undefined);
    return comments;
  }

  /* ── What the side panel asks ────────────────────────────────────── */

  async fromPanel(request: CommentsRequest): Promise<Record<string, unknown>> {
    if (request.op === 'changed') {
      // The panel changed something itself (done, removed, sent, the eye): every page follows.
      await this.#pages(true);
      void this.#tick();
      await this.#refresh(null);
      return {};
    }
    if (request.op === 'sync') return { tab: await this.sync(request.tabId, { fresh: true }) };
    if (request.op === 'pick') return this.#pick(request.tabId, request.on);
    if (request.op === 'focus') return this.#focus(request.tabId, request.id, request.pageUrl);
    return this.#capture(request.tabId, request.comments);
  }

  async #pick(tabId: number, on: boolean): Promise<Record<string, unknown>> {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    const url = tab?.url ?? '';
    if (!pageKeyOf(url)) throw new CommentsRefused('not-a-page');
    if (on && (await this.#hiddenFor(tabId))) throw new CommentsRefused('agent-working');
    await this.#setTab(tabId, before => {
      const now = tabAfterMove(before, url, false);
      return now && { ...now, picking: on };
    });
    if (on && !(await this.#ensureLayer(tabId))) {
      await this.#setTab(tabId, before => (before ? { ...before, picking: false } : before));
      throw new CommentsRefused('not-a-page');
    }
    await this.#tell(tabId, { type: 'kai-comments-tab', op: 'pick', on });
    return {};
  }

  /** Waits until the tab has loaded the page. False when it ended somewhere else (a sign-in page) or took too long. */
  async #arrived(tabId: number, key: string, ms = 20_000): Promise<boolean> {
    const until = Date.now() + ms;
    let elsewhere = 0;
    while (Date.now() < until) {
      await sleep(250);
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (!tab) return false;
      if (tab.status !== 'complete') elsewhere = 0;
      else if (pageKeyOf(tab.url) === key) return true;
      else if (++elsewhere >= 12) return false;
    }
    return false;
  }

  /**
   * A comment of the checklist was pressed: the tab goes to the comment's page when it is somewhere else, and the pin
   * is scrolled to, opened and flashed. `found: false` when the element is not on the page as it is now.
   */
  async #focus(tabId: number, id: string, pageUrl: string): Promise<Record<string, unknown>> {
    const key = pageKeyOf(pageUrl);
    if (!key) throw new CommentsRefused('not-a-page');
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    this.#asked.set(tabId, key);
    let url = tab?.url ?? '';
    if (pageKeyOf(url) !== key) {
      await chrome.tabs.update(tabId, { url: pageUrl });
      if (!(await this.#arrived(tabId, key))) return { found: false, opened: false };
      url = (await chrome.tabs.get(tabId).catch(() => null))?.url ?? pageUrl;
      this.#asked.set(tabId, key);
    }
    if (!(await this.#ensureLayer(tabId))) throw new CommentsRefused('not-a-page');
    await this.#show(tabId, url, true);
    // A page still drawing gets a few looks before the pin counts as not there.
    for (let tries = 0; tries < 10; tries++) {
      const answer = await this.#tell(tabId, { type: 'kai-comments-tab', op: 'focus', id });
      if (answer?.ok) return { found: true, opened: true };
      await sleep(500);
    }
    return { found: false, opened: true };
  }

  /**
   * The pictures for a share link: for each page, every screen that shows one of the picked pins. The page the
   * person is on is photographed where it is (and scrolled back after); any other page opens in a window of its own
   * for the moment, so the tab and its panel stay as they are.
   */
  async #capture(
    tabId: number,
    picked: Array<Pick<PageComment, 'id' | 'pageUrl' | 'pageKey' | 'number'>>,
  ): Promise<Record<string, unknown>> {
    const home = await chrome.tabs.get(tabId).catch(() => null);
    if (!home) throw new CommentsRefused('not-a-page');
    if (await this.#hiddenFor(tabId)) throw new CommentsRefused('agent-working');
    const pictures: SharePicture[] = [];
    /** Pins that are in no picture: their element is not on the page now, or the page did not open. */
    const missing: Array<{ pageKey: string; numbers: number[] }> = [];
    for (const group of capturePlan(picked, pageKeyOf(home.url))) {
      if (pictures.length >= PICTURES_IN_ALL) {
        missing.push({ pageKey: group[0].pageKey, numbers: group.map(c => c.number) });
        continue;
      }
      const { pageKey, pageUrl } = group[0];
      const here = pageKeyOf(home.url) === pageKey;
      let target = tabId;
      let windowId = home.windowId;
      let opened: number | undefined;
      try {
        if (!here) {
          const frame = await chrome.windows.get(home.windowId).catch(() => null);
          const made = await chrome.windows.create({
            url: pageUrl,
            focused: true,
            type: 'normal',
            ...(frame?.width && frame.height ? { width: frame.width, height: frame.height } : {}),
          });
          opened = made?.id;
          const madeTab = made?.tabs?.[0]?.id;
          if (opened === undefined || madeTab === undefined) throw new Error('no window');
          target = madeTab;
          windowId = opened;
          this.#asked.set(target, pageKey);
          if (!(await this.#arrived(target, pageKey))) throw new Error('not opened');
          await sleep(800);
        }
        const url = (await chrome.tabs.get(target).catch(() => null))?.url ?? pageUrl;
        this.#asked.set(target, pageKey);
        if (!(await this.#ensureLayer(target))) throw new Error('no layer');
        await this.#show(target, url, true);
        const started = await this.#tell<{ ok?: boolean; found?: number[]; missing?: number[] }>(target, {
          type: 'kai-comments-tab',
          op: 'capture-start',
          only: group.map(c => c.id),
        });
        if (!started?.ok) throw new Error('no layer');
        const shown = new Set<number>();
        try {
          for (let taken = 0; taken < PICTURES_PER_PAGE && pictures.length < PICTURES_IN_ALL; taken++) {
            const next = await this.#tell<{
              ok?: boolean;
              numbers?: number[];
              more?: boolean;
              masks?: Box[];
              view?: { w: number; h: number };
            }>(target, { type: 'kai-comments-tab', op: 'capture-next' });
            if (!next?.ok) break;
            const numbers = (next.numbers ?? []).filter(n => !shown.has(n));
            if (numbers.length) {
              await sleep(120);
              const shot = await this.#screen(windowId, 82);
              if (!shot) throw new Error('not captured');
              // What the layer says must not be shown (card numbers, codes) is painted over.
              const picture = await shrink(shot, next.view ? { masks: next.masks ?? [], view: next.view } : undefined);
              if (picture) {
                pictures.push({ pageUrl, numbers, ...picture });
                numbers.forEach(n => shown.add(n));
              }
            }
            if (!next.more) break;
          }
        } finally {
          await this.#tell(target, { type: 'kai-comments-tab', op: 'capture-end' });
        }
        const left = group.map(c => c.number).filter(n => !shown.has(n));
        if (left.length) missing.push({ pageKey, numbers: left });
      } catch (error) {
        console.warn('[comments] a page was not photographed', error);
        missing.push({ pageKey, numbers: group.map(c => c.number) });
      } finally {
        if (opened !== undefined) {
          this.closed(target);
          await chrome.windows.remove(opened).catch(() => undefined);
        }
      }
    }
    // The person is back where they pressed the button.
    await chrome.windows.update(home.windowId, { focused: true }).catch(() => undefined);
    return { pictures, missing };
  }
}

function toDataUrl(bytes: Uint8Array, type: string): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${type};base64,${btoa(binary)}`;
}

/** What is painted over a hidden box: flat, so nothing under it can be made out. */
const MASK_COLOUR = '#1F2937';

/**
 * A capture made small enough to keep, as a JPEG: at most `limits.width` wide (a Retina capture is twice the page's
 * width) and under `limits.bytes`. With `paint`, only `region` of the screen is kept (all of it when there is none)
 * and `masks` are painted over; both are in the page's own pixels, on a screen `view` wide. Null when the worker
 * cannot draw, or the region is not in the capture.
 */
export async function shrink(
  dataUrl: string,
  paint?: { region?: Box; masks: Box[]; view: { w: number; h: number } },
  limits: { width: number; bytes: number } = { width: PICTURE_WIDTH, bytes: PICTURE_BYTES },
): Promise<Picture | null> {
  if (typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap === 'undefined') return null;
  try {
    const bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());
    const capture = { w: bitmap.width, h: bitmap.height };
    let best: Picture | null = null;
    for (const [part, quality] of [
      [1, 0.8],
      [1, 0.6],
      [0.75, 0.6],
      [0.5625, 0.5],
    ]) {
      const plan = cropPlan(
        capture,
        paint?.view ?? capture,
        Math.round(limits.width * part),
        paint?.region ?? null,
        paint?.masks ?? [],
      );
      if (!plan) break;
      const { source, width, height } = plan;
      const canvas = new OffscreenCanvas(width, height);
      const context = canvas.getContext('2d')!;
      context.drawImage(bitmap, source.x, source.y, source.w, source.h, 0, 0, width, height);
      context.fillStyle = MASK_COLOUR;
      for (const mask of plan.masks) context.fillRect(mask.x, mask.y, mask.w, mask.h);
      const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
      const bytes = new Uint8Array(await blob.arrayBuffer());
      best = { dataUrl: toDataUrl(bytes, 'image/jpeg'), width, height };
      if (bytes.length <= limits.bytes) break;
    }
    bitmap.close();
    return best;
  } catch {
    return null;
  }
}

/** The layer's and the panel's messages, and the tabs' comings and goings. Registered at worker start. */
export function listenForComments(comments: PageComments): void {
  chrome.runtime.onMessage.addListener((message: unknown, sender, reply) => {
    if (sender.id !== chrome.runtime.id) return undefined;
    const m = message as { type?: string };
    let done: Promise<Record<string, unknown>>;
    if (m?.type === 'kai-comments-page') {
      // Only a page's top frame holds the layer.
      const tabId = sender.tab?.id;
      if (tabId === undefined || sender.frameId !== 0) return undefined;
      done = comments.fromPage(message as CommentsPageMessage, tabId, sender.tab?.url ?? sender.url ?? '');
    } else if (m?.type === 'kai-comments') {
      // Only the extension's own pages (the side panel) ask this, never a script in a web page.
      if (!sender.url?.startsWith(chrome.runtime.getURL(''))) return undefined;
      done = comments.fromPanel(message as CommentsRequest);
    } else return undefined;
    done.then(
      answer => reply({ ok: true, ...answer }),
      (error: Error) =>
        reply({ ok: false, error: error.message, ...(error instanceof CommentsRefused ? { code: error.code } : {}) }),
    );
    return true;
  });
  chrome.webNavigation.onCommitted.addListener(details => {
    if (details.frameId === 0) void comments.sync(details.tabId, { newDocument: true }).catch(() => undefined);
  });
  const moved = (details: { frameId: number; tabId: number }) => {
    if (details.frameId === 0) void comments.sync(details.tabId).catch(() => undefined);
  };
  chrome.webNavigation.onHistoryStateUpdated.addListener(moved);
  chrome.webNavigation.onReferenceFragmentUpdated.addListener(moved);
  chrome.tabs.onRemoved.addListener(tabId => comments.closed(tabId));
  chrome.tabs.onActivated.addListener(({ tabId }) => comments.revisited(tabId));
  void comments.start().catch(() => undefined);
}
