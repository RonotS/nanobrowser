// Helpers, end to end (2026-12-03): the main agent hands a job to a helper, which works in a background tab of its own
// while the main agent goes on; check_helpers sees it working; its result reaches the main agent at its next step and
// shows in the main chat as a card; a helper that ends while the main agent is idle leaves the result for its next
// message; tell_helper starts a finished helper again with what was passed on. The fixture model's `when` gives each
// run its own replies, since the two ask at the same time.
import { activeBranch, listConversations } from '@src/store/conversations';
import { FIXTURE_ORIGIN } from '../fixtures-config';
import { defineCheck } from './registry';
import { sleep, waitForLoad } from './helpers';
import { panel, scriptReplies, seedFixtureModel, waitForText } from './panel-chat';

/** Text only the main agent's instructions have (HELPERS_PROMPT), and only a helper's (HELPER_RUN_PROMPT). */
const LEAD = 'start_helper hands a job to a helper';
const HELPER = 'You are a helper';

interface Request {
  messages?: unknown[];
  tools?: Array<{ function?: { name?: string } }>;
}

const requests = async () => (await (await fetch('http://localhost:8787/__llm/requests')).json()) as Request[];
const text = (r: Request) => JSON.stringify(r.messages ?? []);
const toolNames = (r: Request) => (r.tools ?? []).map(t => t.function?.name ?? '');

async function until<T>(read: () => Promise<T>, ok: (v: T) => boolean, what: string, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  let v = await read();
  while (!ok(v)) {
    if (Date.now() > end) throw new Error(`${what}: ${JSON.stringify(v)}`);
    await sleep(150);
    v = await read();
  }
  return v;
}

defineCheck({
  name: 'panel-helpers',
  title: 'Helpers',
  description:
    'A helper works in a background tab while the main agent goes on; its result reaches the main agent and the main chat; tell_helper starts it again.',
  async run() {
    await seedFixtureModel();
    const page = await chrome.tabs.create({ url: `${FIXTURE_ORIGIN}/c-text.html`, active: false });
    await waitForLoad(page.id!);
    const view = await chrome.tabs.create({
      url: chrome.runtime.getURL(`/sidepanel.html#tab=${page.id}`),
      active: true,
    });
    await waitForLoad(view.id!);
    await sleep(600);
    const id = page.id!;
    const tabsBefore = new Set((await chrome.tabs.query({})).map(t => t.id));
    const report: Record<string, unknown> = {};
    const helpers = async () => (await listConversations()).filter(c => c.helperOf);
    try {
      // 1. A helper works while the main agent goes on, and its end reaches the main agent between two steps.
      await scriptReplies([
        {
          when: LEAD,
          toolCalls: [
            { name: 'start_helper', input: { title: 'Count words', task: 'Count the words on the test page.' } },
          ],
        },
        { when: LEAD, toolCalls: [{ name: 'check_helpers', input: {} }] },
        // Busy long enough for the helper to end meanwhile.
        { when: LEAD, toolCalls: [{ name: 'check_helpers', input: {} }], delayMs: 4000 },
        { when: LEAD, text: 'All done: the helper counted 42 words.' },
        { when: HELPER, text: 'The page has 42 words.', delayMs: 1500 },
      ]);
      await panel(id, 'type-send', { text: 'Count the words on this page while we talk' });
      // The strip above the composer names it while it works (its "Helpers working" is a label for screen readers);
      // the card with the same title comes only when it ends.
      const strip = await until(
        async () => (await panel(id, 'read')).body,
        b => b.includes('Helper · Count words') && !b.includes('The page has 42 words.'),
        'the strip of working helpers',
      );
      report.stripShown = strip.includes('Stop');
      // The helper's own tab, opened behind the panel.
      const [first] = await until(helpers, h => h.length === 1, 'a helper chat');
      const scope = (await chrome.storage.session.get('nb.scope'))['nb.scope'] as
        { tabs: Record<string, { conversationId: string }> } | undefined;
      const leadId = scope?.tabs[id]?.conversationId ?? '';
      report.linked = first.helperOf === leadId && first.title === 'Helper: Count words';
      const helperTabs = Object.entries(scope?.tabs ?? {}).filter(([, v]) => v.conversationId === first.id);
      report.ownTab = helperTabs.length === 1 && !tabsBefore.has(Number(helperTabs[0][0]));
      report.tabInBackground = helperTabs.length === 1 && !(await chrome.tabs.get(Number(helperTabs[0][0]))).active;
      await waitForText(id, 'All done: the helper counted 42 words.', 20_000);
      await waitForText(id, 'The page has 42 words.');
      const all = await requests();
      const lead = all.filter(r => text(r).includes(LEAD));
      const helper = all.filter(r => text(r).includes(HELPER));
      report.leadHasTools = ['start_helper', 'check_helpers', 'tell_helper', 'stop_helper'].every(n =>
        toolNames(lead[0] ?? {}).includes(n),
      );
      report.helperHasNone = helper.length > 0 && !toolNames(helper[0]).some(n => n.includes('helper'));
      report.helperGotJob = text(helper[0] ?? {}).includes('Job from the main chat (\\"Count words\\")');
      report.sawItWorking = text(lead[2] ?? {}).includes('working');
      report.noteAtNextStep =
        text(lead[3] ?? {}).includes('(\\"Count words\\") finished') && text(lead[3] ?? {}).includes('42 words');
      const card = (await panel(id, 'read')).transcript;
      report.cardInMainChat = card.includes('Helper · Count words') && card.includes('The page has 42 words.');
      // The helper never used its tab, so it was closed.
      await until(
        async () => (await chrome.tabs.query({})).filter(t => !tabsBefore.has(t.id)).length,
        n => n === 0,
        'the helper’s unused tab closed',
      );
      report.blankTabClosed = true;

      // 2. A helper that ends while the main agent is idle: the card, and the result in the main agent's next request.
      await until(
        async () => (await panel(id, 'read')).status,
        s => s === 'Done',
        'done 1',
      );
      await scriptReplies([
        {
          when: LEAD,
          toolCalls: [
            { name: 'start_helper', input: { title: 'Find links', task: 'List the links on the test page.' } },
          ],
        },
        { when: LEAD, text: 'A helper is on it.' },
        { when: HELPER, text: 'There are no links.', delayMs: 1200 },
        { when: LEAD, text: 'Noted.' },
      ]);
      await panel(id, 'type-send', { text: 'And find the links' });
      await waitForText(id, 'A helper is on it.');
      await waitForText(id, 'There are no links.', 15_000);
      await panel(id, 'type-send', { text: 'thanks' });
      await waitForText(id, 'Noted.');
      const after = (await requests()).filter(r => text(r).includes(LEAD)).at(-1) ?? {};
      report.idleNoteNextMessage =
        text(after).includes('(\\"Find links\\") finished') && text(after).includes('no links');

      // 3. tell_helper starts a finished helper again with what was passed on, and its new end comes back.
      const second = (await helpers()).find(h => h.title === 'Helper: Find links');
      if (!second) throw new Error('no second helper');
      await until(
        async () => (await panel(id, 'read')).status,
        s => s === 'Done',
        'done 2',
      );
      await scriptReplies([
        {
          when: LEAD,
          toolCalls: [{ name: 'tell_helper', input: { id: second.id, message: 'Count the headings too.' } }],
        },
        { when: LEAD, text: 'Passed on.' },
        { when: HELPER, text: 'Two headings.', delayMs: 800 },
      ]);
      await panel(id, 'type-send', { text: 'Have it count the headings too' });
      await waitForText(id, 'Two headings.', 15_000);
      const branch = await activeBranch(second.id);
      report.followUpInHelperChat = JSON.stringify(branch).includes('From the main chat: Count the headings too.');
      report.helperCount = (await helpers()).length;
    } finally {
      await chrome.tabs.remove(view.id!).catch(() => undefined);
      await chrome.tabs.remove(page.id!).catch(() => undefined);
    }
    const failed = Object.entries(report).filter(([k, v]) => v !== true && k !== 'helperCount');
    if (failed.length || report.helperCount !== 2) {
      throw new Error(`helpers: ${JSON.stringify(report)}`);
    }
    return report;
  },
});
