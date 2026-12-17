// Smooth streaming: an answer's text arrives in bursts (the model's chunks, and the worker's 50 ms batches), so the
// panel reveals what has arrived at an even pace instead of jumping chunk by chunk. The pace rises with the backlog, so
// the reveal never falls behind for long (about a third of a second at most), and it carries on from the streaming
// view into the finished answer, so the end does not jump either. A reply or a helper's card that arrives whole while
// the panel is open reveals the same way. Answers loaded from the history show at once, and so does everything with
// reduced motion. While text is still revealing, its Markdown is shown as it will be (settleMarkdown), so no table,
// code block, link or bold flashes as raw syntax first.
import { memo, useEffect, useRef, useState } from 'react';
import { Markdown } from './Markdown';
import { settleMarkdown } from './settle-markdown';

/** Characters a second: at least a steady typing pace, and fast enough to clear any backlog in ~0.3 s. */
export function revealRate(backlog: number): number {
  return Math.max(90, backlog * 3.5);
}

/** How many characters to show after `dtMs`, from `shown`, towards `total`. Fractions carry over between frames. */
export function nextShown(shown: number, total: number, dtMs: number): number {
  if (shown >= total) return total;
  const backlog = total - shown;
  return Math.min(total, shown + (revealRate(backlog) * Math.max(0, dtMs)) / 1000);
}

/**
 * The first `count` characters of a text, never ending halfway through an emoji (or any character outside the basic
 * plane, stored as two halves): half of one draws as a broken box for a frame.
 */
export function revealCut(text: string, count: number): string {
  let n = Math.max(0, Math.min(Math.floor(count), text.length));
  if (n > 0 && n < text.length) {
    const code = text.charCodeAt(n - 1);
    if (code >= 0xd800 && code <= 0xdbff) n -= 1;
  }
  return text.slice(0, n);
}

/**
 * The part of `text` to show, with the web address at its end whole as far as it has arrived: an address shown letter by
 * letter would be a link to half of it until the rest is in.
 */
export function wholeAddress(visible: string, text: string): string {
  const word = visible.slice(Math.max(visible.lastIndexOf(' '), visible.lastIndexOf('\n')) + 1);
  if (visible.length >= text.length || !/https?:\/\//i.test(word)) return visible;
  return visible + /^\S*/.exec(text.slice(visible.length))![0];
}

/**
 * How far each text has been revealed in this panel, by id, so a reply carries on where its streaming view stopped.
 * Every text shown here is in it from its first render.
 */
const revealed = new Map<string, number>();

const motionQuery = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
const reducedMotion = () => motionQuery?.matches ?? false;

/**
 * A reply or a helper's card that just arrived whole (a `message_end` the panel had not shown): it reveals from its
 * start. One already shown, streamed or loaded from the history, is left as it is.
 */
export function revealOnArrival(id: string): void {
  if (!revealed.has(id) && !reducedMotion()) revealed.set(id, 0);
}

/** The part of `text` to show now. `streaming`: the text is still arriving, so it starts from nothing. */
export function useSmoothText(id: string, text: string, streaming: boolean): string {
  const shown = useRef<number | null>(null);
  if (shown.current === null) {
    shown.current = reducedMotion() ? text.length : (revealed.get(id) ?? (streaming ? 0 : text.length));
    revealed.set(id, shown.current);
  }
  const [, render] = useState(0);
  const target = useRef(text.length);
  target.current = text.length;
  const behind = shown.current < text.length;

  // The frame loop runs only while the reveal is behind; text that arrives meanwhile moves its target.
  useEffect(() => {
    if (!behind || reducedMotion()) return;
    let frame = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const at = shown.current ?? 0;
      const next = nextShown(at, target.current, now - last);
      last = now;
      shown.current = next;
      revealed.set(id, next);
      if (Math.floor(next) !== Math.floor(at)) render(n => n + 1);
      if (next < target.current) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [id, behind]);

  if (reducedMotion()) return text;
  // A text rewritten shorter shows as it is.
  if (shown.current > text.length) shown.current = text.length;
  return revealCut(text, shown.current);
}

/** An answer's Markdown, revealed smoothly while it streams or just arrived; unchanged once it has all shown. */
export const SmoothMarkdown = memo(function SmoothMarkdown({
  id,
  text,
  streaming,
}: {
  id: string;
  text: string;
  streaming: boolean;
}) {
  const visible = wholeAddress(useSmoothText(id, text, streaming), text);
  return <Markdown text={streaming || visible.length < text.length ? settleMarkdown(visible) : visible} />;
});

/** Plain text revealed at the same pace, for words that arrive as they are spoken. */
export function SmoothPlainText({ id, text }: { id: string; text: string }) {
  return <>{useSmoothText(id, text, true)}</>;
}
