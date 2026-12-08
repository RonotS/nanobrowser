// A pin's anchor, and finding its element again (tested). Page comments (Aaron 2026-12-08: "a Markup clone … inside
// Bash AI … make comments on particular sections, items, or elements … It gets remembered") keep where a comment
// is, never a picture of it: the element's fingerprint (`PinAnchor`). The page changes between visits (a redeploy, a
// re-sorted table, a number that moved on), so the element is found again by score: each candidate on the page is
// printed the same way (`ElementPrint`) and compared part by part. A good match is the pin's place; a middling one
// is drawn as "might have moved"; no match and the comment is listed as not found, with its text excerpt.
//
// No DOM here: src/ui/comment-dom.ts prints elements and runs the search. Command Center's copy of `PinAnchor` is
// kinetic-command-center/src/lib/page-comments.ts (cleanAnchor): keep them in step.

/** What an element looks like to the search: what lasts across a redraw. */
export interface ElementPrint {
  /** A CSS path from the nearest ancestor with a lasting id, or from the body. */
  css: string;
  tag: string;
  role: string;
  /** Its name: aria-label, alt, title, placeholder or label. Never a typed value. */
  name: string;
  /** Its own text, shortened. */
  text: string;
  /** Attributes that tend to last: id, data-testid, name, href, type. */
  attrs: Record<string, string>;
  /** Its place among the elements with the same tag and text, from 0. */
  nth: number;
  /** The nearest heading above it. */
  heading: string;
  /** The text of the row, card or list item around it. */
  context: string;
}

/** Where a comment sits: the element's print, and where in it and on the page the pin was dropped. */
export interface PinAnchor extends ElementPrint {
  v: 1;
  /** Where in the element's box the pin was dropped, each from 0 to 1. */
  at: { x: number; y: number };
  /** The element's box on the whole page when pinned, and the sizes then: the last resort for a position. */
  box: { x: number; y: number; w: number; h: number };
  page: { w: number; h: number };
  view: { w: number; h: number };
}

export const PRINT_LIMITS = { css: 800, name: 200, text: 240, heading: 200, context: 240, attr: 300 } as const;

/** One line of text as it is compared: one space between words, cut to size. */
export function squash(value: string | null | undefined, max: number): string {
  return (value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

/**
 * Card numbers and long codes in text kept with a comment become "[hidden]": the excerpt and the context are page
 * text, and a pin on a payment row must not carry the card with it.
 */
export function hideNumbers(text: string): string {
  return text.replace(/\b\d(?:[ -]?\d){12,18}\b/g, '[hidden]');
}

const words = (s: string) =>
  s
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/**
 * How alike two lines are, from 0 to 1: the same line is 1, else the share of words they have in common (so "Leads
 * 42" and "Leads 45" are still half alike, and "Save" and "Cancel" are nothing alike).
 */
export function alike(a: string, b: string): number {
  const x = a.replace(/\s+/g, ' ').trim().toLowerCase();
  const y = b.replace(/\s+/g, ' ').trim().toLowerCase();
  if (!x || !y) return 0;
  if (x === y) return 1;
  const [wa, wb] = [new Set(words(x)), new Set(words(y))];
  if (!wa.size || !wb.size) return 0;
  let shared = 0;
  for (const w of wa) if (wb.has(w)) shared++;
  return (shared / Math.max(wa.size, wb.size)) * 0.9;
}

/** How alike two CSS paths are: the same path is 1, else the share of steps they share counted from the element up. */
export function pathAlike(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const [sa, sb] = [a.split(' > ').reverse(), b.split(' > ').reverse()];
  let same = 0;
  while (same < sa.length && same < sb.length && sa[same] === sb[same]) same++;
  return (same / Math.max(sa.length, sb.length)) * 0.8;
}

/** How alike the row or card around two elements has to be for them to count as in the same one. */
const SAME_AROUND = 0.5;

/** The attributes that name one element for good, in the order they are trusted. */
const NAMING_ATTRS = ['id', 'data-testid', 'data-test', 'data-cy', 'name'] as const;

/**
 * How sure it is that `print` is the element `anchor` was pinned to, from 0 to 1. Each part the anchor has counts
 * by its weight; a part it does not have (an icon button has no text) is left out, so the rest decide.
 */
export function scorePrint(anchor: ElementPrint, print: ElementPrint): number {
  let total = 0;
  let got = 0;
  const part = (weight: number, has: boolean, value: number) => {
    if (!has) return;
    total += weight;
    got += weight * value;
  };
  part(1, true, anchor.tag === print.tag ? 1 : 0);
  part(3, Boolean(anchor.text), alike(anchor.text, print.text));
  part(2, Boolean(anchor.name), alike(anchor.name, print.name));
  part(1, Boolean(anchor.role), anchor.role === print.role ? 1 : 0);
  const naming = NAMING_ATTRS.filter(a => anchor.attrs[a]);
  part(3, naming.length > 0, naming.some(a => anchor.attrs[a] === print.attrs[a]) ? 1 : 0);
  part(1, Boolean(anchor.attrs.href), anchor.attrs.href === print.attrs.href ? 1 : 0);
  part(2, true, pathAlike(anchor.css, print.css));
  part(1.5, Boolean(anchor.heading), alike(anchor.heading, print.heading));
  part(1.5, Boolean(anchor.context), alike(anchor.context, print.context));
  part(0.5, true, anchor.nth === print.nth ? 1 : 0);
  let score = total ? got / total : 0;
  // The same place in the page with other words is another element (a re-sorted row, the next button along): what
  // the element says outweighs where it stands. Unless what is around it is still the same: a number in the same
  // row that moved on ("42" is "45" today) is the same cell, and the pin stays, drawn as one that may have moved.
  const said = anchor.text || anchor.name;
  const saysNothingAlike = alike(anchor.text, print.text) === 0 && alike(anchor.name, print.name) === 0;
  const sameSurroundings = Boolean(anchor.context) && alike(anchor.context, print.context) >= SAME_AROUND;
  if (said && saysNothingAlike && !sameSurroundings) score = Math.min(score, 0.45);
  return score;
}

export type PinState = 'found' | 'moved' | 'missing';

/** At or above this the element is the one; below `MOVED_AT` it is not found. */
export const FOUND_AT = 0.72;
export const MOVED_AT = 0.5;

export function stateOf(score: number): PinState {
  return score >= FOUND_AT ? 'found' : score >= MOVED_AT ? 'moved' : 'missing';
}

/** The candidate that is most surely the anchor's element; -1 when there is none. The first of equals wins. */
export function bestMatch(
  anchor: ElementPrint,
  prints: ElementPrint[],
): { index: number; score: number; state: PinState } {
  let index = -1;
  let score = 0;
  prints.forEach((print, i) => {
    const s = scorePrint(anchor, print);
    if (s > score) {
      score = s;
      index = i;
    }
  });
  const state = stateOf(score);
  return state === 'missing' ? { index: -1, score, state } : { index, score, state };
}

/** What a pin is on, in a few words: `button "Save changes"`. */
export function describePrint(print: Pick<ElementPrint, 'tag' | 'role' | 'name' | 'text'>): string {
  const kind = print.role && print.role !== 'generic' ? print.role : print.tag;
  const label = print.name || print.text;
  if (!label) return kind;
  return `${kind} "${label.length > 60 ? `${label.slice(0, 57)}…` : label}"`;
}

/** Whether an id was written by a person, so it is there next time: not a framework's counter or a hash. */
export function lastingId(id: string): boolean {
  if (!id || id.length > 80) return false;
  return !/^(:r|radix-|headlessui-|react-|ember|mui-|rc[-_]|__)|\d{4,}|[0-9a-f]{8,}|^[0-9]/i.test(id);
}
