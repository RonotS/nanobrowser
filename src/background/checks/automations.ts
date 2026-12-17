// Automations, end to end in the extension (Aaron 2026-12-17: "scheduled automated tasks … a badge on the Chrome
// application icon … a page inside the Bash AI console or panel"), against the fixture server's stand-in Command
// Center: the model asks a question on a tab it cannot read and gets the answer; its save shows the card whatever the
// mode; what the person chose on the card is what is saved; a finished run puts its number on the icon by itself;
// opening it reads it; a change that waits keeps the number until it is answered; and the view's buttons change,
// pause and delete.
import { readAutomations } from '@src/store/automations';
import type { Automation } from '@src/store/automations';
import { commandCenterStorage } from '@src/store/command-center';
import type { CommandCenterConnection } from '@src/store/command-center';
import { refreshAutomationBadge } from '@src/extension/automation-badge';
import { defineCheck } from './registry';
import { sleep, waitForLoad } from './helpers';
import { panel, scriptReplies, seedFixtureModel, waitForText } from './panel-chat';

const CC = 'http://localhost:8787/__cc';
const TITLE = 'Morning client check';

const REQUEST = {
  title: TITLE,
  instructions: 'Read the newest call with every client. Say who is unhappy or waits on us.',
  schedule: { kind: 'weekly', days: 'weekdays', time: '08:00' },
  actions: [
    { tool: 'send_discord_message', what: 'Post it in #floor', fixed: { channel: '#floor' }, do: 'on_its_own' },
    { tool: 'create_task', what: 'A task for each promise', do: 'ask_me' },
  ],
};

async function until<T>(read: () => Promise<T>, ok: (v: T) => boolean, what: string, ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  let v = await read();
  while (!ok(v)) {
    if (Date.now() > end) throw new Error(`${what}: ${JSON.stringify(v)}`);
    await sleep(150);
    v = await read();
  }
  return v;
}

const badge = () => chrome.action.getBadgeText({});

defineCheck({
  name: 'automations',
  title: 'Automations',
  description:
    'Sets one up in the chat with its question and its card, then reads a result, answers a change that waits, and changes, pauses and deletes it in the view; the number on the icon follows.',
  async run() {
    await seedFixtureModel();
    await fetch(`${CC}/reset`, { method: 'POST' });
    const before = await commandCenterStorage.get();
    const connection: CommandCenterConnection = {
      url: CC,
      clientId: 'fixture',
      accessToken: 'fixture-token',
      refreshToken: 'fixture-refresh',
      expiresAt: new Date(Date.now() + 6 * 3_600_000).toISOString(),
      user: { id: 'm-self', name: 'Casey Check', email: 'casey@example.test', role: 'developer' },
      models: [],
      tools: [
        {
          name: 'save_automation',
          description: 'Save an automation.',
          inputSchema: { type: 'object', properties: {} },
          readOnly: false,
          via: 'bash-ai',
        },
      ],
      syncedAt: new Date().toISOString(),
    };
    await commandCenterStorage.set(connection);
    const report: Record<string, unknown> = {};
    // A page Chrome keeps extensions out of, as when someone starts from a new tab.
    const page = await chrome.tabs.create({ url: 'chrome://version/', active: false });
    await waitForLoad(page.id!);
    const view = await chrome.tabs.create({
      url: chrome.runtime.getURL(`/sidepanel.html#tab=${page.id}`),
      active: true,
    });
    await waitForLoad(view.id!);
    await sleep(700);
    const id = page.id!;
    const body = async () => (await panel(id, 'read')).body;
    const shows = (words: string) => until(body, b => b.includes(words), `"${words}" in the panel`);
    const press = async (label: string) => {
      if (!(await panel(id, 'click', { label })).ok) throw new Error(`no "${label}" to press: ${await body()}`);
    };
    const one = async (): Promise<Automation | undefined> => (await readAutomations())[0];
    const saved = (ok: (a: Automation) => boolean, what: string) => until(one, a => !!a && ok(a), what);
    try {
      // 1. The question, answered on a page that cannot be read; then the card, in Auto mode too.
      await panel(id, 'select', { label: 'Mode', value: 'auto' });
      await scriptReplies([
        {
          toolCalls: [{ name: 'ask_user', input: { kind: 'input', message: '1) What time?\n2) Post it by itself?' } }],
        },
        { toolCalls: [{ name: 'command_center_action', input: { tool: 'save_automation', arguments: REQUEST } }] },
        { text: 'It is saved.' },
      ]);
      await panel(id, 'type-send', { text: 'Every weekday morning, tell me who is unhappy' });
      const question = await shows('2) Post it by itself?');
      report.questionOnLines = question.includes('1) What time?\n2) Post it by itself?');
      await panel(id, 'fill', { label: 'Your answer', text: '8am, and yes, post it.', submit: true });
      const card = await shows('Save this automation?');
      report.card = [TITLE, 'Every weekday at 8:00 AM Central', 'Post it in #floor'].every(w => card.includes(w));
      const asked = JSON.stringify(await (await fetch('http://localhost:8787/__llm/requests')).json());
      report.answerKept = asked.includes('answer: 8am, and yes, post it.');
      report.nothingBeforeSave = !(await one());
      await press('Save');
      await waitForText(id, 'It is saved.');
      report.choices = (await saved(() => true, 'the saved automation'))!.actions.map(a => a.choice);

      // 2. A run ends while nobody looks: the number comes by itself at the next question.
      const job = (await one())!.id;
      report.badgeBefore = await badge();
      await fetch(`${CC}/automation-run`, {
        method: 'POST',
        body: JSON.stringify({
          id: job,
          result: 'Oakline is unhappy.\n\nThey said nobody called.',
          waiting: [{ what: 'A task for each promise', lines: [{ label: 'Title', value: 'Call Oakline back' }] }],
        }),
      });
      await refreshAutomationBadge();
      report.badgeAfterRun = await until(badge, b => b === '1', 'the number on the icon');

      // 3. The view: the result first, read when opened, and the number stays while a change waits.
      await press('Automations · 1 to look at');
      await shows('New results');
      await press('Oakline is unhappy.');
      await shows('They said nobody called.');
      await shows('Call Oakline back');
      await sleep(400);
      report.badgeWhileWaiting = await badge();
      await press('Approve');
      await until(badge, b => b === '', 'the number gone once it is answered');
      await shows('Done');
      await press('Back');

      // 4. Its buttons. While one answer is on its way they are off, so each is pressed until it took.
      const pressUntil = async (label: string, ok: (a: Automation) => boolean) => {
        const end = Date.now() + 10_000;
        for (;;) {
          await panel(id, 'click', { label });
          await sleep(300);
          const a = await one();
          if (a && ok(a)) return a;
          if (Date.now() > end) throw new Error(`"${label}" did nothing: ${JSON.stringify(a)}`);
        }
      };
      await press(TITLE);
      await shows('Run now');
      const switched = await pressUntil('Ask me first', a => a.actions[0].choice === 'ask');
      report.switched = switched.actions.map(a => a.choice);
      await pressUntil('Pause', a => a.status === 'paused');
      await shows('Resume');
      await pressUntil('Resume', a => a.status === 'active');
      await shows('Pause');
      await sleep(400);
      await press('Delete');
      await shows('Delete it and its results?');
      await press('Delete');
      await until(one, a => !a, 'deleted');
      await shows('No automations yet');

      const ok =
        report.questionOnLines &&
        report.card &&
        report.answerKept &&
        report.nothingBeforeSave &&
        String(report.choices) === 'auto,ask' &&
        report.badgeBefore === '' &&
        report.badgeWhileWaiting === '1' &&
        String(report.switched) === 'ask,ask';
      if (!ok) throw new Error(JSON.stringify(report));
      return report;
    } finally {
      await chrome.tabs.remove([view.id!, page.id!]).catch(() => undefined);
      await commandCenterStorage.set(before);
      await fetch(`${CC}/reset`, { method: 'POST' }).catch(() => undefined);
    }
  },
});
