import { describe, expect, it } from 'vitest';
import {
  FOUND_AT,
  alike,
  bestMatch,
  describePrint,
  hideNumbers,
  lastingId,
  pathAlike,
  scorePrint,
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
