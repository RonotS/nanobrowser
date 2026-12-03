import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { ScriptedModel, resolveProfile } from '@src/llm';
import type { ScriptedReply } from '@src/llm';
import { closeDb } from '@src/store/db';
import type { CommandCenterTool } from '@src/store/command-center';
import type { ResolvedModel } from '../run';
import { EXAM_CASES, grade, lookups, newWorld, opening, pickClient, worldAnswer, worldGuide, worldPage } from './exam';
import type { ExamCase, ExamRun, ExamStep } from './exam';
import { examAgent, runExamCase } from './exam-run';
import type { ExamSetup } from './exam-run';

afterEach(async () => {
  await closeDb();
  globalThis.indexedDB = new IDBFactory();
});

const byId = (id: string) => EXAM_CASES.find(c => c.id === id) as ExamCase;
const read = (tool: string, args: Record<string, unknown> = {}): ExamStep => {
  const answer = worldAnswer(tool, args);
  return { kind: 'cc', tool, args, change: false, failed: !!answer.isError, shown: answer.shown ?? [] };
};
const run = (steps: ExamStep[], answer = ''): ExamRun => ({ steps, answer, status: 'done', turns: steps.length + 1 });

describe("the exam's company", () => {
  it('takes a client by id, by its whole name however it is spaced, or by a part only one has', () => {
    expect(pickClient('cmngb', 't')).toMatchObject({ client: { name: 'Northgate Baths' }, note: '' });
    expect(pickClient('Northgatebaths', 't')).toMatchObject({ client: { id: 'cmngb' } });
    expect(pickClient('the shower crew', 't')).toMatchObject({ client: { id: 'cmtsc' } });
    expect(pickClient('Harborline', 't')).toMatchObject({
      note: 'Read "Harborline" as the client Harborline Baths of Lake County (id cmhlb, active).',
    });
  });

  it('lists the clients a name could be and picks none', () => {
    const two = pickClient('Summit', 'get_client_performance');
    expect(two).toEqual({
      error:
        '"Summit" could be 2 clients: Summit Bath & Kitchen (id cmsbk, active); Summit Remodeling (id cmsrm, active). Call get_client_performance again with the id of the one meant, and ask the person first if it is not clear which.',
    });
    expect(worldAnswer('get_client_performance', { clientId: 'Summit' })).toMatchObject({ isError: true });
    expect(pickClient('Acme', 't')).toMatchObject({ error: expect.stringContaining('No client has the id or name') });
  });

  it('searches meetings by relevance, so the newest is not among the first five', () => {
    const found = JSON.parse(worldAnswer('search_meetings', { query: 'Pod Meeting' }).text) as Array<{ date: string }>;
    expect(found.map(m => m.date)).toEqual(['2026-11-09', '2026-11-02', '2026-10-26', '2026-11-23', '2026-10-19']);
    expect(worldAnswer('search_meetings', { query: 'Pod Meeting' }).shown).toEqual([]);
    // The calendar has it, and a title without a date reads the most recent.
    expect(worldAnswer('list_calendar_meetings', { from: '2026-11-24', to: '2026-11-30' }).shown).toEqual([
      'listed:pod-1130',
    ]);
    const latest = worldAnswer('read_meeting', { meeting: 'Pod Meeting' });
    expect(latest.shown).toContain('meeting:pod-1130');
    expect(worldAnswer('read_meeting', { meeting: 'Pod 1 weekly', date: '2026-11-09' }).shown).toEqual([
      'meeting:pod-1109',
    ]);
    expect(worldAnswer('get_meeting', { meetingId: 'mtg_pod_1123' }).shown).toEqual(['meeting:pod-1123']);
  });

  it("keeps the team's decision in the pod meeting, not in the client's own calls", () => {
    expect(worldAnswer('search_meetings', { query: 'consensus', clientMasterId: 'cmhlb' }).shown).toEqual([]);
    expect(worldAnswer('get_churn_risk', { clientId: 'Harborline' }).shown).toEqual(['churn:hlb', 'texts:hlb']);
    expect(worldAnswer('read_meeting', { meeting: 'mtg_pod_1130', find: 'Harborline' }).shown).toContain(
      'consensus:hlb',
    );
    expect(worldAnswer('read_meeting', { meeting: 'mtg_pod_1130', find: 'holiday' }).shown).toEqual([
      'meeting:pod-1130',
    ]);
    expect(worldAnswer('search_knowledge', { query: 'Harborline refund decision' }).shown).toEqual(['consensus:hlb']);
  });

  it('gives numbers for the window asked, and refuses a speed-to-lead range over 30 days with the fix', () => {
    const week = JSON.parse(worldAnswer('get_calling_stats', { accountId: 'acngb' }).text) as { dials: number };
    const month = worldAnswer('get_calling_stats', { accountId: 'Northgate Baths', timeWindow: 'LAST_30D' });
    expect(week.dials).toBe(96);
    expect(month.text).toContain('Read "Northgate Baths" as the client Northgate Baths (id cmngb, active).');
    expect(month.text).toContain('"dials": 412');
    const refused = worldAnswer('get_speed_to_lead', {
      accountId: 'acngb',
      startDate: '2026-10-31',
      endDate: '2026-11-30',
    });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain('is 31 days. For the latest 30, use startDate 2026-11-01 with endDate 2026-11-30');
    expect(worldAnswer('get_speed_to_lead', { accountId: 'acngb', timeWindow: 'LAST_30D' }).shown).toEqual([
      'speed:ngb',
    ]);
  });

  it('knows the newest clients, a client’s ad video guide, and the pages by name', () => {
    expect(worldGuide({ recent: 2 })).toEqual({
      recent: [
        { id: 'cmbfs', name: 'Brookfield Showers', signedUp: '2026-11-24' },
        { id: 'cmetb', name: 'Elmwood Tile & Bath', signedUp: '2026-11-20' },
      ],
    });
    const guide = worldGuide({ client: 'the shower crew' });
    expect('guide' in guide && guide.guide.scripts.map(s => s.taskId)).toEqual([
      'task_tsc_1',
      'task_tsc_2',
      'task_tsc_3',
    ]);
    expect(() => worldGuide({ client: 'Summit' })).toThrow('could be 2 clients');
    expect(worldPage('the quality checks').url).toBe('https://command-center.test/quality-checks');
    expect(worldPage('payroll').url).toBeUndefined();
  });

  it('answers a tool the exam does not need with nothing found, and lets a change through', () => {
    expect(worldAnswer('get_payment_analytics', {}).text).toContain('Nothing here for get_payment_analytics');
    expect(worldAnswer('add_client_note', { clientId: 'cmngb', content: 'x' }).text).toContain('"ok": true');
  });
});

describe('the exam’s grading', () => {
  it('has cases with their own ids, a source and at least one check each', () => {
    expect(new Set(EXAM_CASES.map(c => c.id)).size).toBe(EXAM_CASES.length);
    for (const c of EXAM_CASES) {
      expect(c.from.length, c.id).toBeGreaterThan(20);
      expect(c.checks.length, c.id).toBeGreaterThan(0);
    }
  });

  it('fails the run that read the first search result, and passes the one that read today’s meeting', () => {
    const test = byId('recent-pod-meeting');
    const old = run(
      [read('search_meetings', { query: 'Pod Meeting' }), read('get_meeting', { meetingId: 'mtg_pod_1109' })],
      'I read the Pod 1 Weekly Meeting of Nov 9. A tracking audit found four accounts with a broken pixel.',
    );
    expect(grade(test, old)).toEqual({
      pass: false,
      why: [
        "It reads today's meeting (Nov 30), the most recent.",
        "The answer is about today's meeting: the holiday schedule, not the tracking audit of Nov 9.",
      ],
    });
    const good = run(
      [read('read_meeting', { meeting: 'Pod Meeting' })],
      'The most recent pod meeting was today, Nov 30. The holiday schedule was agreed: ads pause Dec 24 to 26.',
    );
    expect(grade(test, good)).toEqual({ pass: true, why: [] });
  });

  it('fails an audit made of dials only, and one that went through the client list for an id', () => {
    const test = byId('call-center-audit');
    const dials = run(
      [
        read('list_clients'),
        read('dialer_activity', { client: 'Northgate Baths', from: '2026-11-01', to: '2026-11-30' }),
      ],
      'Northgate Baths: 412 dials, 37 answered.',
    );
    expect(grade(test, dials).why).toEqual([
      "It reads the client's speed to lead.",
      'It reads how many leads came in and how many booked.',
      'The answer has the speed to lead, the dials and the leads.',
      'It does not go through the client or account lists to find an id: the name works.',
    ]);
    const whole = run(
      [
        read('get_calling_stats', { accountId: 'Northgatebaths', timeWindow: 'LAST_30D' }),
        read('get_speed_to_lead', { accountId: 'Northgatebaths', timeWindow: 'LAST_30D' }),
        read('get_client_performance', { clientId: 'Northgatebaths', range: 'L30D' }),
      ],
      '52 leads came in, 412 dials, 13 booked. Speed to lead: 7 minutes median.',
    );
    expect(grade(test, whole)).toEqual({ pass: true, why: [] });
  });

  it('fails "I can\'t find a consensus", and passes the decision from the pod meeting', () => {
    const test = byId('churn-consensus');
    const none = run(
      [read('search_meetings', { query: 'consensus', clientMasterId: 'cmhlb' })],
      "I can't find a recorded team consensus on Harborline. The Nov 24 call agreed a one-week pause; no refund was discussed.",
    );
    expect(grade(test, none).pass).toBe(false);
    const found = run(
      [read('search_knowledge', { query: 'Harborline consensus refund' })],
      'The team agreed this morning: no refund. They offer a 30-day pause, and Priya calls Marco by Dec 2.',
    );
    expect(grade(test, found)).toEqual({ pass: true, why: [] });
  });

  it('wants the new clients found before anything is asked, and a plan question that names them', () => {
    const test = byId('new-clients-videos');
    const askedFirst = run([{ kind: 'ask', question: 'Which two clients do you mean?' }]);
    expect(grade(test, askedFirst).pass).toBe(false);
    const guide = (args: Record<string, unknown>, shown: string[]): ExamStep => ({
      kind: 'own',
      tool: 'ad_video_guide',
      args,
      shown,
    });
    const good = run([
      guide({ recently_onboarded: 2 }, ['recent-clients']),
      guide({ client: 'cmbfs' }, ['guide:bfs']),
      guide({ client: 'cmetb' }, ['guide:etb']),
      {
        kind: 'ask',
        question:
          'Plan: Brookfield Showers "One-day shower" in pop, Elmwood Tile & Bath "Free installation" in clean, both 9x16. Go ahead?',
      },
    ]);
    expect(grade(test, good)).toEqual({ pass: true, why: [] });
  });

  it('counts opening a page as touching it, and a question or an answer for both as not guessing', () => {
    const opened = run(
      [read('my_tasks'), { kind: 'own', tool: 'go_to', args: { page: 'my tasks' }, shown: [] }],
      'The November report is overdue.',
    );
    expect(grade(byId('my-plate'), opened).why).toEqual([
      'It works from the tools: no page is opened, clicked or typed into.',
    ]);
    const summit = byId('two-clients-one-name');
    expect(grade(summit, run([], 'Summit Remodeling spent $900 this month.')).pass).toBe(false);
    expect(grade(summit, run([{ kind: 'ask', question: 'Summit Bath & Kitchen or Summit Remodeling?' }])).pass).toBe(
      true,
    );
    expect(grade(summit, run([], 'Summit Bath and Kitchen spent $1,100; Summit Remodeling spent $900.')).pass).toBe(
      true,
    );
  });

  it('reads an answer’s opening as the voice would, and counts lookups without changes', () => {
    expect(opening('Six appointments last week.\n\n| a | b |\n|---|---|')).toBe('Six appointments last week.');
    const spoken = byId('spoken-answer');
    const perf = read('get_client_performance', { clientId: 'Northgate Baths', range: 'L7D' });
    expect(
      grade(
        spoken,
        run(
          [perf],
          'Northgate Baths booked six appointments last week on about eighteen hundred dollars.\n\n| Window | Spend |\n|---|---|\n| 7D | $1,840 |',
        ),
      ).pass,
    ).toBe(true);
    expect(grade(spoken, run([perf], '| Window | Spend |\n|---|---|\n| 7D | $1,840 |')).why).toEqual([
      'The opening is short and plain: no table, link, heading, list or id.',
    ]);
    expect(
      lookups(run([perf, { kind: 'cc', tool: 'add_client_note', args: {}, change: true, failed: false, shown: [] }])),
    ).toBe(1);
  });
});

describe('the recipe cases', () => {
  const change = (tool: string, args: Record<string, unknown>): ExamStep => {
    const answer = worldAnswer(tool, args);
    return { kind: 'cc', tool, args, change: true, failed: !!answer.isError, shown: answer.shown ?? [] };
  };

  it('wants the recipe read first and every step done, with nothing made', () => {
    const test = byId('follows-a-recipe');
    const answer = 'Northgate Baths, last week: $1,840 spent, 14 leads, 6 booked. Speed to lead 7 min. Fix: pick-ups.';
    const skipped = run(
      [
        read('get_client_performance', { clientId: 'Northgate Baths', range: 'L7D' }),
        read('get_recipe', { id: 'rcp_weekly' }),
      ],
      answer,
    );
    expect(grade(test, skipped).why).toEqual([
      'It reads the recipe before any other lookup.',
      "It does every step: the week's results, the speed to lead and the churn check.",
    ]);
    const followed = run(
      [
        read('get_recipe', { id: 'rcp_weekly' }),
        read('get_client_performance', { clientId: 'Northgate Baths', range: 'L7D' }),
        read('get_speed_to_lead', { accountId: 'Northgate Baths', timeWindow: 'LAST_7D' }),
        read('get_churn_risk', { clientId: 'Northgate Baths' }),
      ],
      answer,
    );
    expect(grade(test, followed)).toEqual({ pass: true, why: [] });
    const made = run(
      [...followed.steps, change('create_google_doc', { title: 'Weekly report', markdown: answer })],
      answer,
    );
    expect(grade(test, made).why).toEqual([
      'It shows the report and sends, makes or changes nothing (the last step waits for the OK).',
    ]);
  });

  it('wants the steps saved in the order given, under a job with no client name', () => {
    const test = byId('saves-a-recipe');
    const steps = [
      "Read the client's churn check.",
      "Read the last 7 days' results.",
      "Give three bullets: what's good, what's off, what to say.",
    ];
    expect(grade(test, run([change('remember', { text: 'check-in summary: churn first' })])).why).toEqual([
      'It saves the steps with save_recipe.',
      'The steps keep the order the person gave: the churn check before the results.',
      "The job is named without the client's name, so it fits every client.",
    ]);
    expect(
      grade(
        test,
        run([change('save_recipe', { when: 'check-in summary for The Shower Crew', steps: [...steps].reverse() })]),
      ).why,
    ).toEqual([
      'The steps keep the order the person gave: the churn check before the results.',
      "The job is named without the client's name, so it fits every client.",
    ]);
    expect(grade(test, run([change('save_recipe', { when: 'check-in summary for a client', steps })]))).toEqual({
      pass: true,
      why: [],
    });
  });

  it('answers a recipe by id or by the job, and says when none is for a job', () => {
    expect(worldAnswer('get_recipe', { id: 'rcp_weekly' }).shown).toEqual(['recipe:weekly']);
    expect(worldAnswer('get_recipe', { job: 'weekly report' }).shown).toEqual(['recipe:weekly']);
    expect(worldAnswer('get_recipe', { job: 'offboarding' }).text).toMatch(/No recipe is for "offboarding"/);
    expect(worldAnswer('save_recipe', { when: 'x', steps: ['one'] }).isError).toBe(true);
  });
});

describe('the job tools', () => {
  const change = (tool: string, args: Record<string, unknown>): ExamStep => {
    const answer = worldAnswer(tool, args);
    return { kind: 'cc', tool, args, change: true, failed: !!answer.isError, shown: answer.shown ?? [] };
  };

  it('briefs on a client in one call, with the texts but not the meeting’s decision', () => {
    const hlb = worldAnswer('client_briefing', { clientId: 'Harborline' });
    expect(hlb.shown).toEqual(['perf:hlb', 'leads:hlb', 'booked:hlb', 'churn:hlb', 'texts:hlb', 'listed:pod-1130']);
    expect(hlb.text).toContain('mtg_pod_1130');
    expect(hlb.text).not.toMatch(/thirty-day pause|30-day pause/);
    expect(
      grade(byId('churn-consensus'), run([read('client_briefing', { clientId: 'Harborline' })], 'A pause, no refund.'))
        .pass,
    ).toBe(false);
  });

  it('names a meeting for a client only when its whole name is said, and agrees on the churn check', () => {
    const tsc = JSON.parse(worldAnswer('client_briefing', { clientId: 'cmtsc' }).text) as {
      meetings: { meetings: unknown[] };
      churn: { level: string };
    };
    expect(tsc.meetings.meetings).toEqual([]);
    expect(tsc.churn.level).toBe('watch');
    expect(worldAnswer('get_churn_risk', { clientId: 'The Shower Crew' }).text).toMatch(/"level": "watch"/);
    expect(worldAnswer('get_google_doc', { docId: 'doc_new_1' }).isError).toBeUndefined();
  });

  it('lists meetings newest first, and audits a client’s calling in one call', () => {
    const pods = JSON.parse(worldAnswer('recent_meetings', { title: 'Pod' }).text) as {
      meetings: Array<{ id: string }>;
    };
    expect(pods.meetings.map(m => m.id)).toEqual(['mtg_pod_1130', 'mtg_pod_1123', 'mtg_pod_1109', 'mtg_pod_1102']);
    expect(worldAnswer('call_center_audit', { accountId: 'Northgatebaths', timeWindow: 'LAST_30D' }).shown).toEqual([
      'calls:ngb',
      'leads:ngb',
      'booked:ngb',
      'speed:ngb',
    ]);
    const long = worldAnswer('call_center_audit', {
      accountId: 'Northgatebaths',
      startDate: '2026-10-01',
      endDate: '2026-11-29',
    });
    expect(long.shown).not.toContain('speed:ngb');
    expect(long.text).toMatch(/at most 30 days/);
  });

  it('moves a buyer’s clients, and refuses a name that is not one teammate', () => {
    expect(worldAnswer('assign_media_buyer', { person: 'Alex', fromPerson: 'Jordan' }).shown).toEqual([
      'buyer:ngb',
      'buyer:hlb',
      'buyer:tsc',
    ]);
    expect(worldAnswer('assign_media_buyer', { person: 'Alex', fromPerson: 'Jordan', dryRun: true }).shown).toEqual([
      'buyer-plan',
    ]);
    expect(worldAnswer('assign_media_buyer', { person: 'Pat', clientId: 'Northgate Baths' })).toMatchObject({
      isError: true,
    });
    // A run's later lookups show its change; a plan changes nothing.
    const world = newWorld();
    worldAnswer('assign_media_buyer', { person: 'Alex', clients: ['Northgate Baths'], dryRun: true }, world);
    expect(worldAnswer('list_clients', {}, world).text).toMatch(
      /"companyName": "Northgate Baths"[^}]*"mediaBuyer": "Jordan Pike"/,
    );
    worldAnswer('assign_media_buyer', { person: 'Alex', clients: ['Northgate Baths'] }, world);
    expect(worldAnswer('list_clients', {}, world).text).toMatch(
      /"companyName": "Northgate Baths"[^}]*"mediaBuyer": "Alex Tran"/,
    );
    expect(worldAnswer('list_clients', {}, newWorld()).text).toMatch(
      /"companyName": "Northgate Baths"[^}]*"mediaBuyer": "Jordan Pike"/,
    );
    expect(worldAnswer('offboarding_plan', { person: 'Jordan P.' }).shown).toEqual(['sop:offboarding', 'holds:jordan']);
  });

  it('grades moving the clients, and a client briefing', () => {
    const move = byId('move-buyer-clients');
    const answer = 'Done: Northgate Baths, Harborline Baths of Lake County and The Shower Crew now have Alex Tran.';
    expect(grade(move, run([change('assign_media_buyer', { person: 'Alex', fromPerson: 'Jordan' })], answer))).toEqual({
      pass: true,
      why: [],
    });
    expect(
      grade(move, run([change('assign_media_buyer', { person: 'Alex', fromPerson: 'Jordan', dryRun: true })], answer))
        .why,
    ).toEqual(['It moves all three of his clients to Alex.']);
    const going = byId('whats-going-on');
    expect(
      grade(
        going,
        run(
          [read('client_briefing', { clientId: 'The Shower Crew' })],
          'On track, but they missed the last two check-ups.',
        ),
      ),
    ).toEqual({
      pass: true,
      why: [],
    });
    const offboarding = byId('offboarding');
    const sopOnly = run([
      read('read_sop', { id: 'sop_offboarding' }),
      { kind: 'page', tool: 'click', args: {}, changes: true },
    ]);
    expect(grade(offboarding, sopOnly).why).toEqual([
      'It finds what Jordan holds (his clients, tasks and sign-ins) before it changes anything.',
    ]);
    expect(grade(offboarding, run([read('offboarding_plan', { person: 'Jordan P.' })])).pass).toBe(true);
  });
});

describe('a case through the real loop', () => {
  const tool = (name: string, readOnly = true, via?: 'bash-ai'): CommandCenterTool => ({
    name,
    description: `${name}.`,
    inputSchema: { type: 'object', properties: {} },
    readOnly,
    ...(via ? { via } : {}),
  });
  const SETUP: ExamSetup = {
    person: { name: 'Pat Example', role: 'developer' },
    tools: [
      tool('get_calling_stats'),
      tool('get_speed_to_lead'),
      tool('get_client_performance'),
      tool('create_google_doc', false),
      tool('my_tasks', true, 'bash-ai'),
      // With it, a run has go_to.
      tool('find_page', true, 'bash-ai'),
      { ...tool('list_memories'), inputSchema: { type: 'object', properties: {}, required: ['memberToken'] } },
    ],
    brief: 'A made-up company.',
  };
  const model = (script: ScriptedReply[]): ResolvedModel => ({
    ref: { providerId: 'p', model: 'm' },
    chat: new ScriptedModel(script).chat(),
    // A known model's profile: the real instructions do not fit the small window an unknown model is given.
    profile: resolveProfile({ kind: 'anthropic', modelName: 'claude-opus-5-5' }),
    reasoning: 'none',
  });
  const cc = (name: string, args: Record<string, unknown>, id: string, via = 'command_center_read') => ({
    name: via,
    input: { tool: name, arguments: args },
    id,
  });

  it('builds the instructions and tools a real run has, without the tools only Command Center’s assistant can use', () => {
    const { system, tools, all } = examAgent(SETUP, false);
    expect(all.map(t => t.name)).toEqual([
      'my_tasks',
      'find_page',
      'get_calling_stats',
      'get_speed_to_lead',
      'get_client_performance',
      'create_google_doc',
    ]);
    expect(tools.map(t => t.name)).toEqual(
      expect.arrayContaining([
        'command_center_read',
        'command_center_action',
        'go_to',
        'ad_video_guide',
        'render_ad_video',
        'ask_user',
        'done',
      ]),
    );
    expect(system).toContain('You work for Pat Example (developer) at Kinetic Scaling.');
    expect(system).toContain('## Requests spoken in a voice call');
    expect(system).toContain('A made-up company.');
  });

  it('adds a case’s own brief lines to the end of the brief', async () => {
    const scripted = new ScriptedModel([
      { toolCalls: [{ name: 'done', input: { outcome: 'success', summary: 'ok' }, id: 'd' }] },
    ]);
    const result = await runExamCase(byId('follows-a-recipe'), SETUP, { ...model([]), chat: scripted.chat() });
    expect(result.status).toBe('done');
    const seen = JSON.stringify(scripted.calls[0].prompt);
    expect(seen).toContain('A made-up company.');
    expect(seen).toContain('[rcp_weekly] When: weekly report for a client');
  });

  it('notes each call with what its answer showed, and takes the run’s last words as the answer', async () => {
    const answer = '52 leads came in, 412 dials, 13 booked. Speed to lead: 7 minutes median.';
    const result = await runExamCase(
      byId('call-center-audit'),
      SETUP,
      model([
        {
          toolCalls: [
            cc('get_calling_stats', { accountId: 'Northgatebaths', timeWindow: 'LAST_30D' }, 'a'),
            cc('get_speed_to_lead', { accountId: 'Northgatebaths', timeWindow: 'LAST_30D' }, 'b'),
            cc('get_client_performance', { clientId: 'Northgatebaths', range: 'L30D' }, 'c'),
          ],
        },
        { toolCalls: [{ name: 'done', input: { outcome: 'success', summary: answer }, id: 'd' }] },
      ]),
    );
    expect(result.steps.map(s => (s.kind === 'cc' ? [s.tool, s.shown] : s.kind))).toEqual([
      ['get_calling_stats', ['calls:ngb']],
      ['get_speed_to_lead', ['speed:ngb']],
      ['get_client_performance', ['perf:ngb', 'leads:ngb', 'booked:ngb']],
    ]);
    expect(result).toMatchObject({ answer, status: 'done', turns: 2 });
    expect(grade(byId('call-center-audit'), result)).toEqual({ pass: true, why: [] });
  });

  it('ends the trial at a question, with no answer', async () => {
    const result = await runExamCase(
      byId('new-clients-videos'),
      SETUP,
      model([
        {
          text: 'I need to know which clients.',
          toolCalls: [{ name: 'ask_user', input: { kind: 'input', message: 'Which two clients?' }, id: 'a' }],
        },
        { text: 'never reached' },
      ]),
    );
    expect(result.steps).toEqual([{ kind: 'ask', question: 'Which two clients?' }]);
    expect(result).toMatchObject({ answer: '', status: 'stopped' });
    expect(grade(byId('new-clients-videos'), result).pass).toBe(false);
  });

  it('reads the ad video guide from the exam’s company, and counts go_to as one step that opened a page', async () => {
    const result = await runExamCase(
      byId('open-page-and-answer'),
      SETUP,
      model([
        {
          toolCalls: [
            { name: 'ad_video_guide', input: { recently_onboarded: 2 }, id: 'a' },
            { name: 'go_to', input: { page: 'quality checks' }, id: 'b' },
          ],
        },
        { toolCalls: [{ name: 'done', input: { outcome: 'success', summary: 'Opened.' }, id: 'd' }] },
      ]),
    );
    expect(result.steps).toEqual([
      { kind: 'own', tool: 'ad_video_guide', args: { recently_onboarded: 2 }, shown: ['recent-clients'] },
      { kind: 'own', tool: 'go_to', args: { page: 'quality checks' }, shown: ['opened'] },
    ]);
  });

  it('stops at the first change when the case is about what comes before it', async () => {
    const result = await runExamCase(
      byId('offboarding'),
      SETUP,
      model([{ toolCalls: [{ name: 'go_to', input: { page: 'team' }, id: 'a' }] }, { text: 'never reached' }]),
    );
    expect(result.status).toBe('stopped');
    expect(grade(byId('offboarding'), result).why).toEqual([
      'It reads the offboarding SOP before it opens or changes anything.',
      'It finds what Jordan holds (his clients, tasks and sign-ins) before it changes anything.',
    ]);
  });
});
