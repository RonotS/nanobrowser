// Page comments, the part that reads the page: printing an element the way an anchor keeps it, taking the anchor
// and the text excerpt of an element a person picked, and finding an anchor's element again on a page that changed
// (the rules and the scores: src/store/pin-anchor.ts). It runs in the page, in the extension's world, in the top
// frame only: an element inside an embedded frame cannot be picked (the frame itself is, with a drawn shape or a pin
// on a spot of it), and one inside a shadow root is taken as its host.
//
// Nothing a person typed is ever read: a field's value is not part of its print, and the excerpt keeps no `value`.
// For a comment's picture this file says which boxes of the screen are painted over (`maskBoxes`): fields for card
// numbers and codes, card numbers in the page's text, and payment frames.
import {
  PRINT_LIMITS,
  alike,
  bestMatch,
  cardLike,
  hideNumbers,
  lastingId,
  overlap,
  shapeIn,
  squash,
} from '@src/store/pin-anchor';
import type { Box, ElementPrint, PinAnchor, PinShape, PinState } from '@src/store/pin-anchor';

/** The layer's own host element carries this, so the page's elements are never mistaken for it. */
export const LAYER_ATTR = 'data-bash-ai-comments';

const HEADINGS = 'h1,h2,h3,h4,h5,h6,[role="heading"]';
const AROUND = 'tr,li,[role="row"],[role="listitem"],article,fieldset,form,dialog,[role="dialog"],section';
const PRESSABLE = 'button,a[href],[role="button"],[role="link"],[role="tab"],[role="menuitem"],summary';
/** Another document inside the page: the layer cannot see into it, and a press on it never reaches the page. */
export const FRAMES = 'iframe,frame,embed,object';
export const isFrame = (el: Element | null): boolean => Boolean(el?.matches(FRAMES));
const FIELDS = new Set(['input', 'textarea', 'select']);
const KEPT_ATTRS = ['id', 'data-testid', 'data-test', 'data-cy', 'name', 'href', 'type', 'for'] as const;
const EXCERPT_ATTRS = [
  'id',
  'class',
  'role',
  'aria-label',
  'href',
  'type',
  'name',
  'placeholder',
  'alt',
  'title',
  'data-testid',
];

const INPUT_ROLES: Record<string, string> = {
  button: 'button',
  submit: 'button',
  reset: 'button',
  image: 'button',
  checkbox: 'checkbox',
  radio: 'radio',
  range: 'slider',
  search: 'searchbox',
};
const TAG_ROLES: Record<string, string> = {
  button: 'button',
  summary: 'button',
  select: 'combobox',
  textarea: 'textbox',
  img: 'img',
  h1: 'heading',
  h2: 'heading',
  h3: 'heading',
  h4: 'heading',
  h5: 'heading',
  h6: 'heading',
  table: 'table',
  tr: 'row',
  td: 'cell',
  th: 'columnheader',
  li: 'listitem',
  ul: 'list',
  ol: 'list',
  nav: 'navigation',
  main: 'main',
  form: 'form',
  dialog: 'dialog',
};

export const isOurs = (el: Element | null): boolean => Boolean(el?.closest(`[${LAYER_ATTR}]`));

/**
 * The element a click is about: a drawing's inner shape is its `svg`, and anything inside a button or link is the
 * button or link, since a comment on a button's icon is a comment on the button.
 */
export function pickTarget(target: Element): Element {
  let el = target;
  while (el.parentElement && el instanceof SVGElement && el.localName !== 'svg') el = el.parentElement;
  const pressable = el.closest(PRESSABLE);
  return pressable && !isOurs(pressable) ? pressable : el;
}

export function roleOf(el: Element): string {
  const explicit = el.getAttribute('role');
  if (explicit) return squash(explicit.split(/\s+/)[0], 40);
  const tag = el.localName;
  if (tag === 'a') return el.hasAttribute('href') ? 'link' : '';
  if (tag === 'input') return INPUT_ROLES[(el.getAttribute('type') ?? 'text').toLowerCase()] ?? 'textbox';
  return TAG_ROLES[tag] ?? '';
}

/** The element's name: what a person would call it. Never a value they typed. */
export function nameOf(el: Element): string {
  const labelled = el.getAttribute('aria-labelledby');
  const fromIds = labelled
    ? labelled
        .split(/\s+/)
        .map(id => document.getElementById(id)?.textContent ?? '')
        .join(' ')
    : '';
  const labels = FIELDS.has(el.localName)
    ? [...((el as HTMLInputElement).labels ?? [])].map(l => l.textContent ?? '').join(' ')
    : '';
  const type = (el.getAttribute('type') ?? '').toLowerCase();
  const buttonValue =
    el.localName === 'input' && ['button', 'submit', 'reset'].includes(type) ? el.getAttribute('value') : '';
  const name =
    el.getAttribute('aria-label') ||
    fromIds ||
    el.getAttribute('alt') ||
    labels ||
    el.getAttribute('placeholder') ||
    buttonValue ||
    el.getAttribute('title') ||
    '';
  return hideNumbers(squash(name, PRINT_LIMITS.name));
}

/** The element's own text. A field has none here: what is in it was typed by someone. */
export function textOf(el: Element): string {
  if (FIELDS.has(el.localName)) return '';
  return hideNumbers(squash(el.textContent, PRINT_LIMITS.text));
}

/** A CSS path to the element from the nearest ancestor whose id lasts, or from the body. */
export function cssPathOf(el: Element): string {
  const parts: string[] = [];
  let node: Element | null = el;
  while (node && node !== document.body && node !== document.documentElement && parts.length < 40) {
    const id = node.getAttribute('id');
    if (id && lastingId(id)) {
      const selector = `#${CSS.escape(id)}`;
      if (document.querySelectorAll(selector).length === 1)
        return [selector, ...parts].join(' > ').slice(0, PRINT_LIMITS.css);
    }
    const tag = CSS.escape(node.localName);
    const parent: Element | null = node.parentElement;
    const twins = parent ? [...parent.children].filter(c => c.localName === node!.localName) : [];
    parts.unshift(twins.length > 1 ? `${tag}:nth-of-type(${twins.indexOf(node) + 1})` : tag);
    node = parent;
  }
  return ['body', ...parts].join(' > ').slice(0, PRINT_LIMITS.css);
}

/** The nearest heading above the element: the one it sits in, else the last one before it going up the page. */
export function headingOf(el: Element): string {
  const inside = el.parentElement?.closest(HEADINGS);
  if (inside) return squash(inside.textContent, PRINT_LIMITS.heading);
  let steps = 0;
  for (let node: Element | null = el; node && node !== document.body && steps < 300; node = node.parentElement) {
    for (let prev = node.previousElementSibling; prev && steps < 300; prev = prev.previousElementSibling) {
      steps++;
      if (isOurs(prev)) continue;
      const found = prev.matches(HEADINGS) ? prev : [...prev.querySelectorAll(HEADINGS)].pop();
      if (found) return squash(found.textContent, PRINT_LIMITS.heading);
    }
  }
  return '';
}

/** The text of the row, card or list item the element is in; its parent's when it is in none. */
export function contextOf(el: Element): string {
  const around = el.parentElement?.closest(AROUND) ?? el.parentElement;
  if (!around || around === document.body || around === document.documentElement) return '';
  return hideNumbers(squash((around.textContent ?? '').slice(0, 2_000), PRINT_LIMITS.context));
}

function attrsOf(el: Element): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const name of KEPT_ATTRS) {
    const value = el.getAttribute(name);
    if (!value) continue;
    if (name === 'id' && !lastingId(value)) continue;
    attrs[name] = value.slice(0, PRINT_LIMITS.attr);
  }
  return attrs;
}

/** The element as an anchor keeps it. `nth` is its place among the elements with its tag and text. */
export function printOf(el: Element, nth?: number): ElementPrint {
  const text = textOf(el);
  return {
    css: cssPathOf(el),
    tag: el.localName,
    role: roleOf(el),
    name: nameOf(el),
    text,
    attrs: attrsOf(el),
    nth: nth ?? [...document.getElementsByTagName(el.localName)].filter(other => textOf(other) === text).indexOf(el),
    heading: headingOf(el),
    context: contextOf(el),
  };
}

const clamp01 = (n: number) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0.5);

/** The anchor of an element a person picked, with where in it they clicked. */
export function anchorOf(el: Element, clientX: number, clientY: number): PinAnchor {
  const rect = el.getBoundingClientRect();
  const root = document.documentElement;
  return {
    v: 1,
    ...printOf(el),
    at: {
      x: clamp01(rect.width ? (clientX - rect.left) / rect.width : 0.5),
      y: clamp01(rect.height ? (clientY - rect.top) / rect.height : 0.5),
    },
    box: {
      x: Math.round(rect.left + window.scrollX),
      y: Math.round(rect.top + window.scrollY),
      w: Math.round(rect.width),
      h: Math.round(rect.height),
    },
    page: { w: root.scrollWidth, h: root.scrollHeight },
    view: { w: window.innerWidth, h: window.innerHeight },
  };
}

export const boxOf = (el: Element): Box => {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, w: r.width, h: r.height };
};

/**
 * The element a drawn shape belongs to: the frame it was drawn on, else the smallest element around its middle that
 * holds all of it, else the page's body. The shape is kept as parts of that element's box.
 */
export function shapeHost(drawn: Box, frame: Element | null): Element {
  if (frame) return frame;
  const [cx, cy] = [drawn.x + drawn.w / 2, drawn.y + drawn.h / 2];
  const start =
    document
      .elementsFromPoint(cx, cy)
      .find(el => !isOurs(el) && el !== document.documentElement && el !== document.body) ?? null;
  for (
    let node = start;
    node && node !== document.body && node !== document.documentElement;
    node = node.parentElement
  ) {
    const r = node.getBoundingClientRect();
    const holds =
      r.left <= drawn.x + 1 &&
      r.top <= drawn.y + 1 &&
      r.right >= drawn.x + drawn.w - 1 &&
      r.bottom >= drawn.y + drawn.h - 1;
    if (holds) return node;
  }
  return document.body;
}

/** The anchor of a shape a person drew (`drawn`, on the screen) on the element it belongs to. */
export function anchorOfShape(el: Element, drawn: Box, kind: PinShape['kind']): PinAnchor | null {
  const shape = shapeIn(boxOf(el), drawn, kind);
  if (!shape) return null;
  // The pin's own point is the middle of the shape: what an older Command Center, which keeps no shape, still shows.
  return { ...anchorOf(el, drawn.x + drawn.w / 2, drawn.y + drawn.h / 2), shape };
}

/** Names that mean a card number, its code, or a one-time code: what a picture must never show. */
const SECRET_FIELD =
  /card.?(number|no\b|num)|cc.?(num|number|csc|exp)|\bcvc\b|\bcvv\b|\bcsc\b|security.?code|one.?time|\botp\b|verification.?code|passcode|\bssn\b|routing.?number|account.?number/i;
const SECRET_AUTOCOMPLETE = /cc-|one-time-code|password/;
const PAYMENT_FRAME =
  /stripe|braintree|adyen|paypal|squareup|recurly|chargebee|authorize\.net|checkout\.com|spreedly|payment|card.?(number|field|element)|\bcvc\b|\bcvv\b/i;
const CARD_NUMBER = /\b\d(?:[ -]?\d){12,18}\b/g;
const TEXT_NODES_CAP = 20_000;

function secretField(el: Element): boolean {
  if (el.localName !== 'input' && el.localName !== 'textarea') return false;
  if ((el.getAttribute('type') ?? '').toLowerCase() === 'password') return true;
  if (SECRET_AUTOCOMPLETE.test((el.getAttribute('autocomplete') ?? '').toLowerCase())) return true;
  const named = ['name', 'id', 'placeholder', 'aria-label', 'data-testid'].map(a => el.getAttribute(a) ?? '').join(' ');
  return SECRET_FIELD.test(named) || SECRET_FIELD.test(nameOf(el));
}

function paymentFrame(el: Element): boolean {
  let src = '';
  try {
    const u = new URL(el.getAttribute('src') ?? '', location.href);
    src = `${u.host}${u.pathname}`;
  } catch {
    // A frame with no address of its own.
  }
  return PAYMENT_FRAME.test(`${el.getAttribute('title') ?? ''} ${el.getAttribute('name') ?? ''} ${src}`);
}

/**
 * The boxes of `region` (a part of the screen) that a picture of it must not show, on the screen: fields for a
 * password, a card or a code, payment frames, and card numbers written in the page. Best effort: what is inside any
 * other embedded frame cannot be seen from here.
 */
export function maskBoxes(region: Box): Box[] {
  const boxes: Box[] = [];
  const add = (r: DOMRect | Box) => {
    const box = 'width' in r ? { x: r.left, y: r.top, w: r.width, h: r.height } : r;
    const inside = overlap(box, region);
    if (inside && boxes.length < 200) boxes.push(inside);
  };
  for (const el of document.querySelectorAll('input,textarea')) {
    if (!isOurs(el) && secretField(el)) add(el.getBoundingClientRect());
  }
  for (const el of document.querySelectorAll(FRAMES)) {
    if (!isOurs(el) && paymentFrame(el)) add(el.getBoundingClientRect());
  }
  if (document.body) {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    for (let seen = 0, node = walker.nextNode(); node && seen < TEXT_NODES_CAP; node = walker.nextNode(), seen++) {
      const text = node.nodeValue ?? '';
      if (text.length < 13) continue;
      CARD_NUMBER.lastIndex = 0;
      for (let match = CARD_NUMBER.exec(text); match; match = CARD_NUMBER.exec(text)) {
        const parent = node.parentElement;
        if (!parent || isOurs(parent) || parent.closest('script,style,noscript')) break;
        // A long id (an ad account, a campaign) stays readable; a card number does not.
        if (!cardLike(match[0])) continue;
        range.setStart(node, match.index);
        range.setEnd(node, match.index + match[0].length);
        for (const rect of range.getClientRects()) add(rect);
      }
    }
    range.detach();
  }
  return boxes.map(b => ({
    x: Math.floor(b.x) - 2,
    y: Math.floor(b.y) - 2,
    w: Math.ceil(b.w) + 4,
    h: Math.ceil(b.h) + 4,
  }));
}

/** A frame's own site, for the excerpt: the host only, since the rest of an address can hold a token. */
function frameHost(el: Element): string {
  if (!isFrame(el)) return '';
  try {
    return new URL(el.getAttribute('src') ?? el.getAttribute('data') ?? '', location.href).host;
  } catch {
    return '';
  }
}

/**
 * A little of the element's own markup and text, and of what is around it, kept with the comment so a pin whose
 * element is gone still says what it was on. Text; no typed value, no card number.
 */
export function excerptOf(el: Element): string {
  const host = frameHost(el);
  const attrs =
    EXCERPT_ATTRS.map(name => {
      const value = el.getAttribute(name);
      return value ? ` ${name}="${squash(value, 120).replace(/"/g, "'")}"` : '';
    }).join('') + (host ? ` from="${host}"` : '');
  const own = textOf(el);
  const around = contextOf(el);
  const heading = headingOf(el);
  return hideNumbers(
    [
      `<${el.localName}${attrs}>${own}</${el.localName}>`,
      heading ? `Under: ${heading}` : '',
      around && around !== own ? `In: ${around}` : '',
    ]
      .filter(Boolean)
      .join('\n'),
  ).slice(0, 1_200);
}

/** How many candidates are printed in full for one search; the rest are too unlike to matter. */
const FULL_PRINTS = 40;
const SAME_TAG_CAP = 5_000;

/**
 * The element an anchor was pinned to, on the page as it is now. Candidates: what its path points at, whatever
 * carries its lasting attributes, and the elements of its tag that say something like it (or, for an element that
 * says nothing, the first of its tag). Each is printed and scored; the surest one wins.
 */
export function findAnchor(anchor: PinAnchor): { el: Element | null; state: PinState; score: number } {
  // A shape drawn over no one element is kept on the body, and a page has one.
  if (anchor.tag === 'body' && document.body) return { el: document.body, state: 'found', score: 1 };
  const picked = new Set<Element>();
  const add = (el: Element | null | undefined) => {
    if (el && !isOurs(el) && el !== document.documentElement && el !== document.body) picked.add(el);
  };
  try {
    add(document.querySelector(anchor.css));
  } catch {
    // A path this page cannot parse names nothing here.
  }
  for (const [name, value] of Object.entries(anchor.attrs)) {
    if (name === 'type' || name === 'for') continue;
    try {
      const found = document.querySelectorAll(`[${name}="${CSS.escape(value)}"]`);
      for (let i = 0; i < found.length && i < 10; i++) add(found[i]);
    } catch {
      // An attribute value the selector cannot hold.
    }
  }

  const sameTag = document.getElementsByTagName(anchor.tag);
  const said = anchor.text || anchor.name;
  const byText = new Map<string, Element[]>();
  const close: Array<{ el: Element; near: number }> = [];
  for (let i = 0; i < sameTag.length && i < SAME_TAG_CAP; i++) {
    const el = sameTag[i];
    if (isOurs(el)) continue;
    const text = textOf(el);
    byText.set(text, [...(byText.get(text) ?? []), el]);
    const near = said ? Math.max(alike(anchor.text, text), anchor.name ? alike(anchor.name, nameOf(el)) : 0) : 0;
    if (said ? near > 0 : close.length < FULL_PRINTS) close.push({ el, near });
  }
  close
    .sort((a, b) => b.near - a.near)
    .slice(0, FULL_PRINTS)
    .forEach(c => add(c.el));

  const candidates = [...picked];
  const prints = candidates.map(el =>
    printOf(el, el.localName === anchor.tag ? (byText.get(textOf(el))?.indexOf(el) ?? 0) : 0),
  );
  const best = bestMatch(anchor, prints);
  return { el: best.index >= 0 ? candidates[best.index] : null, state: best.state, score: best.score };
}

/** Whether the element can be seen at all: it has a box, and no ancestor hides it. */
export function isShown(el: Element): boolean {
  if (!el.isConnected) return false;
  const rect = el.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return false;
  const style = getComputedStyle(el);
  return style.visibility !== 'hidden' && style.display !== 'none';
}

/**
 * The scrolling boxes around an element, nearest first: a pin is hidden while its point is scrolled out of one of
 * them, as the element itself is.
 */
export function clipsOf(el: Element): Element[] {
  const clips: Element[] = [];
  for (
    let node = el.parentElement;
    node && node !== document.body && node !== document.documentElement;
    node = node.parentElement
  ) {
    const style = getComputedStyle(node);
    if (/(auto|scroll|hidden|clip)/.test(`${style.overflowX} ${style.overflowY}`)) clips.push(node);
    if (clips.length >= 6) break;
  }
  return clips;
}
