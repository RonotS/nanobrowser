// What a scroll did, from the scroll chain measured before and after: the wheel scrolls the nearest scrolling box over
// the pointer, and passes to the next one up when that box is already at its end (scroll chaining). The receipt says
// which of them moved, so a list that scrolled is not reported as a page that did not, and the reverse.
import type { ScrollLink } from '../../probe';

/** The box's offset is at the end of its content, within a pixel. */
export function atEnd(link: ScrollLink): boolean {
  return link.top + link.clientHeight >= link.height - 1;
}

/** The box's offset is at its start. */
export function atStart(link: ScrollLink): boolean {
  return link.top <= 0;
}

/** The offsets of every box of a chain, to tell when a smooth scroll has stopped. */
export function chainOffsets(chain: ScrollLink[]): string {
  return chain.map(l => `${l.id}:${l.top}:${l.left}`).join(' ');
}

/** The box a scroll aims at: the nearest box of the chain measured before it, found again by its id. */
export function primaryOf(chain: ScrollLink[], id: number): ScrollLink {
  return chain.find(l => l.id === id) ?? chain[0];
}

export interface ScrollMove {
  link: ScrollLink;
  before: ScrollLink;
  after: ScrollLink;
}

/** The boxes of the chain whose offset changed, nearest first. */
export function movedLinks(before: ScrollLink[], after: ScrollLink[]): ScrollMove[] {
  const moves: ScrollMove[] = [];
  for (const b of before) {
    const a = after.find(l => l.id === b.id);
    if (a && (a.top !== b.top || a.left !== b.left)) moves.push({ link: b, before: b, after: a });
  }
  return moves;
}

export interface ScrollEffectOptions {
  /** The vertical delta that was asked for: its sign says which end counts. */
  deltaY: number;
  /**
   * The id of the box the receipt's target already names (the target container itself, or the page for a scroll with
   * no target): its offset is given without a name. Any other box is named.
   */
  named?: number;
  /** A box's name for a signal: its ref, or a description of the element; "the page" for the page. */
  nameOf: (link: ScrollLink) => string;
}

/**
 * The effect of a scroll: "changed" when any box of the chain moved. The first signal is the offset of the box the
 * scroll aimed at (the nearest one, measured before), then whether its end or top was reached, then every other box
 * that moved: "too" when the nearest moved as well, "instead" when the wheel passed over it.
 */
export function scrollEffect(
  before: ScrollLink[],
  after: ScrollLink[],
  options: ScrollEffectOptions,
): { verdict: 'changed' | 'none'; signals: string[]; moved: ScrollMove[] } {
  const primary = before[0];
  const now = primaryOf(after, primary.id);
  const moved = movedLinks(before, after);
  const offset = (b: ScrollLink, a: ScrollLink) => `offset ${Math.round(b.top)} → ${Math.round(a.top)} px`;
  const signals = [
    primary.id === options.named ? offset(primary, now) : `${options.nameOf(primary)}: ${offset(primary, now)}`,
  ];
  if (options.deltaY > 0 && atEnd(now)) signals.push('end reached');
  if (options.deltaY < 0 && atStart(now)) signals.push('top reached');
  const primaryMoved = moved.some(m => m.link.id === primary.id);
  for (const m of moved) {
    if (m.link.id === primary.id) continue;
    signals.push(`${options.nameOf(m.link)} moved ${primaryMoved ? 'too' : 'instead'}: ${offset(m.before, m.after)}`);
  }
  return { verdict: moved.length ? 'changed' : 'none', signals, moved };
}
