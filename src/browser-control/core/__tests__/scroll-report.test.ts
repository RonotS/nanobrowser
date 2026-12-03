import { describe, expect, it } from 'vitest';
import type { ScrollLink } from '../../probe';
import { atEnd, atStart, chainOffsets, movedLinks, primaryOf, scrollEffect } from '../interaction/scroll-report';

/** A box of a scroll chain: 400 px tall showing 6,757 px of content unless said otherwise. */
const link = (id: number, top: number, extra: Partial<ScrollLink> = {}): ScrollLink => ({
  id,
  top,
  left: 0,
  height: 6757,
  width: 600,
  clientHeight: 400,
  clientWidth: 600,
  page: false,
  self: false,
  ...extra,
});
const LIST = 1;
const PAGE = 2;
const list = (top: number, extra: Partial<ScrollLink> = {}) => link(LIST, top, extra);
const page = (top: number) => link(PAGE, top, { page: true, height: 3200, clientHeight: 757 });
const names: Record<number, string> = { [LIST]: 'the scrollable element «div.list»', [PAGE]: 'the page' };
const nameOf = (l: ScrollLink) => names[l.id];

describe('the ends of a box', () => {
  it('counts the end within a pixel and the start at zero or above it', () => {
    expect(atEnd(list(6357))).toBe(true);
    expect(atEnd(list(6356))).toBe(true);
    expect(atEnd(list(6355))).toBe(false);
    expect(atStart(list(0))).toBe(true);
    expect(atStart(list(1))).toBe(false);
  });
});

describe('matching a chain measured before and after', () => {
  it('finds the aimed box by its id, and falls back to the nearest box', () => {
    expect(primaryOf([page(10), list(20)], LIST).top).toBe(20);
    expect(primaryOf([list(20), page(10)], 99).id).toBe(LIST);
  });

  it('lists the boxes whose offset changed, nearest first, and leaves out a box no longer in the chain', () => {
    const moved = movedLinks([list(0), page(0), link(3, 0)], [page(300), list(357)]);
    expect(moved.map(m => [m.link.id, m.before.top, m.after.top])).toEqual([
      [LIST, 0, 357],
      [PAGE, 0, 300],
    ]);
    expect(movedLinks([list(0)], [list(0, { left: 5 })]).map(m => m.link.id)).toEqual([LIST]);
  });

  it('tells a settled chain by its offsets only', () => {
    expect(chainOffsets([list(1), page(2)])).toBe(chainOffsets([list(1, { height: 9000 }), page(2)]));
    expect(chainOffsets([list(1), page(2)])).not.toBe(chainOffsets([list(1), page(3)]));
  });
});

describe('scrollEffect', () => {
  it('keeps the plain receipt of a page scroll: one offset, no name', () => {
    expect(scrollEffect([page(0)], [page(681)], { deltaY: 681, named: PAGE, nameOf })).toEqual({
      verdict: 'changed',
      signals: ['offset 0 → 681 px'],
      moved: [{ link: page(0), before: page(0), after: page(681) }],
    });
    expect(scrollEffect([page(681)], [page(2443)], { deltaY: 5000, named: PAGE, nameOf }).signals).toEqual([
      'offset 681 → 2443 px',
      'end reached',
    ]);
    expect(scrollEffect([page(2443)], [page(0)], { deltaY: -2444, named: PAGE, nameOf }).signals).toEqual([
      'offset 2443 → 0 px',
      'top reached',
    ]);
  });

  it('names the list that scrolled around a target that is not itself a scroller', () => {
    const effect = scrollEffect([list(0), page(0)], [list(357), page(0)], { deltaY: 357, nameOf });
    expect(effect.verdict).toBe('changed');
    expect(effect.signals).toEqual(['the scrollable element «div.list»: offset 0 → 357 px']);
  });

  it('says the page moved instead when the list was already at its end', () => {
    const effect = scrollEffect([list(6357), page(0)], [list(6357), page(357)], { deltaY: 357, named: LIST, nameOf });
    expect(effect.verdict).toBe('changed');
    expect(effect.signals).toEqual([
      'offset 6357 → 6357 px',
      'end reached',
      'the page moved instead: offset 0 → 357 px',
    ]);
  });

  it('says the page moved too when both moved', () => {
    const effect = scrollEffect([list(6000), page(0)], [list(6357), page(100)], { deltaY: 800, nameOf });
    expect(effect.signals).toEqual([
      'the scrollable element «div.list»: offset 6000 → 6357 px',
      'end reached',
      'the page moved too: offset 0 → 100 px',
    ]);
  });

  it('reports no effect when nothing in the chain moved', () => {
    const effect = scrollEffect([list(6357), page(2443)], [list(6357), page(2443)], { deltaY: 357, nameOf });
    expect(effect.verdict).toBe('none');
    expect(effect.moved).toEqual([]);
    expect(effect.signals).toEqual(['the scrollable element «div.list»: offset 6357 → 6357 px', 'end reached']);
  });
});
