// Instant commands (Aaron 2026-12-15): "scroll down", "go back", "next tab" and the like, typed or said on a voice
// call, are done at once by the extension itself. Before, each one went to the main agent, which takes about seven
// seconds a step. This file only reads the words: pure, no browser, no model. src/extension/instant.ts does them.
//
// The whole message has to be the command. "Go back to the campaigns page", "scroll down and read me the last row" or
// "refresh the numbers" ask for something else as well, so they are not matched and go to the main agent as before.
// Neither are words that could be the answer to something the agent asked ("Should the budget go up or down?" "Go
// down."; "Shall I go ahead?" "Go forward."; "In this tab or a new one?" "New tab."): a command missed here only takes
// as long as it did before, and one done by mistake leaves the agent waiting for an answer.

export type InstantCommand =
  /** `pages`: how far, in heights of what scrolls. */
  | { kind: 'scroll'; direction: 'up' | 'down'; pages: number }
  | { kind: 'scroll-to'; to: 'top' | 'bottom' }
  | { kind: 'back' }
  | { kind: 'forward' }
  | { kind: 'reload' }
  | { kind: 'tab'; step: 1 | -1 }
  | { kind: 'new-tab' }
  /** 0 is the page's normal size. */
  | { kind: 'zoom'; step: 1 | -1 | 0 };

/**
 * What came of it. `pass`: it could not be done here (a page extensions are kept out of, a site the person blocked, a
 * tab the agent works in), so the message goes to the main agent. The others say there was nothing left to do.
 */
export type InstantOutcome = 'done' | 'pass' | 'top' | 'bottom' | 'no-back' | 'no-forward' | 'one-tab';

/** The last instant command and when it was done, for "again" and "a bit more". */
export interface LastInstant {
  command: InstantCommand;
  at: number;
}

/** "Again" and "more" mean the last instant command for this long after it. */
export const REPEAT_MS = 15_000;

/** How far "scroll down" goes: most of a page, so the last lines stay in view. */
const USUAL = 0.8;
const LITTLE = 0.35;
const PAGE = 0.9;
const LOT = 2.5;
const MAX_PAGES = 10;

const MAX_WORDS = 14;

const COUNTS: Record<string, number> = { a: 1, one: 1, two: 2, three: 3, four: 4, five: 5, couple: 2 };

/** Words before a command that change nothing: "Okay Bash AI, can you please scroll down". */
const LEAD =
  /^(?:hey|hi|ok|okay|alright|all right|so|um|uh|and|then|now|please|just|bash ai|bash|can you|could you|would you|will you|can we|let's|go ahead and|i want you to|i need you to)\s+/;
/** The same after it: "scroll down for me please". */
const TAIL = /\s+(?:please|for me|now|thanks|thank you|real quick|again|bash ai|bash|okay|ok)$/;
/** "On this page" adds nothing to a scroll or a zoom, nor "of the page" to the bottom. */
const ON_PAGE = /\s+(?:(?:on|in|of) )?(?:the|this) (?:page|screen)$/;

function plain(text: string): string | null {
  const lower = text.toLowerCase().replace(/[’‘]/g, "'");
  // Anything that is not plain English words, numbers and sentence marks is not a command: an address, a quote, "@".
  if (/[^a-z0-9\s'.,!?…-]/.test(lower) || /\d[.,]\d|\w\.\w/.test(lower)) return null;
  // A question or a second sentence is a request of its own; "Scroll down. Please." is still one.
  let s = lower
    .replace(/[.,!?…-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s || s.split(' ').length > MAX_WORDS) return null;
  for (let before = ''; before !== s;) {
    before = s;
    s = s.replace(LEAD, '');
  }
  return s;
}

function strip(s: string): string {
  let out = s;
  for (let before = ''; before !== out;) {
    before = out;
    out = out.replace(TAIL, '');
  }
  return out;
}

/** How far "scroll down …" goes, from the words after the direction; null when they say something else. */
function amount(words: string): number | null {
  const w = words.trim();
  if (!w || /^(?:more|some more|some|further|farther)$/.test(w)) return USUAL;
  if (/^(?:just )?a (?:tiny |little )?(?:bit|little)(?: more| further)?$|^slightly$/.test(w)) return LITTLE;
  if (/^half (?:a|the) (?:page|screen)$/.test(w)) return 0.5;
  if (/^a lot(?: more)?$/.test(w)) return LOT;
  const counted =
    /^(a|one|two|three|four|five|\d{1,2}|a couple(?: of)?)(?: more)? (full page|page|screen|time)s?$/.exec(w);
  if (counted) {
    const word = counted[1].startsWith('a couple') ? 'couple' : counted[1];
    const n = COUNTS[word] ?? Number(word);
    if (!n) return null;
    return Math.min(MAX_PAGES, n * (counted[2] === 'time' ? USUAL : PAGE));
  }
  return null;
}

/**
 * The command a message is, or null when it is anything else. `last`: the last instant command, which "again", "more"
 * and "back up" go on from for fifteen seconds.
 */
export function instantCommand(
  text: string,
  last: LastInstant | null = null,
  now: number = Date.now(),
): InstantCommand | null {
  const whole = plain(text);
  if (!whole) return null;

  const recent = last && now - last.at < REPEAT_MS ? last.command : null;
  if (recent) {
    const repeated = again(whole, recent);
    if (repeated) return repeated;
  }

  const s = strip(whole);
  // Up and down. "Back" is only a word here: "scroll back up". "Go down" is a scroll only right after one.
  const onPage = s.replace(ON_PAGE, '');
  const scrolling = recent?.kind === 'scroll' || recent?.kind === 'scroll-to';
  const scroll = (
    scrolling
      ? /^(?:scroll|keep scrolling|page|go)(?: back)? (up|down)(?: (.+))?$/
      : /^(?:scroll|keep scrolling|page)(?: back)? (up|down)(?: (.+))?$/
  ).exec(onPage);
  if (scroll) {
    const direction = scroll[1] as 'up' | 'down';
    const rest = scroll[2] ?? '';
    if (/^all the way$/.test(rest) || /^(?:all the way )?to the (?:very )?(?:top|bottom|end)$/.test(rest)) {
      // "Scroll up to the bottom" is a slip of the tongue, or a mishearing: not guessed at.
      const named = /(top|bottom|end)$/.exec(rest)?.[1];
      const to = direction === 'up' ? 'top' : 'bottom';
      return named && (named === 'top') !== (to === 'top') ? null : { kind: 'scroll-to', to };
    }
    const pages = amount(rest);
    return pages === null ? null : { kind: 'scroll', direction, pages };
  }
  if (/^(?:scroll|keep scrolling|scroll (?:some )?more)$/.test(onPage))
    return { kind: 'scroll', direction: 'down', pages: USUAL };
  if (/^scroll all the way (?:back )?(?:up|down)$/.test(onPage))
    return { kind: 'scroll-to', to: onPage.endsWith('up') ? 'top' : 'bottom' };
  const edge = /^(?:(?:scroll|go|jump|take me)(?: all the way)?(?: back)? to|back to) the (?:very )?(top|bottom)$/.exec(
    onPage,
  );
  if (edge) return { kind: 'scroll-to', to: edge[1] as 'top' | 'bottom' };
  if (/^scroll (?:all the way )?to the (?:very )?end$/.test(onPage)) return { kind: 'scroll-to', to: 'bottom' };

  // The tab's own history. "Previous page" and "next page" are left to the agent: in a list they are its page buttons.
  // So is "refresh it": it may be a brief or a report.
  if (/^(?:go back|take me back|(?:go )?back (?:one|a) page|go back to the (?:previous|last) page)$/.test(s))
    return { kind: 'back' };
  if (/^(?:go )?forward (?:one|a) page$/.test(s)) return { kind: 'forward' };
  if (/^(?:reload|(?:reload|refresh) (?:the |this |my )?(?:page|tab|screen|browser))$/.test(s))
    return { kind: 'reload' };

  const tab =
    /^(?:(?:go|switch|move|change|jump)(?: over)? to |open |show me )?(?:the )?(next|previous|prev) tab(?: over)?$/.exec(
      s,
    );
  if (tab) return { kind: 'tab', step: tab[1] === 'next' ? 1 : -1 };
  if (/^(?:open|create|make)(?: up)? (?:a |another )?(?:new |blank |new blank |empty )tab$|^open another tab$/.test(s))
    return { kind: 'new-tab' };

  const zoom = /^zoom (in|out)(?: more| a (?:little |tiny )?bit| a little)?(?: more)?$/.exec(onPage);
  if (zoom) return { kind: 'zoom', step: zoom[1] === 'in' ? 1 : -1 };
  if (/^(?:reset (?:the )?zoom|zoom (?:back )?to (?:normal|100|one hundred)|normal zoom)$/.test(s))
    return { kind: 'zoom', step: 0 };
  return null;
}

/** "Again", "a bit more", "back up": what they mean right after an instant command. */
function again(s: string, recent: InstantCommand): InstantCommand | null {
  if (/^(?:again|once more|one more time|one more|do (?:it|that) again|same again)(?: please)?$/.test(s))
    return recent.kind === 'scroll-to' || (recent.kind === 'zoom' && recent.step === 0) || recent.kind === 'new-tab'
      ? null
      : recent;
  if (recent.kind !== 'scroll' && recent.kind !== 'scroll-to' && recent.kind !== 'zoom') return null;
  const w = strip(s);
  if (recent.kind !== 'zoom') {
    // "Back up" is also what one does with files; after a scroll it is the page.
    const turn = /^(?:back )?(up|down)$/.exec(w);
    if (turn) return { kind: 'scroll', direction: turn[1] as 'up' | 'down', pages: USUAL };
  }
  if (recent.kind === 'scroll-to') return null;
  const little = /^(?:just )?a (?:tiny |little )?(?:bit|little) (?:more|further)$/.test(w);
  if (!little && !/^(?:more|some more|keep going|keep scrolling|further|a lot more)$/.test(w)) return null;
  if (recent.kind === 'zoom') return recent.step ? recent : null;
  return { ...recent, pages: little ? LITTLE : w === 'a lot more' ? LOT : Math.max(USUAL, recent.pages) };
}
