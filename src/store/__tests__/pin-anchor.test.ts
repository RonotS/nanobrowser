import { describe, expect, it } from 'vitest';
import {
  FOUND_AT,
  alike,
  bestMatch,
  cardLike,
  cropPlan,
  describePrint,
  hideNumbers,
  lastingId,
  overlap,
  pathAlike,
  pictureRegion,
  scorePrint,
  shapeBox,
  shapeIn,
  squash,
  stateOf,
} from '../pin-anchor';
import type { ElementPrint } from '../pin-anchor';

const print = (over: Partial<ElementPrint> = {}): ElementPrint => ({
  css: '#billing > div:nth-of-type(2) > button',
  tag: 'button',
  role: 'button',
  name: '',
  text: 'Save changes',
  attrs: {},
  nth: 0,
  heading: 'Billing',
  context: 'Card ending 4242 Save changes',
  ...over,
});

describe('alike', () => {
  it('is 1 for the same line, part for shared words, 0 for none', () => {
    expect(alike('Save changes', ' save   changes ')).toBe(1);
    expect(alike('Save changes', 'Save the changes')).toBeCloseTo(0.6);
    expect(alike('Leads 42', 'Leads 45')).toBeCloseTo(0.45);
    expect(alike('Save', 'Cancel')).toBe(0);
    expect(alike('', 'Save')).toBe(0);
  });
});

describe('squash', () => {
  it('makes one line and cuts it', () => {
    expect(squash('  Save \n\t changes  ', 100)).toBe('Save changes');
    expect(squash('abcdef', 3)).toBe('abc');
    expect(squash(null, 3)).toBe('');
  });
});

describe('pathAlike', () => {
  it('counts the steps shared from the element up', () => {
    expect(pathAlike('#a > div > button', '#a > div > button')).toBe(1);
    expect(pathAlike('#a > div > button', '#b > div > button')).toBeCloseTo((2 / 3) * 0.8);
    expect(pathAlike('#a > div > button', '#a > div > a')).toBe(0);
  });
});

describe('scorePrint', () => {
  const anchor = print();

  it('is sure of the same element', () => {
    expect(scorePrint(anchor, print())).toBe(1);
  });

  it('still finds it after the page moved it somewhere else', () => {
    const moved = print({ css: 'body > main > section:nth-of-type(3) > form > button', nth: 1 });
    expect(scorePrint(anchor, moved)).toBeGreaterThanOrEqual(FOUND_AT);
  });

  it('follows a number that changed', () => {
    const before = print({
      tag: 'span',
      role: '',
      text: 'Leads this week: 42',
      context: 'Leads this week: 42 Booked: 7',
      css: '#stats > span',
    });
    const after = { ...before, text: 'Leads this week: 45', context: 'Leads this week: 45 Booked: 9' };
    expect(stateOf(scorePrint(before, after))).toBe('found');
  });

  it('stays on a bare number whose row is the same, and leaves a row that took its place', () => {
    const cell = print({
      tag: 'td',
      role: 'cell',
      text: '42',
      css: '#leads > tbody > tr:nth-of-type(1) > td:nth-of-type(2)',
      heading: 'Leads',
      context: 'North ads 42 $310',
    });
    // Tomorrow's number in the same row: the same cell, drawn as one that may have moved.
    expect(stateOf(scorePrint(cell, { ...cell, text: '45', context: 'North ads 45 $310' }))).toBe('moved');
    // The table re-sorted: another row stands at that place.
    expect(stateOf(scorePrint(cell, { ...cell, text: '17', context: 'South mail 17 $95' }))).toBe('missing');
    // And the row itself, further down, is still found.
    const below = { ...cell, css: '#leads > tbody > tr:nth-of-type(3) > td:nth-of-type(2)' };
    expect(stateOf(scorePrint(cell, below))).toBe('found');
  });

  it('does not take the element that now stands in its place for it', () => {
    // A re-sorted list: the same path and the same kind of button, another row's words.
    const other = print({ text: 'Delete card', context: 'Card ending 1111 Delete card' });
    expect(stateOf(scorePrint(anchor, other))).toBe('missing');
  });

  it('trusts an id that lasts over everything that moved', () => {
    const withId = print({ attrs: { id: 'save-billing' }, text: 'Save' });
    const renamed = print({
      attrs: { id: 'save-billing' },
      text: 'Save card',
      css: 'body > div > button',
      heading: 'Payment',
      context: 'Save card',
    });
    expect(scorePrint(withId, renamed)).toBeGreaterThan(scorePrint(withId, print({ text: 'Save' })) - 0.5);
    expect(stateOf(scorePrint(withId, renamed))).not.toBe('missing');
  });

  it('decides by place and surroundings for an element that says nothing', () => {
    const icon = print({
      text: '',
      name: '',
      css: '#toolbar > button:nth-of-type(3)',
      context: '',
      heading: 'Toolbar',
    });
    expect(scorePrint(icon, icon)).toBe(1);
    const elsewhere = { ...icon, css: '#footer > button', heading: 'Footer' };
    expect(scorePrint(icon, elsewhere)).toBeLessThan(FOUND_AT);
  });
});

describe('bestMatch', () => {
  it('picks the surest candidate, and none when nothing is close', () => {
    const anchor = print();
    const others = [
      print({ text: 'Cancel', context: 'Cancel' }),
      print({ css: 'body > main > button' }),
      print({ text: 'Delete card', context: 'x' }),
    ];
    expect(bestMatch(anchor, others)).toMatchObject({ index: 1, state: 'found' });
    expect(bestMatch(anchor, [others[0], others[2]])).toMatchObject({ index: -1, state: 'missing' });
    expect(bestMatch(anchor, [])).toEqual({ index: -1, score: 0, state: 'missing' });
  });

  it('says "moved" for a middling match', () => {
    const anchor = print({ heading: 'Billing', context: 'Card ending 4242 Save changes' });
    const maybe = print({
      text: 'Save card details',
      css: 'body > div > button',
      heading: 'Payment',
      context: 'Save card details',
      nth: 3,
    });
    const { state, index } = bestMatch(anchor, [maybe]);
    expect(index).toBe(state === 'missing' ? -1 : 0);
    expect(['moved', 'missing']).toContain(state);
  });
});

describe('the small helpers', () => {
  it('describes a pin by what it is on', () => {
    expect(describePrint(print())).toBe('button "Save changes"');
    expect(describePrint(print({ role: '', tag: 'td', text: '', name: '' }))).toBe('td');
    expect(describePrint(print({ name: 'Close', text: '×' }))).toBe('button "Close"');
  });

  it('hides card numbers in kept text', () => {
    expect(hideNumbers('Card 4242 4242 4242 4242 expires 12/27')).toBe('Card [hidden] expires 12/27');
    expect(hideNumbers('Call 555-1234 about 42 leads')).toBe('Call 555-1234 about 42 leads');
  });

  it('knows an id a person wrote from one a framework made', () => {
    expect(lastingId('billing-form')).toBe(true);
    expect(lastingId('save')).toBe(true);
    expect(lastingId(':r1a:')).toBe(false);
    expect(lastingId('radix-12')).toBe(false);
    expect(lastingId('input-48213')).toBe(false);
    expect(lastingId('a3f9c2e17b')).toBe(false);
    expect(lastingId('')).toBe(false);
  });
});

describe('a drawn shape', () => {
  const frame = { x: 100, y: 400, w: 560, h: 220 };

  it('is kept as parts of its element, and follows the element when it moves or resizes', () => {
    const shape = shapeIn(frame, { x: 300, y: 440, w: 220, h: 120 }, 'rect')!;
    expect(shape).toEqual({ kind: 'rect', x: 0.3571, y: 0.1818, w: 0.3929, h: 0.5455 });
    // The page scrolled 250 px and the frame is half as wide now.
    const now = shapeBox({ x: 40, y: 150, w: 280, h: 220 }, shape);
    expect(now.x).toBeCloseTo(40 + 0.3571 * 280, 3);
    expect(now.y).toBeCloseTo(150 + 0.1818 * 220, 3);
    expect(now.w).toBeCloseTo(0.3929 * 280, 3);
    expect(now.h).toBeCloseTo(0.5455 * 220, 3);
    // Back on the same box it is where it was drawn, to the pixel.
    const back = shapeBox(frame, shape);
    expect([back.x, back.y, back.w, back.h].map(Math.round)).toEqual([300, 440, 220, 120]);
  });

  it('may reach past its element a little, never without end', () => {
    expect(shapeIn(frame, { x: 80, y: 390, w: 620, h: 250 }, 'ellipse')).toEqual({
      kind: 'ellipse',
      x: -0.0357,
      y: -0.0455,
      w: 1.1071,
      h: 1.1364,
    });
    const far = shapeIn({ x: 0, y: 0, w: 10, h: 10 }, { x: -500, y: 900, w: 4_000, h: 3 }, 'rect')!;
    expect([far.x, far.y, far.w]).toEqual([-4, 5, 8]);
  });

  it('is nothing on an element with no size, or drawn with none', () => {
    expect(shapeIn({ x: 0, y: 0, w: 0, h: 20 }, { x: 0, y: 0, w: 30, h: 30 }, 'rect')).toBeNull();
    expect(shapeIn(frame, { x: 0, y: 0, w: 0, h: 30 }, 'rect')).toBeNull();
  });
});

describe("a comment's picture", () => {
  const view = { w: 1_280, h: 800 };

  it('finds what two boxes share', () => {
    expect(overlap({ x: 0, y: 0, w: 100, h: 100 }, { x: 60, y: 80, w: 100, h: 100 })).toEqual({
      x: 60,
      y: 80,
      w: 40,
      h: 20,
    });
    expect(overlap({ x: 0, y: 0, w: 100, h: 100 }, { x: 100, y: 0, w: 50, h: 50 })).toBeNull();
  });

  it('shows the mark with room around it, at a readable size', () => {
    // A small button in the middle of the screen: the least size, centred on it.
    expect(pictureRegion({ x: 600, y: 400, w: 80, h: 30 }, view)).toEqual({ x: 360, y: 245, w: 560, h: 340 });
    // A big shape: a third again on each side, within the limits.
    expect(pictureRegion({ x: 300, y: 200, w: 600, h: 300 }, view)).toEqual({ x: 90, y: 90, w: 1_020, h: 520 });
  });

  it('never reaches past the screen, and is nothing for a mark that is off it', () => {
    expect(pictureRegion({ x: 10, y: 5, w: 60, h: 20 }, view)).toEqual({ x: 0, y: 0, w: 560, h: 340 });
    expect(pictureRegion({ x: 1_200, y: 760, w: 60, h: 30 }, view)).toEqual({ x: 720, y: 460, w: 560, h: 340 });
    expect(pictureRegion({ x: -20, y: -40, w: 1_400, h: 900 }, view)).toEqual({ x: 0, y: 0, w: 1_280, h: 800 });
    expect(pictureRegion({ x: 100, y: 900, w: 60, h: 30 }, view)).toBeNull();
    // A narrow window: the whole width, no more.
    expect(pictureRegion({ x: 100, y: 100, w: 60, h: 30 }, { w: 400, h: 300 })).toEqual({ x: 0, y: 0, w: 400, h: 300 });
  });

  it('cuts the region out of a capture that has twice the pixels, and says where to paint', () => {
    const plan = cropPlan({ w: 2_560, h: 1_600 }, view, 1_280, { x: 360, y: 245, w: 560, h: 340 }, [
      { x: 500, y: 300, w: 160, h: 24 },
      // Half outside the region: only the part inside is painted. Wholly outside: not at all.
      { x: 300, y: 500, w: 120, h: 20 },
      { x: 10, y: 10, w: 50, h: 50 },
    ])!;
    expect(plan.source).toEqual({ x: 720, y: 490, w: 1_120, h: 680 });
    expect([plan.width, plan.height]).toEqual([1_120, 680]);
    expect(plan.masks).toEqual([
      { x: 280, y: 110, w: 320, h: 48 },
      { x: 0, y: 510, w: 120, h: 40 },
    ]);
  });

  it('makes a wide picture smaller, and its painted boxes with it', () => {
    const plan = cropPlan({ w: 2_560, h: 1_600 }, view, 640, null, [{ x: 640, y: 400, w: 101, h: 21 }])!;
    expect(plan.source).toEqual({ x: 0, y: 0, w: 2_560, h: 1_600 });
    expect([plan.width, plan.height]).toEqual([640, 400]);
    // Rounded outwards: a painted box is never smaller than what it hides.
    expect(plan.masks).toEqual([{ x: 320, y: 200, w: 51, h: 11 }]);
  });

  it('is nothing for a region outside the capture, or a capture with no size', () => {
    expect(cropPlan({ w: 1_280, h: 800 }, view, 1_280, { x: 0, y: 900, w: 100, h: 100 }, [])).toBeNull();
    expect(cropPlan({ w: 0, h: 0 }, view, 1_280, null, [])).toBeNull();
  });

  it('knows a card number from an id that is as long', () => {
    expect(cardLike('4242 4242 4242 4242')).toBe(true);
    expect(cardLike('4242-4242-4242-4242')).toBe(true);
    expect(cardLike('378282246310005')).toBe(true);
    // Sixteen digits that fail the check, as most ids do.
    expect(cardLike('4242 4242 4242 4243')).toBe(false);
    expect(cardLike('1111222233334445')).toBe(false);
    expect(cardLike('555 1234')).toBe(false);
  });
});
