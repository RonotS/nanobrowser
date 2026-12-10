// Page comments (Aaron 2026-12-08: "a Markup clone … inside Bash AI, where the user would just be able to use the
// current page and make comments on particular sections, items, or elements in what they're currently seeing. It
// gets remembered. There will also be a checklist sent to the developer"). Command Center keeps the comments
// (kinetic-command-center/src/lib/page-comments.ts, `/api/ai-browser/comments`); this file is what the worker, the
// side panel and the page's layer share: the types, the calls, and the little the browser keeps itself.
//
// - A comment is pinned to an element of the real page: its fingerprint (`PinAnchor`, ./pin-anchor) and a little of
//   its own text, so the page stays live (Aaron the same day: "I want everything to be live and also interactive").
//   It can be a drawn rectangle or circle instead of a pin, which is how a part of an embedded frame is marked.
// - A comment also keeps one small picture of the part of the page it is on, taken when it is made (Aaron that
//   evening: "under the comment section, also show the screenshot for context comparison"): what it looked like
//   then, beside the live page now. Card numbers and codes in it are painted over.
// - Every signed-in teammate who opens the page sees its pins. Which pages have open comments is a short list read
//   from Command Center (`commentPagesStorage`); a page's comments are asked for only when the person is on one of
//   those pages, so the addresses a person browses never leave the browser.
// - The checklist in the side panel (Comments on the rail): what was sent to a person, what they made or sent on, and
//   everyone's for a role that sees all, by teammate. A comment is for one teammate at a time (Aaron 2026-12-09: "how
//   will I receive the comments from Bashir or from anyone else who wants to send an issue? … it should also be
//   assigned to other people"): picked in the comment's own box on the page, changed in its thread by anyone, and the
//   teammate is told on Discord. The Comments icon on the rail gets a dot when something new was sent to the person.
// - A share link for someone outside the team: pictures of each page with the pins numbered, taken by this browser
//   when the link is made, and the comments with their own pictures.
import { CommandCenterError, commandCenterFetch, freshConnection } from './command-center';
import { createStorage } from './storage';
import type { Box, PinAnchor } from './pin-anchor';

export type { PinAnchor } from './pin-anchor';

/** One comment, as Command Center shows it to this person (its CommentView). */
export interface PageComment {
  id: string;
  pageKey: string;
  pageUrl: string;
  pageTitle: string;
  /** The pin's number on its page. */
  number: number;
  anchor: PinAnchor | null;
  /** What the pin is on, in words. */
  on: string;
  excerpt: string;
  body: string;
  status: 'open' | 'done';
  author: { id: string; name: string };
  mine: boolean;
  assignee: { id: string; name: string } | null;
  /** Who sent it to whoever has it now, and when. */
  sentBy: string | null;
  sentAt: string | null;
  /** It is sent to this person. */
  forMe: boolean;
  /** This person sent it to whoever has it now (absent from a Command Center from before). */
  sentByMe?: boolean;
  doneBy: string | null;
  doneAt: string | null;
  createdAt: string;
  updatedAt: string;
  replies: Array<{ id: string; author: { id: string; name: string }; mine: boolean; body: string; createdAt: string }>;
  canEdit: boolean;
  canRemove: boolean;
  /** Its picture of the page from when it was made: where Command Center serves it, and its size. */
  picture?: { path: string; width: number | null; height: number | null } | null;
}

/** A link that shows comments to someone outside the team (Command Center's ShareView). */
export interface CommentShare {
  id: string;
  title: string;
  /** The link's path on Command Center. */
  path: string;
  state: 'open' | 'off' | 'expired';
  comments: number;
  pictures: number;
  views: number;
  createdAt: string;
  expiresAt: string;
  by: string;
}

/**
 * Sites that name WHOSE page it is in the query, not the path: there that one part of the query is part of the
 * page. Meta's Ads Manager has one path for every ad account (`/adsmanager/manage/campaigns?act=<account>`), so
 * without `act` a comment on one client's campaigns would show on every client's. The first key the address has is
 * the one kept.
 */
const WHOSE_PAGE: Array<{ host: RegExp; keys: string[] }> = [
  { host: /(^|\.)facebook\.com$/, keys: ['act', 'business_id'] },
];

function whoseQuery(u: URL): string {
  const host = u.host.toLowerCase();
  for (const site of WHOSE_PAGE) {
    if (!site.host.test(host)) continue;
    for (const key of site.keys) {
      const value = u.searchParams.get(key)?.trim();
      if (value && /^[\w.-]{1,80}$/.test(value)) return `?${key}=${value}`;
    }
  }
  return '';
}

/**
 * The page a comment is on: host and path, without the query, so one page's comments stay together whatever filter
 * is in its address; a hash that is a route counts, and so does the part of the query that names whose page it is
 * on a site that keeps it there (`WHOSE_PAGE`). Null for what is not a web page. Command Center's `pageKeyOf` is
 * the same rule: keep them in step.
 */
export function pageKeyOf(url: string | undefined | null): string | null {
  if (!url) return null;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  const path = u.pathname.replace(/\/+$/, '') || '/';
  const route = /^#!?\//.test(u.hash) ? u.hash.replace(/\?.*$/, '').replace(/\/+$/, '') : '';
  return `${u.host.toLowerCase()}${path}${whoseQuery(u)}${route}`;
}

/* ------------------------------------------------------------------ *
 * What the browser keeps
 * ------------------------------------------------------------------ */

/** The pages with an open comment (key → how many), and when the list was read. */
export interface CommentPages {
  at: number;
  pages: Record<string, number>;
  /**
   * The open comments sent to this person: how many, and when the newest was sent to them by someone else (Command
   * Center's time). Absent from a Command Center from before.
   */
  forMe?: { open: number; latest: string | null };
}

export const commentPagesStorage = createStorage<CommentPages | null>('kai.commentPages', null, { liveUpdate: true });

/** The list of pages is read again when it is older than this. */
export const COMMENT_PAGES_MS = 5 * 60_000;

/** The newest "sent to me" the person has seen in the Comments view (Command Center's time): older ones get no dot. */
export const commentsSeenStorage = createStorage<{ forMe: string | null }>(
  'kai.commentsSeen',
  { forMe: null },
  { liveUpdate: true },
);

/** Whether something was sent to the person since they last looked at For me. */
export function newForMe(pages: CommentPages | null, seen: string | null): boolean {
  const latest = pages?.forMe?.latest;
  return Boolean(latest && pages?.forMe?.open && (!seen || latest > seen));
}

/** Who the person last made a comment for on a page: the next comment's box starts on them. Null is no one. */
export const commentsForStorage = createStorage<{ to: string | null }>('kai.commentsFor', { to: null });

/** Whether pins are drawn on pages at all (the eye in the Comments view). */
export const commentPinsStorage = createStorage<{ show: boolean }>(
  'kai.commentPins',
  { show: true },
  { liveUpdate: true },
);

/** What the worker knows of a tab's comments: for the Comments view of the panel on that tab. */
export interface CommentTab {
  url: string;
  pageKey: string | null;
  /** The person is picking an element to comment on. */
  picking: boolean;
  /** Comments whose element could not be found on the page, and ones found with less certainty. */
  missing: string[];
  moved: string[];
}

/** Per tab, kept for the session; `tick` moves whenever a comment changed, so an open view reads again. */
export interface CommentTabs {
  tabs: Record<string, CommentTab>;
  tick: number;
}

export const commentTabsStorage = createStorage<CommentTabs>(
  'kai.commentTabs',
  { tabs: {}, tick: 0 },
  { area: 'session', liveUpdate: true },
);

/* ------------------------------------------------------------------ *
 * Messages
 * ------------------------------------------------------------------ */

/** One screen of a page with the shared pins on it, for a share link. */
export interface SharePicture {
  pageUrl: string;
  /** The pin numbers that can be seen in it. */
  numbers: number[];
  /** A JPEG as a data URL. */
  dataUrl: string;
  width: number;
  height: number;
}

/**
 * Why the worker refused a request, for the panel to say in the person's language: the page is not a web page (or
 * Chrome keeps extensions out of it), or Bash AI is working in the tab.
 */
export type CommentsRefusal = 'not-a-page' | 'agent-working';

/** Side panel → worker. Answers `{ ok: true, … }` or `{ ok: false, error, code? }`. */
export type CommentsRequest =
  | { type: 'kai-comments'; op: 'pick'; tabId: number; on: boolean }
  | { type: 'kai-comments'; op: 'sync'; tabId: number }
  | { type: 'kai-comments'; op: 'focus'; tabId: number; id: string; pageUrl: string }
  | { type: 'kai-comments'; op: 'changed' }
  | {
      type: 'kai-comments';
      op: 'capture';
      tabId: number;
      comments: Array<Pick<PageComment, 'id' | 'pageUrl' | 'pageKey' | 'number'>>;
    };

/** Worker → the page's layer. */
export type CommentsTabCommand =
  | { type: 'kai-comments-tab'; op: 'ping' }
  | {
      type: 'kai-comments-tab';
      op: 'show';
      comments: PageComment[];
      show: boolean;
      /** The layer's words in the person's language; it has English of its own. */
      labels?: Record<string, string>;
    }
  | { type: 'kai-comments-tab'; op: 'pick'; on: boolean }
  | { type: 'kai-comments-tab'; op: 'hide'; hidden: boolean }
  | { type: 'kai-comments-tab'; op: 'focus'; id: string }
  | { type: 'kai-comments-tab'; op: 'capture-start'; only: string[] }
  | { type: 'kai-comments-tab'; op: 'capture-next' }
  | { type: 'kai-comments-tab'; op: 'capture-end' };

/** The page's layer → worker. */
export type CommentsPageMessage =
  | { type: 'kai-comments-page'; op: 'ready'; url: string }
  | {
      type: 'kai-comments-page';
      op: 'create';
      pageUrl: string;
      pageTitle: string;
      anchor: PinAnchor;
      excerpt: string;
      body: string;
      /** The picture taken for it a moment before (`shoot`), by its token. */
      shot?: string | null;
      /** The teammate it is for (their id); none when it is for no one. */
      to?: string | null;
    }
  /** The teammates a comment can be for, and who the last one was for. Answers `{ people, to }`. */
  | { type: 'kai-comments-page'; op: 'people' }
  /** Who a comment is for now: a teammate's id, or null for no one. */
  | { type: 'kai-comments-page'; op: 'assign'; id: string; to: string | null }
  | {
      /**
       * Take the comment's picture now: the layer has hidden itself but the mark. `region` is the part of the screen
       * to keep and `masks` the boxes in it to paint over (card numbers, codes), all in CSS pixels of a screen
       * `view` wide. Answers `{ shot }`: a token the comment is then made with, or null when no picture was taken.
       */
      type: 'kai-comments-page';
      op: 'shoot';
      region: Box;
      masks: Box[];
      view: { w: number; h: number };
    }
  /** A comment's picture, for its thread on the page. Answers `{ picture }`: a data URL, or null. */
  | { type: 'kai-comments-page'; op: 'picture'; id: string }
  | { type: 'kai-comments-page'; op: 'reply'; id: string; body: string }
  | { type: 'kai-comments-page'; op: 'status'; id: string; status: 'open' | 'done' }
  | { type: 'kai-comments-page'; op: 'edit'; id: string; body: string }
  | { type: 'kai-comments-page'; op: 'reanchor'; id: string; anchor: PinAnchor; excerpt: string }
  | { type: 'kai-comments-page'; op: 'remove'; id: string }
  | { type: 'kai-comments-page'; op: 'report'; url: string; missing: string[]; moved: string[] }
  | { type: 'kai-comments-page'; op: 'picking'; on: boolean };

/* ------------------------------------------------------------------ *
 * Command Center
 * ------------------------------------------------------------------ */

async function comments<T>(path: string, init: RequestInit = {}): Promise<T> {
  const connection = await freshConnection();
  const headers = new Headers(init.headers);
  // commandCenterFetch puts the person's token where a key already is.
  headers.set('Authorization', 'Bearer token');
  if (typeof init.body === 'string') headers.set('Content-Type', 'application/json');
  const response = await commandCenterFetch(`${connection.url}/api/ai-browser/comments${path}`, { ...init, headers });
  const body = (await response.json().catch(() => null)) as { data?: T; error?: string } | null;
  if (!response.ok || !body?.data) {
    const missing = response.status === 404 && !body?.error;
    throw new CommandCenterError(
      missing
        ? 'Command Center does not have page comments yet.'
        : (body?.error ?? `Command Center answered ${response.status}.`),
      response.status,
    );
  }
  return body.data;
}

const post = (body: unknown, method = 'POST'): RequestInit => ({ method, body: JSON.stringify(body) });

/** Every comment on one page, for its pins. */
export async function readPageComments(url: string, signal?: AbortSignal): Promise<PageComment[]> {
  return (await comments<{ comments: PageComment[] }>(`?page=${encodeURIComponent(url)}`, { signal })).comments;
}

/**
 * The checklist: what this person made, sent on, or was sent ('mine'), or everyone's for a role that sees all. A
 * Command Center from before gives under 'mine' only what they made and what was sent to them.
 */
export async function readChecklist(
  scope: 'mine' | 'all',
  signal?: AbortSignal,
): Promise<{ comments: PageComment[]; seesAll: boolean }> {
  const data = await comments<{ comments: PageComment[]; seesAll?: boolean }>(`?scope=${scope}`, { signal });
  return { comments: data.comments, seesAll: data.seesAll === true };
}

/** The pages with an open comment, kept for `COMMENT_PAGES_MS`. */
export async function readCommentPages(): Promise<CommentPages> {
  const { pages, forMe } = await comments<{
    pages: Array<{ key: string; open: number }>;
    forMe?: { open?: unknown; latest?: unknown };
  }>('/pages');
  const next: CommentPages = { at: Date.now(), pages: Object.fromEntries(pages.map(p => [p.key, p.open])) };
  if (forMe && typeof forMe.open === 'number') {
    next.forMe = { open: forMe.open, latest: typeof forMe.latest === 'string' ? forMe.latest : null };
  }
  await commentPagesStorage.set(next);
  return next;
}

/**
 * The page list when the copy kept is older than `COMMENT_PAGES_MS`, else the copy: for an open panel, whose rail dot
 * says when something was sent to the person even while they stay on one page.
 */
export async function freshCommentPages(): Promise<CommentPages | null> {
  const stored = await commentPagesStorage.get();
  if (stored && Date.now() - stored.at < COMMENT_PAGES_MS) return stored;
  return readCommentPages();
}

export async function createComment(input: {
  pageUrl: string;
  pageTitle: string;
  anchor: PinAnchor;
  excerpt: string;
  body: string;
  /** The teammate it is for: Command Center tells them on Discord. */
  to?: string;
}): Promise<PageComment> {
  return (await comments<{ comment: PageComment }>('', post(input))).comment;
}

/** A change to a comment. `to`: who it is for now (a teammate's id, told on Discord), or null for no one. */
export async function updateComment(
  id: string,
  change: { status?: 'open' | 'done'; body?: string; anchor?: PinAnchor; excerpt?: string; to?: string | null },
): Promise<PageComment> {
  return (await comments<{ comment: PageComment }>(`/${encodeURIComponent(id)}`, post(change, 'PATCH'))).comment;
}

export async function removeComment(id: string): Promise<void> {
  await comments<{ removed: boolean }>(`/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function replyToComment(id: string, body: string): Promise<PageComment> {
  return (await comments<{ comment: PageComment }>(`/${encodeURIComponent(id)}/replies`, post({ body }))).comment;
}

export interface CommentPerson {
  id: string;
  name: string;
  me: boolean;
}

/** The active team, for "Send to" and who a comment is for. */
export async function readCommentPeople(signal?: AbortSignal): Promise<CommentPerson[]> {
  return (await comments<{ people: CommentPerson[] }>('/people', { signal })).people;
}

export interface SentComments {
  comments: PageComment[];
  to: string;
  /** Whether the teammate was told on Discord, where, and why not. */
  discord: { posted: boolean; channel?: string; why?: string };
}

/** Puts comments on a teammate's checklist and tells them on Discord. */
export function sendComments(ids: string[], to: string, note: string): Promise<SentComments> {
  return comments<SentComments>('/send', post({ ids, to, note }));
}

export async function readShares(signal?: AbortSignal): Promise<CommentShare[]> {
  return (await comments<{ shares: CommentShare[] }>('/shares', { signal })).shares;
}

/** A request whose answer is not JSON (a picture's bytes). */
async function commentsRaw(path: string, init: RequestInit = {}): Promise<Response> {
  const connection = await freshConnection();
  const headers = new Headers(init.headers);
  headers.set('Authorization', 'Bearer token');
  return commandCenterFetch(`${connection.url}/api/ai-browser/comments${path}`, { ...init, headers });
}

/**
 * Keeps a comment's picture (a JPEG as a data URL) with it. A Command Center from before pictures answers 404,
 * and the comment simply has none.
 */
export async function saveCommentPicture(
  id: string,
  picture: { dataUrl: string; width: number; height: number },
): Promise<void> {
  const query = new URLSearchParams({ w: String(picture.width), h: String(picture.height) });
  const response = await commentsRaw(`/${encodeURIComponent(id)}/picture?${query}`, {
    method: 'POST',
    headers: { 'Content-Type': 'image/jpeg' },
    body: dataUrlBytes(picture.dataUrl) as unknown as BodyInit,
  });
  if (!response.ok) throw new CommandCenterError(`Command Center answered ${response.status}.`, response.status);
}

/** A comment's picture; null when it has none. */
export async function readCommentPicture(id: string, signal?: AbortSignal): Promise<Blob | null> {
  const response = await commentsRaw(`/${encodeURIComponent(id)}/picture`, { signal });
  if (!response.ok) return null;
  const blob = await response.blob();
  return blob.type.startsWith('image/') && blob.size > 0 ? blob : null;
}

/** The bytes of a `data:` URL. */
export function dataUrlBytes(dataUrl: string): Uint8Array {
  const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * Makes a share link for the picked comments and sends its pictures, one request each. A picture Command Center
 * refuses is left out and counted, so the link is still made.
 */
export async function createShare(
  title: string,
  ids: string[],
  pictures: SharePicture[],
): Promise<{ share: CommentShare; url: string; left: number }> {
  const connection = await freshConnection();
  const { share } = await comments<{ share: CommentShare }>('/shares', post({ title, ids }));
  let left = 0;
  for (const [position, picture] of pictures.entries()) {
    const query = new URLSearchParams({
      page: picture.pageUrl,
      numbers: picture.numbers.join(','),
      position: String(position),
      w: String(picture.width),
      h: String(picture.height),
    });
    try {
      await comments<{ pictures: number }>(`/shares/${encodeURIComponent(share.id)}/images?${query}`, {
        method: 'POST',
        headers: { 'Content-Type': 'image/jpeg' },
        body: dataUrlBytes(picture.dataUrl) as unknown as BodyInit,
      });
    } catch (error) {
      console.warn('[comments] a picture was not kept', error);
      left++;
    }
  }
  return { share: { ...share, pictures: pictures.length - left }, url: shareUrl(connection.url, share), left };
}

/** A share's whole link. */
export const shareUrl = (base: string, share: Pick<CommentShare, 'path'>) => `${base.replace(/\/+$/, '')}${share.path}`;

/** Switches a share link off for good. */
export async function revokeShare(id: string): Promise<CommentShare> {
  return (await comments<{ share: CommentShare }>(`/shares/${encodeURIComponent(id)}`, { method: 'DELETE' })).share;
}
