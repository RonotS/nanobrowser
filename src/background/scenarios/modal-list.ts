// Scenarios for a modal with a long scrolling list (fixtures/pages/d-modal-list.html), from a real run on 2026-12-03:
// an "assign clients" modal whose rows are labels around screen-reader-only checkboxes (Tailwind `sr-only`), in a list
// without a role. `set` and `click` on a row's checkbox failed, `scroll` with a row as target "did nothing", and a
// plain `scroll` with the modal open reported no movement while the list moved. Each scenario checks one of these is
// closed; the last two check a plain checkbox and a plain page scroll behave as before.
import type { FindMatch, Result } from '@src/browser-control';
import { FIXTURE_ORIGIN } from '../fixtures-config';
import { evaluate, sleep } from '../checks/helpers';
import { defineScenario, outcome } from './registry';
import type { ScenarioContext } from './registry';
import { refOf } from './set-c';

const PAGE = `${FIXTURE_ORIGIN}/d-modal-list.html`;

interface Offsets {
  list: number;
  listMax: number;
  page: number;
  pageMax: number;
}

const err = (r: Result) => (r.ok ? 'ok' : `${r.error?.code}/${r.error?.delivered}: ${r.error?.message}`);
const offsets = (tabId: number) => evaluate<Offsets>(tabId, undefined, 'window.offsets()');
const ticked = (tabId: number) => evaluate<string[]>(tabId, undefined, 'window.ticked()');
const changes = (tabId: number) => evaluate<string[]>(tabId, undefined, 'window.changes');
const signals = (r: Result) => r.receipt?.effect.signals.join(' · ') ?? '';
/** The list, named by its ref when the session was shown one, else by its classes. */
const LIST = /\] scrollable |overflow-y-auto/;
const receipt = (r: Result) =>
  r.ok ? `${r.receipt?.effect.verdict}; target ${r.receipt?.target}; signals ${signals(r)}` : err(r);

async function openPage(ctx: ScenarioContext, query = ''): Promise<number> {
  const tabId = await ctx.open(`${PAGE}${query}`);
  await sleep(200);
  return tabId;
}

/** The ref of a client's checkbox, found by name as the agent did (most rows are outside the snapshot's window). */
async function rowRef(ctx: ScenarioContext, n: number): Promise<string> {
  const name = `Acme Bath ${String(n).padStart(3, '0')}`;
  const r = (await ctx.call('find', { role: 'checkbox', name })) as Result<FindMatch[]>;
  const match = r.data?.find(m => m.line.includes(name));
  if (!match) throw new Error(`find gave no checkbox for ${name}: ${r.ok ? JSON.stringify(r.data) : err(r)}`);
  return match.ref;
}

defineScenario({
  id: 'ML-set-far-row',
  set: 'D',
  title: 'in the open modal, set the checkbox of "Acme Bath 120", far below the visible part of the list, to true',
  covers:
    'a screen-reader-only checkbox is set through its label, which is scrolled into view in the list; only that box changes',
  async run(ctx) {
    const tabId = await openPage(ctx);
    const r = await ctx.call('set', { target: { ref: await rowRef(ctx, 120) }, value: true });
    const t = await ticked(tabId);
    const c = await changes(tabId);
    return outcome(
      'ok, postcondition met; only c120 is ticked, by one change event',
      `${err(r)}; postcondition ${r.receipt?.postcondition?.status}; ticked ${JSON.stringify(t)}; changes ${JSON.stringify(c)}`,
      r.ok && r.receipt?.postcondition?.status === 'met' && t.join() === 'c120' && c.join() === 'c120:on',
    );
  },
});

defineScenario({
  id: 'ML-set-batch',
  set: 'D',
  title: 'in the open modal, set the checkboxes of rows 5, 60, 120 and 150 to true, one after another',
  covers: 'each set scrolls its own row into view; none fails, and no other box changes',
  async run(ctx) {
    const tabId = await openPage(ctx);
    const results: string[] = [];
    let allOk = true;
    for (const n of [5, 60, 120, 150]) {
      const r = await ctx.call('set', { target: { ref: await rowRef(ctx, n) }, value: true });
      allOk &&= r.ok && r.receipt?.postcondition?.status === 'met';
      results.push(`${n}: ${err(r)}`);
    }
    const t = await ticked(tabId);
    return outcome(
      'all four ok; exactly c005, c060, c120, c150 are ticked',
      `${results.join('; ')}; ticked ${JSON.stringify(t)}`,
      allOk && t.join() === 'c005,c060,c120,c150',
    );
  },
});

defineScenario({
  id: 'ML-click-far-row',
  set: 'D',
  title: 'in the open modal, click the checkbox of "Acme Bath 130" by its ref',
  covers: 'click takes the same path as set: through the label, scrolled into view in the list',
  async run(ctx) {
    const tabId = await openPage(ctx);
    const r = await ctx.call('click', { target: { ref: await rowRef(ctx, 130) } });
    await sleep(100);
    const t = await ticked(tabId);
    return outcome('ok; only c130 is ticked', `${err(r)}; ticked ${JSON.stringify(t)}`, r.ok && t.join() === 'c130');
  },
});

defineScenario({
  id: 'ML-scroll-row-page',
  set: 'D',
  title: 'in the open modal, scroll by one page with the checkbox of "Acme Bath 003" (a visible row) as target',
  covers: 'scroll measures the element that scrolls (the list around the target), reports it moved and names it',
  async run(ctx) {
    const tabId = await openPage(ctx);
    const before = await offsets(tabId);
    const r = await ctx.call('scroll', { target: { ref: await rowRef(ctx, 3) }, by: { pages: 1 } });
    const after = await offsets(tabId);
    return outcome(
      'ok, verdict changed, a signal names the list (its ref, or div.flex-1.overflow-y-auto) with its offset; the list moved, the page did not',
      `${receipt(r)}; list ${before.list} → ${after.list}; page ${before.page} → ${after.page}`,
      r.ok &&
        r.receipt?.effect.verdict === 'changed' &&
        LIST.test(signals(r)) &&
        /offset 0 → \d+ px/.test(signals(r)) &&
        after.list > 100 &&
        after.page === before.page,
    );
  },
});

defineScenario({
  id: 'ML-scroll-row-bottom',
  set: 'D',
  title: 'in the open modal, scroll to the bottom with the checkbox of "Acme Bath 003" as target',
  covers: 'to: "bottom" on an element inside a list scrolls the list to its end and says so',
  async run(ctx) {
    const tabId = await openPage(ctx);
    const r = await ctx.call('scroll', { target: { ref: await rowRef(ctx, 3) }, to: 'bottom' });
    const after = await offsets(tabId);
    return outcome(
      'ok, verdict changed, "end reached"; the list is at its end; the page did not move',
      `${receipt(r)}; list ${after.list} of ${after.listMax}; page ${after.page}`,
      r.ok &&
        r.receipt?.effect.verdict === 'changed' &&
        (r.receipt?.effect.signals ?? []).includes('end reached') &&
        after.list >= after.listMax - 1 &&
        after.page === 0,
    );
  },
});

defineScenario({
  id: 'ML-scroll-no-target',
  set: 'D',
  title: 'with the modal open, scroll by one page with no target (the list is under the middle of the viewport)',
  covers: 'a scroll with no target measures what is under the wheel, and the receipt names it',
  async run(ctx) {
    const tabId = await openPage(ctx);
    const r = await ctx.call('scroll', {});
    const after = await offsets(tabId);
    return outcome(
      'ok, verdict changed; the receipt names the list, not the page; the list moved, the page did not',
      `${receipt(r)}; list ${after.list}; page ${after.page}`,
      r.ok &&
        r.receipt?.effect.verdict === 'changed' &&
        LIST.test(`${r.receipt?.target} ${signals(r)}`) &&
        after.list > 100 &&
        after.page === 0,
    );
  },
});

defineScenario({
  id: 'ML-scroll-chain',
  set: 'D',
  title: 'with the modal open and its list already at its end, scroll down by one page with no target',
  covers: 'when the wheel passes from the list to the page (scroll chaining) the receipt says what moved, truthfully',
  async run(ctx) {
    const tabId = await openPage(ctx);
    await evaluate(tabId, undefined, `document.getElementById('list').scrollTop = 1e6; 1`);
    await sleep(100);
    const before = await offsets(tabId);
    const r = await ctx.call('scroll', {});
    const after = await offsets(tabId);
    const pageMoved = after.page !== before.page;
    const said = signals(r);
    // Whichever Chrome does, the receipt must agree with it: the page named as moved when it moved, nothing otherwise.
    const truthful = pageMoved
      ? r.receipt?.effect.verdict === 'changed' && /the page/.test(said)
      : r.receipt?.effect.verdict === 'none';
    return outcome(
      'ok; the list stays at its end; the receipt names the page as what moved if it moved, else says nothing moved',
      `${receipt(r)}; list ${before.list} → ${after.list}; page ${before.page} → ${after.page}`,
      r.ok && after.list === before.list && !!truthful,
    );
  },
});

defineScenario({
  id: 'ML-scroll-bottom-already',
  set: 'D',
  title:
    'with the modal open and its list at its end, scroll to the bottom with the checkbox of "Acme Bath 150" as target',
  covers: 'a box already at the edge asked for gets no wheel, so the page behind the modal does not move',
  async run(ctx) {
    const tabId = await openPage(ctx);
    await evaluate(tabId, undefined, `document.getElementById('list').scrollTop = 1e6; 1`);
    await sleep(100);
    const before = await offsets(tabId);
    const r = await ctx.call('scroll', { target: { ref: await rowRef(ctx, 150) }, to: 'bottom' });
    const after = await offsets(tabId);
    return outcome(
      'ok, nothing dispatched, verdict none, "end reached" and "already at the end"; neither the list nor the page moved',
      `${receipt(r)}; dispatched ${r.receipt?.dispatched}; list ${before.list} → ${after.list}; page ${before.page} → ${after.page}`,
      r.ok &&
        r.receipt?.dispatched === false &&
        r.receipt.effect.verdict === 'none' &&
        r.receipt.effect.signals.includes('end reached') &&
        /already at the end/.test(signals(r)) &&
        after.list === before.list &&
        after.page === before.page,
    );
  },
});

defineScenario({
  id: 'ML-plain-checkbox',
  set: 'D',
  title: 'with the modal closed, set the visible checkbox "Show archived members" to true, then click it',
  covers: 'a plain visible checkbox is set and clicked on its own box, as before',
  async run(ctx) {
    const tabId = await openPage(ctx, '?modal=closed');
    const snap = await ctx.call('snapshot');
    const ref = refOf(snap, /checkbox "Show archived members"/);
    const on = await ctx.call('set', { target: { ref }, value: true });
    const checked = await evaluate<boolean>(tabId, undefined, `document.getElementById('show-archived').checked`);
    const off = await ctx.call('click', { target: { ref } });
    const unchecked = await evaluate<boolean>(tabId, undefined, `!document.getElementById('show-archived').checked`);
    return outcome(
      'set ok (met) and checked; click ok and unchecked',
      `set ${err(on)} ${on.receipt?.postcondition?.status}; checked ${checked}; click ${err(off)}; unchecked ${unchecked}`,
      on.ok && on.receipt?.postcondition?.status === 'met' && checked && off.ok && unchecked,
    );
  },
});

defineScenario({
  id: 'ML-plain-page-scroll',
  set: 'D',
  title: 'with the modal closed, scroll the page by one page, to the bottom and to the top',
  covers: 'a plain page scroll keeps its receipt: target "page", the offset, "end reached", "top reached"',
  async run(ctx) {
    const tabId = await openPage(ctx, '?modal=closed');
    const page = await ctx.call('scroll', {});
    const moved = await offsets(tabId);
    const bottom = await ctx.call('scroll', { to: 'bottom' });
    const top = await ctx.call('scroll', { to: 'top' });
    const lines = [page, bottom, top].map(receipt);
    return outcome(
      'target "page" each time; one signal "offset 0 → N px" for the page; then "end reached"; then "top reached"',
      `${lines.join(' | ')}; page offset after the first ${moved.page}`,
      [page, bottom, top].every(r => r.ok && r.receipt?.target === 'page') &&
        page.receipt?.effect.verdict === 'changed' &&
        page.receipt.effect.signals.length === 1 &&
        /^offset 0 → \d+ px$/.test(page.receipt.effect.signals[0]) &&
        moved.page > 100 &&
        (bottom.receipt?.effect.signals ?? []).includes('end reached') &&
        (top.receipt?.effect.signals ?? []).includes('top reached'),
    );
  },
});
