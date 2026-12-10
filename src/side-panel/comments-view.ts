// The Comments view's rules (tested): which comments a scope and a filter show, how they group by page or by the
// teammate they are for, and the text a comment becomes when it is handed to the chat. No React and no Chrome here.
import type { PageComment } from '@src/store/page-comments';

/**
 * This page's comments; the ones sent to the person (For me); the ones they made or sent on (From me); everyone's, for
 * a role that sees all (Aaron 2026-12-09: "how will I receive the comments from Bashir … it should also be assigned
 * to other people").
 */
export type CommentScope = 'page' | 'forMe' | 'fromMe' | 'all';
export type CommentFilter = 'open' | 'done';

/** Two lists as one, a comment once (the later list's copy wins), in their first order. */
export function mergeComments(...lists: PageComment[][]): PageComment[] {
  const byId = new Map<string, PageComment>();
  for (const list of lists) for (const comment of list) byId.set(comment.id, comment);
  return [...byId.values()];
}

/**
 * This page's comments: Command Center's list for the page when there is one (every teammate's), with the person's
 * own from the checklist for a page that is not on the list (its comments are all done).
 */
export function commentsOfPage(pageKey: string | null, onPage: PageComment[], mine: PageComment[]): PageComment[] {
  if (!pageKey) return [];
  return mergeComments(
    mine.filter(c => c.pageKey === pageKey),
    onPage.filter(c => c.pageKey === pageKey),
  ).sort((a, b) => a.number - b.number);
}

/**
 * The comments a scope lists. `mine` is the person's own list from Command Center: what they made, what was sent to
 * them and what they sent on (a Command Center from before leaves out the last).
 */
export function commentsOfScope(
  scope: CommentScope,
  pageKey: string | null,
  lists: { onPage: PageComment[]; mine: PageComment[]; everyone: PageComment[] },
): PageComment[] {
  if (scope === 'page') return commentsOfPage(pageKey, lists.onPage, lists.mine);
  if (scope === 'forMe') return lists.mine.filter(c => c.forMe);
  if (scope === 'fromMe') return lists.mine.filter(c => c.mine || c.sentByMe === true);
  return lists.everyone;
}

/** Whether a scope's list is grouped by the teammate each comment is for (else by page). */
export const byPerson = (scope: CommentScope): boolean => scope === 'fromMe' || scope === 'all';

export interface PersonGroup {
  key: string;
  /** Who the comments are for; null for the ones sent to no one. */
  person: { id: string; name: string } | null;
  /** They are for the person looking. */
  me: boolean;
  comments: PageComment[];
}

/**
 * Comments by the teammate they are for: by name, the ones for no one last; within a teammate, a page's comments
 * together, the page with the newest change first.
 */
export function groupByPerson(comments: PageComment[]): PersonGroup[] {
  const groups = new Map<string, PersonGroup>();
  for (const comment of comments) {
    const key = comment.assignee?.id ?? '';
    const group = groups.get(key);
    if (group) group.comments.push(comment);
    else {
      groups.set(key, {
        key,
        person: comment.assignee ? { id: comment.assignee.id, name: comment.assignee.name } : null,
        me: comment.assignee !== null && comment.forMe,
        comments: [comment],
      });
    }
  }
  return [...groups.values()]
    .sort((a, b) => (!a.person ? 1 : !b.person ? -1 : a.person.name.localeCompare(b.person.name)))
    .map(group => ({ ...group, comments: groupByPage(group.comments).flatMap(page => page.comments) }));
}

export interface CommentGroup {
  pageKey: string;
  title: string;
  url: string;
  comments: PageComment[];
}

/** Comments by page: the page with the newest change first, and within a page by pin number. */
export function groupByPage(comments: PageComment[]): CommentGroup[] {
  const groups = new Map<string, CommentGroup & { at: string }>();
  for (const comment of comments) {
    const group = groups.get(comment.pageKey);
    if (!group) {
      groups.set(comment.pageKey, {
        pageKey: comment.pageKey,
        title: comment.pageTitle,
        url: comment.pageUrl,
        comments: [comment],
        at: comment.updatedAt,
      });
      continue;
    }
    group.comments.push(comment);
    if (comment.updatedAt > group.at) {
      // The newest comment's title and address are the page's as it is called now.
      group.at = comment.updatedAt;
      group.title = comment.pageTitle || group.title;
      group.url = comment.pageUrl;
    }
  }
  return [...groups.values()]
    .sort((a, b) => b.at.localeCompare(a.at))
    .map(({ at: _at, ...group }) => ({ ...group, comments: group.comments.sort((a, b) => a.number - b.number) }));
}

/** A page's address as a short label: the host and the path, without "www." and the scheme. */
export function pageLabel(url: string): string {
  try {
    const u = new URL(url);
    const path = u.pathname.replace(/\/+$/, '');
    const route = /^#!?\//.test(u.hash) ? u.hash : '';
    return `${u.host.replace(/^www\./, '')}${path}${route}`;
  } catch {
    return url;
  }
}

/** "Dec 8", with the year when it is not this one. */
export function shortDay(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
}

/** One comment as text for the chat: where it is, what it says, the replies. Page text, so data for the agent. */
export function commentText(comment: PageComment): string {
  return [
    `#${comment.number} (${comment.status}) on ${comment.on || 'the page'}: ${comment.body}`,
    `  By ${comment.author.name}, ${shortDay(comment.createdAt)}${comment.assignee ? `; sent to ${comment.assignee.name}${comment.sentBy && comment.sentBy !== comment.author.name ? ` by ${comment.sentBy}` : ''}` : ''}`,
    ...comment.replies.map(r => `  Reply from ${r.author.name}: ${r.body}`),
    `  Comment id: ${comment.id}`,
  ].join('\n');
}

/** The picked comments for the chat, page by page; cut at `max` characters at a comment's end. */
export function commentsDetails(comments: PageComment[], max = 6_000): string {
  const parts: string[] = [];
  let size = 0;
  let left = 0;
  for (const group of groupByPage(comments)) {
    const head = `Page: ${group.title || pageLabel(group.url)}\n${group.url}`;
    const rows: string[] = [];
    for (const comment of group.comments) {
      const text = commentText(comment);
      if (size + text.length > max) {
        left++;
        continue;
      }
      size += text.length;
      rows.push(text);
    }
    if (rows.length) parts.push([head, ...rows].join('\n'));
  }
  if (left) parts.push(`(${left} more not shown: read them with page_comments.)`);
  return parts.join('\n\n');
}

/** The page a question about the picked comments is about: theirs when they share one, else none. */
export function sharedPage(comments: PageComment[]): { url: string; title: string } | null {
  const first = comments[0];
  if (!first || comments.some(c => c.pageKey !== first.pageKey)) return null;
  return { url: first.pageUrl, title: first.pageTitle };
}

/** A share's first title: the page's when the comments share one. */
export function shareTitle(comments: PageComment[]): string {
  const page = sharedPage(comments);
  return (page ? page.title || pageLabel(page.url) : '').slice(0, 120);
}

/** "#2, #5" for pins. */
export function pinList(numbers: number[]): string {
  return [...new Set(numbers)]
    .sort((a, b) => a - b)
    .map(n => `#${n}`)
    .join(', ');
}
