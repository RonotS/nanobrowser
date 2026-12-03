// Pointer actions: click, hover, scroll.
// Pipeline: resolve and revalidate → actionability (all retries here) → dispatch once → receipt and page state.
import { LayerError } from '../../protocol/errors';
import type { ClickArgs, HoverArgs, ScrollArgs, Target } from '../../protocol/schemas';
import type { ActionReceipt } from '../../protocol/results';
import type { ScrollLink } from '../../probe';
import type { ToolContext, ToolOutcome } from '../controller';
import { resolveTarget } from '../interaction/resolve';
import type { ResolvedTarget } from '../interaction/resolve';
import { waitForActionable } from '../interaction/actionability';
import { dispatchClick, dispatchHover, dispatchWheel } from '../interaction/pointer';
import { withEvidence } from '../interaction/evidence';
import { preflightNavigation } from '../interaction/preflight';
import { classifyOn, gateTarget } from '../interaction/gate';
import type { GateResult } from '../interaction/gate';
import { checkCancelled } from '../controller';
import type { DialogInfo } from '../interaction/pointer';
import { withPageState } from './navigate';
import { dialogDetail, quote } from '../text';
import { nodeAtViewportPoint } from '../geometry';
import type { Point } from '../geometry';
import type { FrameRecord } from '../ports';
import { shownName } from '../refs';
import { atEnd, atStart, chainOffsets, movedLinks, primaryOf, scrollEffect } from '../interaction/scroll-report';

/** Runs fn with a resolved target and always releases the probe's handle on it. */
export async function withTarget<T>(
  ctx: ToolContext,
  target: Target,
  fn: (t: ResolvedTarget) => Promise<T>,
): Promise<T> {
  const resolved = await resolveTarget(ctx, target);
  if (ctx.signal?.aborted) {
    await ctx.tab().probe?.release(resolved.frame, resolved.objectId);
    checkCancelled(ctx);
  }
  try {
    return await fn(resolved);
  } finally {
    await releaseTarget(ctx, resolved);
  }
}

/**
 * Releases the probe's handle on a target. A dialog the action opened blocks the renderer, and the command would
 * only be answered when the dialog closes: it is sent and not waited for, so the result is not held back.
 */
export async function releaseTarget(ctx: ToolContext, target: ResolvedTarget): Promise<void> {
  const released = ctx.tab().probe?.release(target.frame, target.objectId);
  if (!ctx.tab().dialog) await released;
}

/** Blocks every action while a modal is open on the tab. */
export function assertNoModal(ctx: ToolContext): void {
  const pending = ctx.tab().pending;
  if (pending.length) {
    throw new LayerError('MODAL_PENDING', `A ${pending[0].kind} is open on this tab: ${pending[0].detail}`);
  }
}

export function recordDialog(ctx: ToolContext, dialog: DialogInfo): string {
  const detail = dialogDetail(dialog);
  ctx.tab().pending.push({ kind: 'dialog', detail });
  return detail;
}

const FRAME_TAGS = ['iframe', 'frame', 'object', 'embed'];

export async function click(ctx: ToolContext, args: ClickArgs): Promise<ToolOutcome> {
  assertNoModal(ctx);
  return withTarget(ctx, args.target, async first => {
    const prepare = async (target: ResolvedTarget) => {
      const actionable = await waitForActionable(ctx, target, { pointer: true, budgetMs: args.timeoutMs });
      // A click on a frame element lands on whatever the frame shows at that point, which nobody classified.
      if (FRAME_TAGS.includes(actionable.state.tag)) {
        throw new LayerError(
          'NOT_INTERACTABLE',
          `${target.description} is a frame: a click on it would land on its content. Click an element inside it by its own ref.`,
        );
      }
      // Policy layer 2: a link or submit button whose destination is not allowed is refused before dispatch.
      await preflightNavigation(ctx, target.frame, target.objectId, 'activate', target.description);
      return { target, actionable };
    };
    const prepared = await prepare(first);
    // One approval is for one activation: a double or triple click on a sensitive target is refused before
    // the user is asked, since the prompt would describe one click.
    if ((args.count ?? 1) > 1 && ctx.session.confirmPolicy !== 'never') {
      const judged = await classifyOn(ctx, {
        mode: 'activate',
        frame: first.frame,
        objectId: first.objectId,
        name: first.record.print.name,
        shown: first.record.print.shown,
        role: first.record.print.role,
      });
      if (judged.category) {
        throw new LayerError(
          'INVALID_ARGUMENT',
          `${first.description} is a ${judged.category} action (${judged.reason}); it can be clicked once per call, not ${args.count} times. Nothing was dispatched.`,
        );
      }
    }
    // The confirmation gate runs after actionability; an approval revalidates and re-checks the target.
    const { state, gate } = await gateTarget(
      ctx,
      prepared,
      { action: 'click', mode: 'activate', intent: args.intent },
      prepare,
    );
    const { target, actionable } = state;
    try {
      checkCancelled(ctx);
      // The page may have changed what the target does between the check above and the gate's own classification.
      if ((args.count ?? 1) > 1 && gate.category) {
        throw new LayerError(
          'INVALID_ARGUMENT',
          `${target.description} is a ${gate.category} action (${gate.reason}); it can be clicked once per call, not ${args.count} times. Nothing was dispatched.`,
        );
      }
      const { outcome, evidence } = await withEvidence(ctx, target, args.expect, {}, () =>
        dispatchClick(ctx, target, actionable.point, {
          button: args.button,
          count: args.count,
          modifiers: args.modifiers,
          gate,
        }),
      );
      const receipt: ActionReceipt = {
        action: 'click',
        target: `[${target.record.ref}] ${target.description}`,
        mechanism: 'pointer',
        dispatched: outcome.dispatched,
        reachedTarget: outcome.reachedTarget,
        effect: evidence.effect,
        postcondition: evidence.postcondition,
        navigation: evidence.navigation,
        newTab: evidence.newTab,
        ...(evidence.downloads ? { downloads: evidence.downloads } : {}),
        ...sensitivity(gate),
      };
      return withPageState(ctx, args.observe, { receipt, data: { point: actionable.point } });
    } finally {
      if (target !== first) await releaseTarget(ctx, target);
    }
  });
}

/** The receipt's record of the gate. */
export function sensitivity(gate: GateResult): Pick<ActionReceipt, 'sensitive' | 'confirmedByUser' | 'allowedBy'> {
  const allowedBy = gate.allowedBy ? { allowedBy: gate.allowedBy } : {};
  return gate.category
    ? { sensitive: gate.category, confirmedByUser: gate.confirmedByUser, ...allowedBy }
    : gate.confirmedByUser
      ? { confirmedByUser: true, ...allowedBy }
      : {};
}

export async function hover(ctx: ToolContext, args: HoverArgs): Promise<ToolOutcome> {
  assertNoModal(ctx);
  return withTarget(ctx, args.target, async target => {
    const actionable = await waitForActionable(ctx, target, {
      pointer: true,
      overControls: true,
      budgetMs: args.timeoutMs,
    });
    const { outcome, evidence } = await withEvidence(ctx, target, args.expect, {}, () =>
      dispatchHover(ctx, actionable.point),
    );
    const receipt: ActionReceipt = {
      action: 'hover',
      target: `[${target.record.ref}] ${target.description}`,
      mechanism: 'pointer',
      dispatched: outcome.dispatched,
      effect: evidence.effect,
      postcondition: evidence.postcondition,
    };
    return withPageState(ctx, args.observe, { receipt, data: { point: actionable.point } });
  });
}

const SCROLL_SETTLE_MS = 1_000;

/**
 * Where a scroll is measured: the scroll chain over an element of a frame (what the wheel scrolls there, nearest
 * first, ending with the page), or the frame's page alone when there is no element.
 */
interface ScrollSource {
  frame: FrameRecord;
  objectId: string | null;
}

async function chainOf(ctx: ToolContext, source: ScrollSource, describe = false): Promise<ScrollLink[]> {
  const probe = ctx.tab().probe!;
  return source.objectId
    ? probe.call<ScrollLink[]>(source.frame, source.objectId, 'scrollChain', describe)
    : probe.callGlobal<ScrollLink[]>(source.frame, 'scrollChain', null, describe);
}

/**
 * A scroll with no target is measured over the element under the wheel in the main frame: over a modal's list the
 * wheel scrolls the list, not the page behind it. Anything else (a frame there, nothing there) is measured on the page.
 */
async function sourceUnder(
  ctx: ToolContext,
  point: Point,
): Promise<{ source: ScrollSource; release?: () => Promise<void> }> {
  const { cdp, topology } = await ctx.attach();
  const probe = ctx.tab().probe!;
  const main = (await topology.frames())[0];
  const hit = await nodeAtViewportPoint(cdp, main.sessionId, point);
  if (hit && hit.frameId === main.frameId) {
    try {
      const objectId = await probe.resolve(main, hit.backendNodeId);
      return { source: { frame: main, objectId }, release: () => probe.release(main, objectId) };
    } catch {
      // The element went away; the page is measured.
    }
  }
  return { source: { frame: main, objectId: null } };
}

/**
 * A box of the chain named for the receipt: "the page", the ref the session was shown for the element with its role
 * and name, or else the element's description (tag, classes and text).
 */
async function nameOfLink(ctx: ToolContext, source: ScrollSource, link: ScrollLink): Promise<string> {
  if (link.page) return 'the page';
  const tab = ctx.tab();
  if (source.objectId) {
    const backendNodeId = await tab
      .probe!.callForNode(source.frame, source.objectId, 'scrollChainNode', link.id)
      .catch(() => null);
    const record =
      backendNodeId !== null
        ? ctx.controller.registry.findLive(tab.tabId, source.frame.frameId, source.frame.loaderId, backendNodeId)
        : undefined;
    if (record && ctx.session.known.has(tab.tabId, record.ref)) {
      return `[${record.ref}] ${record.print.role} ${quote(shownName(record.print), 60)}`;
    }
  }
  return link.description ? `the scrollable element ${quote(link.description, 80)}` : 'a scrollable element';
}

/** Polls the chain's offsets until they stop changing (smooth scrolling animates), within a budget. */
async function settleScroll(ctx: ToolContext, source: ScrollSource, before: ScrollLink[]): Promise<ScrollLink[]> {
  const start = performance.now();
  let last = before;
  let still = 0;
  while (performance.now() - start < SCROLL_SETTLE_MS) {
    await new Promise(resolve => setTimeout(resolve, 50));
    const now = await chainOf(ctx, source);
    still = chainOffsets(now) === chainOffsets(last) ? still + 1 : 0;
    last = now;
    if (still >= 2 && (chainOffsets(now) !== chainOffsets(before) || performance.now() - start > 300)) break;
  }
  return last;
}

export async function scroll(ctx: ToolContext, args: ScrollArgs): Promise<ToolOutcome> {
  assertNoModal(ctx);
  // Scrolling to an element: bring it into view.
  if (args.to && typeof args.to === 'object') {
    return withTarget(ctx, args.to, async target => {
      const { cdp } = await ctx.attach();
      ctx.tab().actionSeq++;
      await cdp.send(target.frame.sessionId, 'DOM.scrollIntoViewIfNeeded', {
        backendNodeId: target.record.backendNodeId,
      });
      const receipt: ActionReceipt = {
        action: 'scroll',
        target: `to [${target.record.ref}] ${target.description}`,
        mechanism: 'pointer',
        dispatched: true,
        effect: { verdict: 'changed', signals: ['scrolled into view'] },
      };
      return withPageState(ctx, args.observe, { receipt });
    });
  }
  // The wheel scrolls the nearest scrolling box over the pointer: the target itself when it scrolls, else the box it
  // is in (a list around a row), else the page. That box is what is measured, with the boxes the wheel can pass to.
  const run = async (container: ResolvedTarget | null): Promise<ToolOutcome> => {
    let point: Point;
    let source: ScrollSource;
    let release: (() => Promise<void>) | undefined;
    let initial: ScrollLink[];
    if (container) {
      source = { frame: container.frame, objectId: container.objectId };
      // Measured before the target is brought into view: that movement is part of this scroll too.
      initial = await chainOf(ctx, source, true);
      const needs = { pointer: true, overControls: true, budgetMs: args.timeoutMs };
      point = (await waitForActionable(ctx, container, needs)).point;
    } else {
      const { cdp } = await ctx.attach();
      const m = await cdp.send<{ cssLayoutViewport: { clientWidth: number; clientHeight: number } }>(
        undefined,
        'Page.getLayoutMetrics',
      );
      point = { x: m.cssLayoutViewport.clientWidth / 2, y: m.cssLayoutViewport.clientHeight / 2 };
      ({ source, release } = await sourceUnder(ctx, point));
      initial = await chainOf(ctx, source, true);
    }
    try {
      const before = container ? await chainOf(ctx, source) : initial;
      const aimed = initial[0].id;
      const box = primaryOf(before, aimed);
      let deltaY: number;
      let deltaX = 0;
      if (args.to === 'top') deltaY = -box.top - 1;
      else if (args.to === 'bottom') deltaY = box.height - box.top;
      else if (args.by?.px !== undefined) deltaY = args.by.px;
      else deltaY = Math.round((args.by?.pages ?? 1) * box.clientHeight * 0.9);
      if (args.to === 'top') deltaX = 0;
      // A box already at the edge asked for gets no wheel: Chrome would pass it to the box around it (the page behind
      // a modal), which is not what was asked.
      const already = args.to === 'top' ? atStart(box) : args.to === 'bottom' ? atEnd(box) : false;
      let outcome: { dispatched: boolean | 'unknown' } = already
        ? { dispatched: false }
        : await dispatchWheel(ctx, point, deltaX, deltaY);
      let after = already ? before : await settleScroll(ctx, source, before);
      // Chrome limits how far one wheel event travels. "To the top" and "to the bottom" are one action made of up to
      // five wheel events, sent until the box reaches its edge; this is the mechanism, not a retry after a failure.
      // Once the box stops moving, no more are sent: the wheel would pass to the box around it.
      for (let i = 1; i < 5 && !already && (args.to === 'top' || args.to === 'bottom'); i++) {
        const now = primaryOf(after, aimed);
        if (args.to === 'top' ? atStart(now) : atEnd(now)) break;
        const previous = after;
        outcome = await dispatchWheel(ctx, point, 0, args.to === 'top' ? -now.top - 1 : now.height - now.top);
        after = await settleScroll(ctx, source, previous);
        if (primaryOf(after, aimed).top === now.top) break;
      }
      // The receipt's target names the aimed box when it is the target itself, or with no target the box under the
      // wheel (the page, or a list over it); a signal names every other box.
      const first = initial[0];
      const named = container ? (first.self ? first.id : undefined) : first.id;
      const moved = movedLinks(initial, after);
      const names = new Map<number, string>();
      for (const link of [first, ...moved.map(m => m.link)]) {
        if (!names.has(link.id)) names.set(link.id, await nameOfLink(ctx, source, link));
      }
      const nameOf = (link: ScrollLink) => names.get(link.id) ?? 'an element';
      const { verdict, signals } = scrollEffect(initial, after, { deltaY, named, nameOf });
      if (already) signals.push(`already at the ${args.to === 'top' ? 'top' : 'end'}: no wheel was sent`);
      const start = primaryOf(initial, aimed);
      const end = primaryOf(after, aimed);
      const receipt: ActionReceipt = {
        action: 'scroll',
        target: container
          ? `[${container.record.ref}] ${container.description}`
          : first.page
            ? 'page'
            : `${nameOf(first)}, under the middle of the viewport`,
        mechanism: 'pointer',
        dispatched: outcome.dispatched,
        effect: { verdict, signals },
      };
      return withPageState(ctx, args.observe, {
        receipt,
        data: {
          before: { top: start.top, left: start.left },
          after: { top: end.top, left: end.left },
          atEnd: atEnd(end),
          atStart: atStart(end),
          // Every box that moved, when one of them is not the box the receipt's target names.
          ...(moved.some(m => m.link.id !== named)
            ? {
                scrolled: moved.map(m => ({
                  element: nameOf(m.link),
                  before: { top: m.before.top, left: m.before.left },
                  after: { top: m.after.top, left: m.after.left },
                })),
              }
            : {}),
        },
      });
    } finally {
      await release?.();
    }
  };
  return args.target ? withTarget(ctx, args.target, run) : run(null);
}
