import { describe, expect, it } from 'vitest';
import {
  byPerson,
  commentsDetails,
  commentsOfPage,
  commentsOfScope,
  groupByPage,
  groupByPerson,
  mergeComments,
  pageLabel,
  pinList,
  shareTitle,
  sharedPage,
  shortDay,
} from '../comments-view';
import { newForMe } from '@src/store/page-comments';
import type { PageComment } from '@src/store/page-comments';

let made = 0;
function comment(change: Partial<PageComment> = {}): PageComment {
  made++;
  return {
    id: `c${made}`,
    pageKey: 'app.example.test/reports',
    pageUrl: 'https://app.example.test/reports?tab=week',
    pageTitle: 'Reports',
    number: made,
    anchor: null,
    on: 'button "Export"',
    excerpt: '<button>Export</button>',
    body: 'Make this blue',
    status: 'open',
    author: { id: 'm1', name: 'Dana' },
    mine: true,
    assignee: null,
    sentBy: null,
    sentAt: null,
    forMe: false,
    doneBy: null,
    doneAt: null,
    createdAt: '2026-12-08T10:00:00.000Z',
    updatedAt: '2026-12-08T10:00:00.000Z',
    replies: [],
    canEdit: true,
    canRemove: true,
    ...change,
  };
}

describe('the Comments view', () => {
  it('merges lists with a comment once, the later copy winning', () => {
    const a = comment({ id: 'same', body: 'old' });
    const b = comment({ id: 'same', body: 'new' });
    const c = comment({ id: 'other' });
    expect(mergeComments([a, c], [b]).map(x => `${x.id}:${x.body}`)).toEqual(['same:new', 'other:Make this blue']);
  });

  it("shows a page's comments from both lists, by pin number, and none off the page", () => {
    const mine = [comment({ id: 'done', number: 3, status: 'done' }), comment({ id: 'far', pageKey: 'other.test/x' })];
    const onPage = [comment({ id: 'two', number: 2 }), comment({ id: 'one', number: 1 })];
    expect(commentsOfPage('app.example.test/reports', onPage, mine).map(c => c.id)).toEqual(['one', 'two', 'done']);
    expect(commentsOfPage(null, onPage, mine)).toEqual([]);
  });

  it('groups by page, the page with the newest change first', () => {
    const groups = groupByPage([
      comment({ id: 'a', number: 2, updatedAt: '2026-12-01T00:00:00.000Z' }),
      comment({
        id: 'b',
        pageKey: 'site.test/pricing',
        pageUrl: 'https://site.test/pricing',
        pageTitle: 'Pricing',
        number: 1,
        updatedAt: '2026-12-05T00:00:00.000Z',
      }),
      comment({ id: 'c', number: 1, updatedAt: '2026-12-02T00:00:00.000Z', pageTitle: 'Reports (new)' }),
    ]);
    expect(groups.map(g => g.pageKey)).toEqual(['site.test/pricing', 'app.example.test/reports']);
    expect(groups[1].comments.map(c => c.id)).toEqual(['c', 'a']);
    expect(groups[1].title).toBe('Reports (new)');
  });

  it('labels a page by host and path', () => {
    expect(pageLabel('https://www.site.test/pricing/?plan=pro')).toBe('site.test/pricing');
    expect(pageLabel('https://app.test/#/deals/4?x=1')).toBe('app.test#/deals/4?x=1');
    expect(pageLabel('not a url')).toBe('not a url');
  });

  it('writes a day with the year only when it is another year', () => {
    const now = new Date('2026-12-08T12:00:00Z');
    expect(shortDay('2026-12-03T15:00:00Z', now)).toBe('Dec 3');
    expect(shortDay('2025-12-03T15:00:00Z', now)).toBe('Dec 3, 2025');
    expect(shortDay('nonsense', now)).toBe('');
  });

  it('hands comments to the chat with their page, replies and ids', () => {
    const text = commentsDetails([
      comment({
        id: 'abc',
        number: 4,
        replies: [
          {
            id: 'r1',
            author: { id: 'm2', name: 'Lee' },
            mine: false,
            body: 'On it',
            createdAt: '2026-12-08T11:00:00Z',
          },
        ],
        assignee: { id: 'm2', name: 'Lee' },
      }),
    ]);
    expect(text).toContain('Page: Reports\nhttps://app.example.test/reports?tab=week');
    expect(text).toContain('#4 (open) on button "Export": Make this blue');
    expect(text).toContain('sent to Lee');
    expect(text).toContain('Reply from Lee: On it');
    expect(text).toContain('Comment id: abc');
  });

  it('cuts a long hand-over at a comment and says how many are left', () => {
    const many = Array.from({ length: 30 }, (_, i) => comment({ number: i + 1, body: 'x'.repeat(400) }));
    const text = commentsDetails(many, 2_000);
    expect(text.length).toBeLessThan(2_400);
    expect(text).toMatch(/\(\d+ more not shown: read them with page_comments\.\)$/);
  });

  it('knows when the picked comments share a page', () => {
    const a = comment();
    const b = comment({ pageKey: 'site.test/pricing', pageUrl: 'https://site.test/pricing', pageTitle: '' });
    expect(sharedPage([a, a])).toEqual({ url: a.pageUrl, title: 'Reports' });
    expect(sharedPage([a, b])).toBeNull();
    expect(shareTitle([a])).toBe('Reports');
    expect(shareTitle([b])).toBe('site.test/pricing');
    expect(shareTitle([a, b])).toBe('');
  });

  it('lists pins in order, once', () => {
    expect(pinList([5, 2, 5])).toBe('#2, #5');
  });
});

describe('who a comment is for', () => {
  const lee = { id: 'm2', name: 'Lee' };
  const ana = { id: 'm3', name: 'Ana' };
  const me = { id: 'm1', name: 'Dana' };

  it('lists what was sent to the person, and what they made or sent on', () => {
    const made = comment({ id: 'made' });
    const sentToMe = comment({ id: 'to-me', mine: false, author: lee, assignee: me, sentBy: 'Lee', forMe: true });
    const sentOn = comment({ id: 'sent-on', mine: false, author: lee, assignee: ana, sentBy: 'Dana', sentByMe: true });
    // A Command Center from before says nothing of who sent it on.
    const older = comment({ id: 'older', mine: false, author: lee, assignee: me, forMe: true, sentByMe: undefined });
    const lists = { onPage: [], mine: [made, sentToMe, sentOn, older], everyone: [made] };
    expect(commentsOfScope('forMe', null, lists).map(c => c.id)).toEqual(['to-me', 'older']);
    expect(commentsOfScope('fromMe', null, lists).map(c => c.id)).toEqual(['made', 'sent-on']);
    expect(commentsOfScope('all', null, lists).map(c => c.id)).toEqual(['made']);
    expect(commentsOfScope('page', 'app.example.test/reports', lists)).toHaveLength(4);
    expect([byPerson('page'), byPerson('forMe'), byPerson('fromMe'), byPerson('all')]).toEqual([
      false,
      false,
      true,
      true,
    ]);
  });

  it('groups by teammate, by name, the ones for no one last, a page together within each', () => {
    const groups = groupByPerson([
      comment({ id: 'none', assignee: null }),
      comment({ id: 'lee-2', number: 2, assignee: lee }),
      comment({ id: 'me', assignee: me, forMe: true }),
      comment({
        id: 'lee-pricing',
        number: 1,
        assignee: lee,
        pageKey: 'site.test/pricing',
        pageUrl: 'https://site.test/pricing',
        updatedAt: '2026-12-09T00:00:00.000Z',
      }),
      comment({ id: 'lee-1', number: 1, assignee: lee }),
    ]);
    expect(groups.map(g => [g.person?.name ?? null, g.me, g.comments.map(c => c.id)])).toEqual([
      ['Dana', true, ['me']],
      ['Lee', false, ['lee-pricing', 'lee-1', 'lee-2']],
      [null, false, ['none']],
    ]);
  });

  it('says who sent it on when that was not its author', () => {
    expect(commentsDetails([comment({ assignee: lee, sentBy: 'Ana' })])).toContain('sent to Lee by Ana');
    expect(commentsDetails([comment({ assignee: lee, sentBy: 'Dana' })])).not.toContain(' by Dana');
  });

  it('puts a dot on the rail only for something sent since the person last looked', () => {
    const pages = (latest: string | null, open = 1) => ({ at: 0, pages: {}, forMe: { open, latest } });
    expect(newForMe(pages('2026-12-09T10:00:00.000Z'), null)).toBe(true);
    expect(newForMe(pages('2026-12-09T10:00:00.000Z'), '2026-12-09T09:00:00.000Z')).toBe(true);
    expect(newForMe(pages('2026-12-09T10:00:00.000Z'), '2026-12-09T10:00:00.000Z')).toBe(false);
    // Done since, or nothing sent by someone else, or a Command Center from before: no dot.
    expect(newForMe(pages('2026-12-09T10:00:00.000Z', 0), null)).toBe(false);
    expect(newForMe(pages(null), null)).toBe(false);
    expect(newForMe({ at: 0, pages: {} }, null)).toBe(false);
    expect(newForMe(null, null)).toBe(false);
  });
});
