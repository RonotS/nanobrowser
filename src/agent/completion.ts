// Verification debt: the agent must not claim success for an action whose outcome it has not seen. An action's result
// normally shows the page after it (observe: 'diff'), so debt arises only when the result does not show what the action
// did, and only evidence about the tab afterwards clears it.
import type { Result } from '@src/browser-control';
import type { DebtItem } from '@src/store/types';
import { PAGE_ACTIONS } from './tools';

export interface DebtEntry extends DebtItem {
  /** The tab's revision when the action's result was read; a later page state must be newer. */
  rev: number;
}

/** Whether a page action's result leaves its outcome unseen. */
export function createsDebt(tool: string, result: Result | undefined): boolean {
  if (!PAGE_ACTIONS.has(tool) || !result) return false;
  if (!result.ok) return result.error?.delivered === true || result.error?.delivered === 'unknown';
  const r = result.receipt;
  if (r?.dispatched === 'unknown') return true;
  if (result.pageError || result.pending?.length) return true;
  if (
    r &&
    (r.effect.verdict === 'none' || r.effect.verdict === 'unattributable') &&
    r.postcondition?.status !== 'met'
  ) {
    return true;
  }
  if (r?.postcondition?.status === 'unmet') return true;
  return false;
}

/** A label for the refusal and the final answer: "click button «Submit» on tab 12". */
export function debtLabel(tool: string, result: Result | undefined, tabId: number): string {
  const target = result?.receipt?.target ?? (result?.error ? result.error.code : '');
  return `${tool}${target ? ` ${target}` : ''} on tab ${tabId}`;
}

/** Whether a later result on the tab is evidence of its state after the action. */
export function clearsDebt(tool: string, result: Result, item: DebtEntry): boolean {
  if (!result.ok || result.pageError) return false;
  const page = result.page;
  if (['snapshot', 'find', 'read', 'screenshot'].includes(tool)) {
    // A read of the same tab that succeeds takes a new capture after any dispatched action.
    return (page?.tabId ?? item.tabId) === item.tabId;
  }
  if (tool === 'wait') {
    const met = (result.data as { met?: string } | undefined)?.met;
    if (met && met !== 'time') return (page?.tabId ?? item.tabId) === item.tabId;
  }
  if (
    page &&
    page.tabId === item.tabId &&
    (page.changed === 'diff' || page.changed === 'full') &&
    page.rev > item.rev
  ) {
    return true;
  }
  return result.receipt?.postcondition?.status === 'met' && page?.tabId === item.tabId;
}

/** The refusal of done(success) while debt is left. */
export function refusal(open: DebtEntry[]): string {
  return `refused: you have not seen the result of ${open.length === 1 ? 'this action' : 'these actions'}: ${open
    .map(d => d.label)
    .join(
      '; ',
    )}. Observe the page (snapshot, find or read) to verify, then call done again, or call done with "partial".`;
}

/** Asks for the check an answer in plain text went without. The answer in `done` then takes its place (`repeats`). */
export function plainEndingNote(open: DebtEntry[]): string {
  return `you answered, but you have not seen the result of ${open.length === 1 ? 'this action' : 'these actions'}: ${open
    .map(d => d.label)
    .join(
      '; ',
    )}. Observe the page (snapshot, find or read) to verify, then call done with an honest outcome. Its summary takes the place of your answer: give the whole answer, corrected where the page shows something else.`;
}

const contentWords = (text: string) =>
  new Set((text.toLowerCase().match(/[\p{L}\p{N}$%.']+/gu) ?? []).filter(w => w.length >= 4));

/**
 * Whether the final answer says an earlier one again, so only the final one is kept on screen. A final answer that
 * only adds to it ("Checked: it was saved") does not, and both stay. The team's 23 repeated answers held 66% to 100%
 * of the first one's words.
 */
export function repeats(before: string, final: string): boolean {
  const first = contentWords(before);
  if (!first.size) return false;
  const again = contentWords(final);
  return [...first].filter(w => again.has(w)).length / first.size >= 0.6;
}

/** The lines the final answer adds for actions that can never be verified. */
export function unverifiedLines(items: DebtEntry[]): string[] {
  return items.filter(d => d.state === 'unverifiable').map(d => `${d.label}: not verified, the tab closed.`);
}

/** Words that make a closing "I'll …" an offer or a condition, not a step left undone. */
const NOT_A_STEP =
  /\b(let me know|next time|if\b|whenever|should you|when you(?:'|’)re ready|when you are ready|once you|tomorrow|later today|keep (?:you|an eye)|stand by|wait for your)/i;

/** A sentence that starts by saying what the agent is about to do. */
const NEXT_STEP =
  /^(?:(?:now|next|then|so|ok(?:ay)?|alright|all right|and|first|after that|right)[,:]?\s+)*(?:i(?:'|’)ll|i will|i(?:'|’)m going to|i am going to|i(?:'|’)m about to|let me|i(?:'|’)m (?:now |just )?(?:checking|opening|counting|looking|reading|pulling|scrolling|switching|starting|moving|working|verifying|confirming|going))\b/i;

/**
 * The sentence a final answer ends on when it says what the agent will do next instead of what it found ("I'll check
 * that no active client is left unassigned."), or null. In Aaron's first call on Opus-era Bash AI (2026-12-03) three
 * runs ended this way: the voice read the promise out, nothing more happened, and he had to say "you didn't follow
 * through". A question, an offer ("if you want") or "let me know" is a fine way to end.
 */
export function announcedNextStep(text: string): string | null {
  const lines = text
    .split('\n')
    .map(l =>
      l
        .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '')
        .replace(/[*_`]/g, '')
        .trim(),
    )
    .filter(Boolean);
  const last = lines[lines.length - 1];
  if (!last) return null;
  const sentences = last.split(/(?<=[.!?…])\s+/).filter(Boolean);
  const sentence = (sentences[sentences.length - 1] ?? '').trim();
  if (!sentence || /\?\s*["”')]*$/.test(sentence) || NOT_A_STEP.test(sentence)) return null;
  return NEXT_STEP.test(sentence) ? sentence : null;
}

/** The refusal of a done whose answer ends on a step it has not taken. */
export function nextStepRefusal(sentence: string): string {
  return `refused: your answer ends with what you will do next ("${sentence}"), but done ends the run and nothing happens after it. Do that step now, then call done with what you found; or call done again saying plainly what was and was not done.`;
}
