// Page comments, the part that reads the page: printing an element the way an anchor keeps it, taking the anchor
// and the text excerpt of an element a person picked, and finding an anchor's element again on a page that changed
// (the rules and the scores: src/store/pin-anchor.ts). It runs in the page, in the extension's world, in the top
// frame only: an element inside an embedded frame cannot be picked, and one inside a shadow root is taken as its
// host.
//
// Nothing a person typed is ever read: a field's value is not part of its print, and the excerpt keeps no `value`.
import { PRINT_LIMITS, alike, bestMatch, hideNumbers, lastingId, squash } from '@src/store/pin-anchor';
import type { ElementPrint, PinAnchor, PinState } from '@src/store/pin-anchor';

/** The layer's own host element carries this, so the page's elements are never mistaken for it. */
export const LAYER_ATTR = 'data-bash-ai-comments';

const HEADINGS = 'h1,h2,h3,h4,h5,h6,[role="heading"]';
const AROUND = 'tr,li,[role="row"],[role="listitem"],article,fieldset,form,dialog,[role="dialog"],section';
const PRESSABLE = 'button,a[href],[role="button"],[role="link"],[role="tab"],[role="menuitem"],summary';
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

/**
 * A little of the element's own markup and text, and of what is around it, kept with the comment so a pin whose
 * element is gone still says what it was on. Text, never a picture; no typed value, no card number.
 */
export function excerptOf(el: Element): string {
  const attrs = EXCERPT_ATTRS.map(name => {
    const value = el.getAttribute(name);
    return value ? ` ${name}="${squash(value, 120).replace(/"/g, "'")}"` : '';
  }).join('');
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
