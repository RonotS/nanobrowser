import { describe, expect, it } from 'vitest';
import type { Automation, AutomationRun, AutomationRunRow } from '@src/store/automations';
import {
  actionName,
  actionStateKey,
  askAbout,
  askToChange,
  automationDetails,
  canApprove,
  newResults,
  stateOf,
} from '../automations-view';

const row = (id: string, at: string, over: Partial<AutomationRunRow> = {}): AutomationRunRow => ({
  id,
  at,
  when: at,
  status: 'done',
  byHand: false,
  unread: false,
  waiting: 0,
  peek: 'Two accounts need a look.',
  ...over,
});
const automation = (id: string, runs: AutomationRunRow[], over: Partial<Automation> = {}): Automation => ({
  id,
  title: `Job ${id}`,
  instructions: 'Read the accounts.',
  when: 'Every weekday at 8:00 AM Central',
  status: 'active',
  nextRun: 'Fri, Dec 18, 8:00 AM Central',
  alsoClickup: false,
  actions: [],
  running: false,
  news: 0,
  runs,
  ...over,
});

describe('the results to look at', () => {
  it('are the unread ones and the ones that wait, waiting first, then the newest', () => {
    const list = [
      automation('a', [
        row('a3', '2026-12-17T14:00:00Z', { status: 'running', unread: true }),
        row('a2', '2026-12-16T14:00:00Z', { unread: true }),
        row('a1', '2026-12-15T14:00:00Z', { waiting: 1 }),
      ]),
      automation('b', [row('b2', '2026-12-17T13:00:00Z', { unread: true }), row('b1', '2026-12-10T13:00:00Z')]),
    ];
    expect(newResults(list).map(r => r.run.id)).toEqual(['a1', 'b2', 'a2']);
    expect(newResults(list)[1].automation.title).toBe('Job b');
  });
});

describe('what the view says', () => {
  it('names the state: a run going on comes before on, paused and finished', () => {
    expect(stateOf(automation('a', [], { running: true, status: 'paused' }))).toBe('running');
    expect(stateOf(automation('a', [], { status: 'paused' }))).toBe('paused');
    expect(stateOf(automation('a', [], { status: 'done' }))).toBe('done');
    expect(stateOf(automation('a', []))).toBe('active');
  });

  it('never calls a state it does not know done', () => {
    expect(actionStateKey({ status: 'done' })).toBe('automations.action.done');
    expect(actionStateKey({ status: 'something-new' })).toBe('automations.action.unsure');
    expect(actionStateKey({ status: 'queued' })).toBe('automations.action.queued');
  });

  it('names a change by the thing it makes, when that has a name', () => {
    const what = 'A task for Sam for each open promise';
    expect(actionName({ what, lines: [{ label: 'Title', value: 'Call Paul back' }] })).toBe('Call Paul back');
    expect(actionName({ what, lines: [{ label: 'Message', value: 'Hi' }] })).toBe(what);
  });

  it('offers a second try only for one that did not work', () => {
    expect(['waiting', 'failed'].every(status => canApprove({ status }))).toBe(true);
    expect(['running', 'done', 'skipped', 'expired', 'unsure'].some(status => canApprove({ status }))).toBe(false);
  });
});

describe('what the chat is given', () => {
  const a = automation('a', [], {
    actions: [
      {
        tool: 'send_discord_message',
        label: 'Send a Discord message',
        what: 'Post it in #floor',
        settled: ['#floor'],
        choice: 'auto',
        askOnly: null,
      },
    ],
  });

  it('to change one: what it does now, with the id the agent needs', () => {
    expect(automationDetails(a)).toContain('(id a)');
    expect(automationDetails(a)).toContain('Post it in #floor (tool send_discord_message; pre-approved, on its own)');
    expect(askToChange(a, 'Change it: ')).toMatchObject({ text: 'Change it: ', title: 'Job a', url: null });
  });

  it('to ask about a result: the result, its pages and what was done', () => {
    const run: AutomationRun = {
      ...row('r', '2026-12-17T14:00:00Z'),
      automationId: 'a',
      title: 'Job a',
      result: 'Two accounts need a look.',
      error: null,
      pages: [{ id: 'p', title: 'Accounts', url: 'https://cc.example/assistant/pages/p' }],
      actions: [
        {
          id: 'x',
          label: 'Create a task',
          what: 'A task for Sam',
          lines: [{ label: 'For', value: 'Sam' }],
          auto: false,
          status: 'waiting',
          result: null,
        },
      ],
    };
    const { details } = askAbout(run, 'About it: ');
    expect(details).toContain('Two accounts need a look.');
    expect(details).toContain('Page it wrote: Accounts https://cc.example/assistant/pages/p');
    expect(details).toContain('A task for Sam: waiting. For: Sam');
  });
});
