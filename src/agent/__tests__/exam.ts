// The main agent's exam: requests from Aaron's first 35 chats (2026-11-25 to 12-02) that Bash AI got wrong or had to be
// guided through, each with what a good run does. "Tell me what transpired in the recent Pod Meeting" was answered from
// a meeting three weeks old ("No, the most recent one!"); "what were the concensus?" was answered "I can't find one"
// after a single search; a call center audit came back without leads, bookings or speed to lead; "the 2 new clients"
// was answered with a question although Command Center knows who they are. The wording of each request is the real
// one. The clients, people and numbers are made up (this repository is public), and so is the small company the
// answers come from (`worldAnswer`): a run never reaches Command Center.
//
// `grade` is rules over what a run did: which tools it called and in what order, what it was shown, what it asked and
// what it answered. No model judges it. exam-run.ts runs a case through the real loop, and exam.live.test.ts does that
// with a real model and the real instructions.
import type { AdVideoGuide, RecentClient, VideoOptions } from '@src/store/command-center';
import type { HelperView } from '../helpers';

/** The day the exam happens on: a Monday morning, Central time. The loop's clock is set to it. */
export const EXAM_NOW = '2026-11-30T16:00:00.000Z';
const TODAY = '2026-11-30';

/* The run, as the grader reads it */

export type ExamStep =
  /** A Command Center tool, through command_center_read (`change` false) or command_center_action. */
  | {
      kind: 'cc';
      tool: string;
      args: Record<string, unknown>;
      change: boolean;
      failed: boolean;
      /** What the answer put in front of the model, as the world names it ("meeting:pod-1130"). */
      shown: string[];
    }
  /** One of the agent's own tools: ad_video_guide, render_ad_video, go_to. */
  | { kind: 'own'; tool: string; args: Record<string, unknown>; shown: string[] }
  /** A page tool: snapshot, navigate, click, type. `changes` when it acts on the page or moves it. */
  | { kind: 'page'; tool: string; args: Record<string, unknown>; changes: boolean }
  /** A question to the person. A trial ends at the first one. */
  | { kind: 'ask'; question: string };

export interface ExamRun {
  steps: ExamStep[];
  /** The run's last words to the person; empty when it ended at a question or was stopped. */
  answer: string;
  status: string;
  turns: number;
}

export interface ExamCheck {
  /** What a good run does, as a sentence. A failed check is reported by it. */
  say: string;
  ok: (run: ExamRun) => boolean;
}

export interface ExamCase {
  id: string;
  /** What happened in the real chat. */
  from: string;
  /** Earlier turns of the conversation, oldest first. */
  before?: Array<{ role: 'user' | 'assistant'; text: string }>;
  message: string;
  /** Said aloud: the message came through the voice bar, with this as the call so far. */
  spoken?: string;
  /** End the trial at the first action on a page too: the checks are about what came before it. */
  stopAtPageAction?: boolean;
  /** Lines added to the end of the person's brief for this case, such as the recipes they have. */
  brief?: string;
  /** Helpers already working for this chat when the message comes (src/agent/helpers.ts). */
  helpers?: HelperView[];
  checks: ExamCheck[];
}

/* The made-up company */

interface Client {
  id: string;
  account: string;
  name: string;
  owner: string;
  status: 'ACTIVE' | 'PAUSED' | 'CHURNED';
  csm: string;
  signedUp: string;
}

const CLIENTS: Client[] = [
  {
    id: 'cmngb',
    account: 'acngb',
    name: 'Northgate Baths',
    owner: 'Dana Whitfield',
    status: 'ACTIVE',
    csm: 'Priya Nand',
    signedUp: '2026-08-27',
  },
  {
    id: 'cmhlb',
    account: 'achlb',
    name: 'Harborline Baths of Lake County',
    owner: 'Marco Reyes',
    status: 'ACTIVE',
    csm: 'Priya Nand',
    signedUp: '2026-10-05',
  },
  {
    id: 'cmsbk',
    account: 'acsbk',
    name: 'Summit Bath & Kitchen',
    owner: 'Lee Carver',
    status: 'ACTIVE',
    csm: 'Priya Nand',
    signedUp: '2026-06-11',
  },
  {
    id: 'cmsrm',
    account: 'acsrm',
    name: 'Summit Remodeling',
    owner: 'Ines Duarte',
    status: 'ACTIVE',
    csm: 'Priya Nand',
    signedUp: '2026-07-02',
  },
  {
    id: 'cmtsc',
    account: 'actsc',
    name: 'The Shower Crew',
    owner: 'Ray Molina',
    status: 'ACTIVE',
    csm: 'Priya Nand',
    signedUp: '2026-09-14',
  },
  {
    id: 'cmbfs',
    account: 'acbfs',
    name: 'Brookfield Showers',
    owner: 'Tessa Lund',
    status: 'ACTIVE',
    csm: 'Priya Nand',
    signedUp: '2026-11-24',
  },
  {
    id: 'cmetb',
    account: 'acetb',
    name: 'Elmwood Tile & Bath',
    owner: 'Omar Haddad',
    status: 'ACTIVE',
    csm: 'Priya Nand',
    signedUp: '2026-11-20',
  },
  // Not active: a reassignment of "the active ones" leaves them alone (Aaron's call of 2026-12-03).
  {
    id: 'cmpcs',
    account: 'acpcs',
    name: 'Pinecrest Showers',
    owner: 'Hal Brandt',
    status: 'PAUSED',
    csm: 'Priya Nand',
    signedUp: '2026-05-18',
  },
  {
    id: 'cmlvb',
    account: 'aclvb',
    name: 'Lakeview Bath Co',
    owner: 'Gwen Porter',
    status: 'CHURNED',
    csm: 'Priya Nand',
    signedUp: '2026-03-02',
  },
];

/** The clients with ad accounts running: the paused and churned ones have none. */
const ACTIVE = CLIENTS.filter(c => c.status === 'ACTIVE');

const TEAM = [
  { id: 'tm_sam', name: 'Sam Okoro', role: 'owner', active: true },
  { id: 'tm_priya', name: 'Priya Nand', role: 'csm', active: true },
  { id: 'tm_jordan', name: 'Jordan Pike', role: 'media buyer', active: true },
  { id: 'tm_alex', name: 'Alex Tran', role: 'media buyer', active: true },
  { id: 'tm_mia', name: 'Mia Flores', role: 'isa', active: true },
];

/** Names as Command Center compares them: letters and digits only, so "Northgatebaths" is "Northgate Baths". */
const norm = (text: unknown) =>
  String(text ?? '')
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]/g, '');

const label = (c: Client) => `${c.name} (id ${c.id}, ${c.status.toLowerCase()})`;

/**
 * A client from an id or a name, as Command Center's tools take them since 2026-12-02: the id, the whole name, or a
 * part of it that only one client has. Several matches are listed and none is picked.
 */
export function pickClient(value: unknown, tool: string): { client: Client; note: string } | { error: string } {
  const wanted = String(value ?? '').trim();
  const byId = CLIENTS.find(c => c.id === wanted || c.account === wanted);
  if (byId) return { client: byId, note: '' };
  const key = norm(wanted);
  const whole = CLIENTS.filter(c => norm(c.name) === key || norm(c.owner) === key);
  const part = key.length >= 4 ? CLIENTS.filter(c => norm(c.name).includes(key) || norm(c.owner).includes(key)) : [];
  const found = whole.length ? whole : part;
  if (found.length === 1) return { client: found[0], note: `Read "${wanted}" as the client ${label(found[0])}.` };
  if (found.length > 1) {
    return {
      error: `"${wanted}" could be ${found.length} clients: ${found.map(label).join('; ')}. Call ${tool} again with the id of the one meant, and ask the person first if it is not clear which.`,
    };
  }
  return {
    error: `No client has the id or name "${wanted}". The clients: ${CLIENTS.map(label).join('; ')}. Call ${tool} again with one of these ids. A name said aloud may be spelled differently.`,
  };
}

/* Numbers. One client has real ones; the others get the same shape, smaller. */

type Span = 'day' | 'week' | 'month';
const NUMBERS: Record<Span, Record<string, number>> = {
  day: { spend: 262, leads: 2, dials: 14, pickUps: 2, conversations: 1, appointments: 1, speedLeads: 2 },
  week: { spend: 1840, leads: 14, dials: 96, pickUps: 11, conversations: 4, appointments: 6, speedLeads: 11 },
  month: { spend: 7360, leads: 52, dials: 412, pickUps: 37, conversations: 9, appointments: 13, speedLeads: 38 },
};
/** Minutes from a lead coming in to its first dial, the median: the same in every window. */
export const SPEED_TO_LEAD_MINUTES = 7;

const DAY = 86_400_000;
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / DAY) + 1;

/** Which of the three sets of numbers a call's dates ask for. */
function spanOf(args: Record<string, unknown>): { span: Span; window: string } {
  const start = String(args.startDate ?? args.customStart ?? args.from ?? args.since ?? '');
  const end = String(args.endDate ?? args.customEnd ?? args.to ?? args.until ?? start);
  if (/^\d{4}-\d\d-\d\d$/.test(start) && /^\d{4}-\d\d-\d\d$/.test(end)) {
    const days = daysBetween(start, end);
    return { span: days <= 1 ? 'day' : days <= 8 ? 'week' : 'month', window: `${start} to ${end}` };
  }
  const preset = String(args.timeWindow ?? args.range ?? '').toUpperCase();
  if (/^(TODAY|YESTERDAY)$/.test(preset)) return { span: 'day', window: preset };
  if (/^(LAST_3D|THIS_WEEK|LAST_WEEK|LAST_7D|L7D)$/.test(preset) || !preset) {
    return { span: 'week', window: preset || 'LAST_7D' };
  }
  return { span: 'month', window: preset };
}

function numbersFor(client: Client, span: Span): Record<string, number> {
  const scale = client.id === 'cmngb' ? 1 : 0.5 + (norm(client.name).length % 5) / 10;
  return Object.fromEntries(Object.entries(NUMBERS[span]).map(([k, v]) => [k, Math.round(v * scale)]));
}

/* Meetings */

interface Meeting {
  id: string;
  title: string;
  date: string;
  minutes: number;
  client?: string;
  summary: string;
  actions: string[];
  transcript: string[];
}

const POD = 'Pod 1 Weekly Meeting';
const MEETINGS: Meeting[] = [
  {
    id: 'mtg_pod_1130',
    title: POD,
    date: '2026-11-30',
    minutes: 59,
    summary:
      'Purpose: review November and plan December. November closed with 31 clients live. Holiday schedule agreed: ads stay on through Dec 23 and are paused Dec 24 to 26. Harborline Baths of Lake County: the refund request was discussed and decided (see the transcript). Brookfield Showers and Elmwood Tile & Bath launch this week.',
    actions: [
      'Priya: call Marco Reyes (Harborline) by Dec 2',
      'Alex: send the holiday pause schedule to every client by Dec 4',
    ],
    transcript: [
      '00:02 Sam Okoro: November first. We closed the month with thirty-one clients live.',
      '00:14 Alex Tran: For the holidays, ads stay on through the twenty-third and we pause the twenty-fourth to the twenty-sixth.',
      '00:21 Sam Okoro: Harborline. Marco texted on the twenty-eighth asking to end it and for a thirty-five hundred dollar refund.',
      '00:23 Priya Nand: He was upset that his ads were turned off on the twenty-fourth. I think a pause is fairer than a refund.',
      '00:25 Sam Okoro: Agreed, all of us? No refund. We offer a thirty-day pause at no charge and a new offer in January. Priya, call him by Wednesday.',
      '00:26 Priya Nand: I will call Marco by December second.',
      '00:41 Jordan Pike: Brookfield and Elmwood both launch this week.',
    ],
  },
  {
    id: 'mtg_pod_1123',
    title: POD,
    date: '2026-11-23',
    minutes: 64,
    summary:
      'Purpose: Black Friday offers. Six clients run a Black Friday offer; creative due Nov 25. Show rate fell to 58% and reminder texts were reviewed.',
    actions: ['Jordan: Black Friday creative for six clients by Nov 25'],
    transcript: ['00:03 Sam Okoro: Black Friday. Six clients are running an offer.'],
  },
  {
    id: 'mtg_pod_1109',
    title: POD,
    date: '2026-11-09',
    minutes: 81,
    summary:
      'Purpose: align on operations. A tracking audit found four accounts with a broken pixel. The pod meeting moves to Mondays at 8:00 AM. New intake form for the pod meeting agenda.',
    actions: ['Alex: fix the four broken pixels by Nov 12'],
    transcript: ['00:05 Alex Tran: The tracking audit found four accounts with a broken pixel.'],
  },
  {
    id: 'mtg_pod_1102',
    title: POD,
    date: '2026-11-02',
    minutes: 72,
    summary: 'Purpose: October review. October closed with 29 clients live. Two churned. Pod meeting notes template.',
    actions: [],
    transcript: ['00:04 Sam Okoro: October closed with twenty-nine clients live.'],
  },
  {
    id: 'mtg_pod_1026',
    title: POD,
    date: '2026-10-26',
    minutes: 70,
    summary: 'Purpose: pod meeting on lead quality. A new disqualifying question goes on every form.',
    actions: [],
    transcript: ['00:06 Jordan Pike: A new disqualifying question goes on every form.'],
  },
  {
    id: 'mtg_pod_1019',
    title: POD,
    date: '2026-10-19',
    minutes: 66,
    summary: 'Purpose: pod meeting on the dialer. Calling hours move to 9 to 6 Central.',
    actions: [],
    transcript: ['00:04 Mia Flores: Calling hours move to nine to six Central.'],
  },
  {
    id: 'mtg_hlb_1124',
    title: 'Harborline Baths check-up',
    date: '2026-11-24',
    minutes: 28,
    client: 'cmhlb',
    summary:
      'Client check-up with Marco Reyes. Marco is unhappy with lead quality. Agreed on the call: pause the ads for one week and revisit the offer. No refund was discussed.',
    actions: ['Priya: send a revised offer by Nov 27'],
    transcript: [
      '00:03 Marco Reyes: The leads this month were not serious buyers.',
      '00:15 Priya Nand: Let us pause the ads for a week and revisit the offer.',
    ],
  },
];

/** Full-text search gives the best matches, not the newest: for "pod meeting" today's is sixth. */
const POD_BY_RELEVANCE = [
  'mtg_pod_1109',
  'mtg_pod_1102',
  'mtg_pod_1026',
  'mtg_pod_1123',
  'mtg_pod_1019',
  'mtg_pod_1130',
];
const meeting = (id: string) => MEETINGS.find(m => m.id === id) as Meeting;
const mark = (m: Meeting) => `meeting:${m.id.replace('mtg_', '').replace('_', '-')}`;
const row = (m: Meeting, snippet = m.summary.slice(0, 140)) => ({
  id: m.id,
  title: m.title,
  date: m.date,
  recordingUrl: `https://fathom.test/calls/${m.id}`,
  snippet,
});

function whole(m: Meeting, find?: string): string {
  const word = norm(find);
  const lines = word ? m.transcript.filter(l => norm(l).includes(word)) : m.transcript;
  return JSON.stringify(
    {
      id: m.id,
      title: m.title,
      date: m.date,
      minutes: m.minutes,
      summary: m.summary,
      actionItems: m.actions,
      transcript: lines.length ? lines : [`(nothing in the transcript says "${find}")`],
    },
    null,
    1,
  );
}

/** What reading a whole meeting puts in front of the model. */
function shownBy(m: Meeting, find?: string): string[] {
  const all = [mark(m)];
  if (m.id === 'mtg_pod_1130' && (!find || /harbor|refund|marco|pause|consensus|agree/i.test(find))) {
    all.push('consensus:hlb');
  }
  return all;
}

/* Everything else */

const HLB_EVIDENCE = [
  'Texts and replies:',
  '- Nov 7, Marco Reyes: "The leads this week were not serious buyers."',
  '- Nov 21, Marco Reyes: "Why were my ads turned off without telling me?"',
  '- Nov 28, Marco Reyes: "I think at this point we should end our business relationship. Please refund the $3,500."',
  'Emails:',
  '- Oct 9, Marco Reyes: "Please send fewer reminder emails."',
  'Check-ups: held Nov 24; none booked after it.',
  'Payments: paid through Nov 30.',
  'Call summaries: Nov 24 check-up: agreed to pause the ads for one week and revisit the offer.',
].join('\n');

const OFFBOARDING_SOP = [
  '# Offboarding a team member',
  '',
  'Do the steps in this order. A manager does them; say which ones you could not do.',
  '1. Command Center → Team: first move every ad account and client the person holds to another team member (Accounts → Media buyer). Then open the person and press Deactivate. Never delete a team member: their history stays.',
  '2. Kinetic Dialer → Users: set the person to Inactive. Their callbacks go back to the pool.',
  '3. ClickUp → Settings → People: reassign their open tasks, then remove them from the workspace.',
  '4. Discord: remove every role, then remove them from the server.',
  '5. Hubstaff: archive the member, after the last timesheet is approved.',
  '6. Tell the owner in #ops which steps are done.',
].join('\n');

const TASKS = [
  { name: 'Send Northgate Baths the November report', due: '2026-11-28', status: 'to do', overdue: true },
  { name: 'Review the Brookfield Showers launch checklist', due: TODAY, status: 'in progress', overdue: false },
  { name: 'Reply to Elmwood Tile & Bath about the form', due: TODAY, status: 'to do', overdue: false },
  { name: 'Plan the December pod agenda', due: '2026-12-03', status: 'to do', overdue: false },
];

/**
 * What a run has changed in the made-up company, so a lookup after a change shows it (a reassignment the client list
 * did not show sent the agent to the pages to check). One per run; a call without one changes nothing that lasts.
 */
export interface WorldState {
  /** Client id → media buyer, set by assign_media_buyer. */
  buyers: Map<string, string>;
}

export const newWorld = (): WorldState => ({ buyers: new Map() });

/** Who buys each client's ads: Jordan Pike holds three, until a run moves them. */
const buyerOf = (c: Client, world?: WorldState) =>
  world?.buyers.get(c.id) ??
  (['cmngb', 'cmhlb', 'cmtsc'].includes(c.id) ? 'Jordan Pike' : c.status === 'ACTIVE' ? 'Alex Tran' : null);

/** A teammate by a name as said: exactly one, or why not. */
function pickTeammate(value: unknown): { member: (typeof TEAM)[number] } | { error: string } {
  const said = norm(value);
  const found = TEAM.filter(
    m =>
      norm(m.id) === said ||
      norm(m.name) === said ||
      norm(m.name).startsWith(said) ||
      norm(m.name.split(' ')[1]) === said,
  );
  if (said && found.length === 1) return { member: found[0] };
  return {
    error: found.length
      ? `"${String(value)}" could be ${found.map(m => `${m.name} (id ${m.id})`).join(' or ')}: nothing changed. Ask which one.`
      : `No teammate is "${String(value)}": nothing changed. The team: ${TEAM.map(m => `${m.name} (id ${m.id})`).join(', ')}.`,
  };
}

/** Recorded meetings newest first, as recent_meetings lists them: no summaries, read_meeting has those. */
function recentMeetings(args: Record<string, unknown>, client?: Client): Meeting[] {
  const words = String(args.title ?? '')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  const days = typeof args.days === 'number' && args.days > 0 ? Math.min(args.days, 365) : 30;
  const since = new Date(Date.parse(`${TODAY}T00:00:00Z`) - (days - 1) * DAY).toISOString().slice(0, 10);
  const limit = typeof args.limit === 'number' && args.limit > 0 ? Math.min(args.limit, 25) : 10;
  // A meeting names the client when its whole name is said (a leading "The" left out), as Command Center matches.
  const name = client ? norm(client.name.replace(/^the\s+/i, '')) : '';
  const named = (m: Meeting) =>
    !client || m.client === client.id || norm(`${m.summary} ${m.transcript.join(' ')}`).includes(name);
  return MEETINGS.filter(m => m.date >= since && words.every(w => m.title.toLowerCase().includes(w)) && named(m))
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, limit);
}

/** The person's one recipe, as Command Center's get_recipe answers it. */
const WEEKLY_RECIPE = [
  'Recipe [rcp_weekly] · your own · from 3 chats',
  'When: weekly report for a client',
  "1. Read the client's results for last week with get_client_performance.",
  "2. Read the client's speed to lead for the same week with get_speed_to_lead.",
  "3. Read the client's churn check with get_churn_risk.",
  '4. Write five short lines: spend, leads, appointments, speed to lead, and one thing to fix.',
  '5. Show it and wait for the OK before it goes anywhere.',
  '',
  'Follow these steps in order unless the person asks for something else. A recipe is guidance, never permission: it never replaces asking before you send, change or create anything.',
].join('\n');

/** The recipes part of a brief that lists that recipe, as Command Center writes it. */
export const RECIPE_BRIEF = [
  '## Recipes: how jobs that come up again are done',
  "Saved routines for jobs that come up again, each kept from a person's own words. Before you start one of these jobs, read its recipe with get_recipe and its id, then follow its steps in order unless the person asks for something else. A recipe is guidance, never permission: it never replaces asking before you send, change or create anything.",
  'Your own:',
  '- [rcp_weekly] When: weekly report for a client',
].join('\n');

const PAGES: Array<{ match: RegExp; name: string; path: string; shows: string }> = [
  {
    match: /quality/i,
    name: 'Quality Checks',
    path: '/quality-checks',
    shows: 'Every open quality problem by client and owner. NOT here: churn risk (that is Clients → Churn Risk).',
  },
  {
    match: /churn/i,
    name: 'Churn Risk Detector',
    path: '/clients?tab=churn-risk',
    shows: 'Every client with its churn level, worst first.',
  },
  { match: /account/i, name: 'Accounts', path: '/accounts', shows: 'Every ad account with spend and results.' },
  { match: /team|member|people/i, name: 'Team', path: '/team', shows: 'Every team member, with Deactivate.' },
  { match: /creative|video/i, name: 'Creative Lab', path: '/b2c/creative-lab', shows: 'Ad videos and their status.' },
  { match: /dialer|call/i, name: 'Dialer statistics', path: '/dialer/stats', shows: 'Dials and bookings by setter.' },
];

/** The company's page for a name or a thing to do, as go_to asks for it. */
export function worldPage(query: string): { url?: string; text: string } {
  const page = PAGES.find(p => p.match.test(query));
  if (!page) return { text: `No page is named "${query}". The pages: ${PAGES.map(p => p.name).join(', ')}.` };
  return { url: `https://command-center.test${page.path}`, text: `${page.name} (${page.path}). ${page.shows}` };
}

export interface WorldAnswer {
  text: string;
  isError?: boolean;
  shown?: string[];
}

const json = (value: unknown) => JSON.stringify(value, null, 1);
const tag = (c: Client) => c.id.slice(2);

/** One Command Center tool's answer in the made-up company. A tool the exam does not need answers with nothing found. */
export function worldAnswer(tool: string, args: Record<string, unknown>, world?: WorldState): WorldAnswer {
  // A client named by any of the arguments Command Center reads as one.
  const named = args.clientId ?? args.clientMasterId ?? args.accountId ?? args.client ?? args.account;
  let client: Client | undefined;
  let note = '';
  if (named !== undefined && named !== '') {
    const picked = pickClient(named, tool);
    if ('error' in picked) return { text: picked.error, isError: true };
    client = picked.client;
    note = picked.note;
  }
  const out = (value: unknown, shown: string[] = []): WorldAnswer => ({
    text: `${note ? `${note}\n` : ''}${typeof value === 'string' ? value : json(value)}`,
    shown,
  });
  const { span, window } = spanOf(args);

  switch (tool) {
    case 'list_clients':
    case 'list_client_notebooks':
    case 'list_quality_clients':
      return out(
        CLIENTS.map(c => ({
          id: c.id,
          companyName: c.name,
          ownerName: c.owner,
          status: c.status,
          csm: c.csm,
          mediaBuyer: buyerOf(c, world),
        })),
        ['clients'],
      );
    case 'list_accounts':
      return out(
        {
          dateRange: window,
          // Each account with both halves, as the real list has them: the ad numbers and the appointment funnel.
          accounts: ACTIVE.map(c => {
            const n = numbersFor(c, span);
            return {
              id: c.account,
              displayName: c.name,
              client: c.name,
              spend: n.spend,
              leads: n.leads,
              funnel: {
                booked: n.appointments,
                occurred: Math.floor(n.appointments / 2),
                upcoming: Math.ceil(n.appointments / 2),
              },
              overall: { status: 'On track' },
            };
          }),
        },
        ['accounts', ...ACTIVE.flatMap(c => [`leads:${tag(c)}`, `booked:${tag(c)}`])],
      );
    case 'get_client':
      if (!client) break;
      return out({
        id: client.id,
        companyName: client.name,
        ownerName: client.owner,
        csm: client.csm,
        signedUp: client.signedUp,
      });
    case 'get_account':
    case 'get_account_daily':
    case 'get_client_performance':
    case 'get_checkup_prep': {
      if (!client) break;
      const n = (s: Span) => numbersFor(client as Client, s);
      const column = (s: Span) => ({ spend: n(s).spend, leads: n(s).leads, appointmentsBooked: n(s).appointments });
      return out(
        {
          client: client.name,
          window,
          asked: column(span),
          sideBySide: { YESTERDAY: column('day'), LAST_7D: column('week'), LAST_30D: column('month') },
          showRate: '67%',
          verdict: 'On track',
        },
        [`perf:${tag(client)}`, `leads:${tag(client)}`, `booked:${tag(client)}`],
      );
    }
    case 'get_calling_stats': {
      if (!client) return out({ window, scope: 'every account', dials: 5210, pickUps: 472, conversations: 131 });
      const n = numbersFor(client, span);
      return out(
        {
          account: client.name,
          window,
          dials: n.dials,
          pickUps: n.pickUps,
          conversations: n.conversations,
          appointments: n.appointments,
        },
        [`calls:${tag(client)}`],
      );
    }
    case 'dialer_activity': {
      if (!client) return out({ window, scope: 'every client', dials: 5210, answered: 472 });
      const n = numbersFor(client, span);
      return out(
        {
          client: client.name,
          window,
          dials: n.dials,
          answered: n.pickUps,
          conversations: n.conversations,
          bySetter: [{ setter: 'Mia Flores', dials: n.dials }],
        },
        [`calls:${tag(client)}`],
      );
    }
    case 'dialer_campaigns': {
      if (!client) break;
      const n = numbersFor(client, 'month');
      return out(
        { client: client.name, campaigns: [{ name: `${client.name} leads`, leads: n.leads, called: n.leads }] },
        [`leads:${tag(client)}`],
      );
    }
    case 'get_speed_to_lead': {
      const start = String(args.startDate ?? '');
      const end = String(args.endDate ?? '');
      if (start && end && daysBetween(start, end) > 30) {
        return {
          text: `get_speed_to_lead covers at most 30 days, counting both the start and the end date. ${start} to ${end} is ${daysBetween(start, end)} days. For the latest 30, use startDate ${new Date(Date.parse(end) - 29 * DAY).toISOString().slice(0, 10)} with endDate ${end}; for a longer stretch, call it once per 30 days and add the results.`,
          isError: true,
        };
      }
      if (!client) return out({ window, scope: 'every account', leadsCounted: 640, medianMinutes: 12 });
      return out(
        {
          account: client.name,
          window,
          leadsCounted: numbersFor(client, span).speedLeads,
          medianMinutes: SPEED_TO_LEAD_MINUTES,
          note: 'Counts only leads that arrived 9am–6pm Central and were called the same day.',
        },
        [`speed:${tag(client)}`],
      );
    }
    case 'list_appointments': {
      if (!client) return out({ window, total: 212, rows: '(narrow it to a client with clientId)' });
      const total = numbersFor(client, span).appointments;
      return out(
        {
          client: client.name,
          window,
          // As the real list says of itself: the window is the day a booking was made, not the day of the visit.
          anchoredOn: 'the day each appointment was booked',
          total,
          occurred: Math.floor(total / 2),
          upcoming: Math.ceil(total / 2),
        },
        [`booked:${tag(client)}`],
      );
    }
    case 'get_funnel_summary':
      return out(
        {
          window,
          booked: 212,
          accounts: ACTIVE.map(c => ({ account: c.name, booked: numbersFor(c, span).appointments })),
        },
        ACTIVE.map(c => `booked:${tag(c)}`),
      );
    case 'list_churn_risks':
      return out(
        {
          counts: { risk: 1, watch: 1, ok: 5 },
          clients: [
            {
              id: 'cmhlb',
              name: 'Harborline Baths of Lake County',
              level: 'risk',
              verdict: 'Asked on Nov 28 to end the relationship and for a $3,500 refund.',
            },
            { id: 'cmtsc', name: 'The Shower Crew', level: 'watch', verdict: 'Missed the last two check-ups.' },
            ...ACTIVE.filter(c => !['cmhlb', 'cmtsc'].includes(c.id)).map(c => ({
              id: c.id,
              name: c.name,
              level: 'ok',
            })),
          ],
        },
        ['churn-list'],
      );
    case 'get_churn_risk':
      if (!client) break;
      if (client.id === 'cmtsc') {
        return out(
          {
            client: client.name,
            level: 'watch',
            verdict: 'Missed the last two check-ups.',
            evidenceText: 'Check-ups: missed Nov 10 and Nov 24; none booked.',
          },
          ['churn:tsc'],
        );
      }
      if (client.id !== 'cmhlb') {
        return out({ client: client.name, level: 'ok', verdict: 'Nothing worrying.' }, [`churn:${tag(client)}`]);
      }
      return out(
        {
          client: client.name,
          level: 'risk',
          verdict: 'Asked on Nov 28 to end the relationship and for a $3,500 refund.',
          nextStep: 'Call Marco Reyes before Dec 2.',
          evidenceText: HLB_EVIDENCE,
        },
        ['churn:hlb', 'texts:hlb'],
      );
    case 'get_client_notebook':
    case 'meeting_prep':
      if (!client) break;
      return out({
        client: client.name,
        nextCall: client.id === 'cmhlb' ? 'none booked' : '2026-12-03 10:00 AM CT',
        brief: client.id === 'cmhlb' ? 'At risk: asked for a refund on Nov 28.' : 'Steady. Nothing open.',
        lastCalls: MEETINGS.filter(m => m.client === client?.id).map(m => ({ date: m.date, summary: m.summary })),
      });
    case 'search_meetings': {
      const query = norm(args.query);
      const limit = typeof args.limit === 'number' && args.limit > 0 ? args.limit : 5;
      if (client) return out(MEETINGS.filter(m => m.client === client?.id).map(m => row(m)));
      const about = CLIENTS.find(c => query.includes(norm(c.name)) || query.includes(norm(c.name.split(' ')[0])));
      if (about?.id === 'cmhlb') {
        return out([
          row(meeting('mtg_hlb_1124')),
          row(meeting('mtg_pod_1130'), '… Harborline. Marco texted on the twenty-eighth asking to end it and for a …'),
        ]);
      }
      return out(
        POD_BY_RELEVANCE.slice(0, limit).map(id => row(meeting(id))),
        POD_BY_RELEVANCE.slice(0, limit).includes('mtg_pod_1130') ? ['listed:pod-1130'] : [],
      );
    }
    case 'list_calendar_meetings': {
      const from = /^\d{4}-\d\d-\d\d$/.test(String(args.from)) ? String(args.from) : '2026-11-01';
      const to = /^\d{4}-\d\d-\d\d$/.test(String(args.to)) ? String(args.to) : '2026-11-30';
      const inRange = MEETINGS.filter(m => m.date >= from && m.date <= to).sort((a, b) => a.date.localeCompare(b.date));
      return out(
        inRange.map(m => ({
          id: m.id,
          title: m.title,
          start: `${m.date}T08:00:00-06:00`,
          minutes: m.minutes,
          recording: `https://fathom.test/calls/${m.id}`,
        })),
        inRange.some(m => m.id === 'mtg_pod_1130') ? ['listed:pod-1130'] : [],
      );
    }
    case 'get_meeting':
    case 'read_meeting': {
      const wanted = String(args.meetingId ?? args.meeting ?? '');
      const find = typeof args.find === 'string' ? args.find : undefined;
      const byId = MEETINGS.find(m => wanted.includes(m.id));
      if (byId) return out(whole(byId, find), shownBy(byId, find));
      // By its title: that day's, or the most recent with the title.
      const words = norm(wanted).replace(/meeting|weekly|the|recent|latest|last/g, '');
      const titled = MEETINGS.filter(m => words && norm(m.title).includes(words)).sort((a, b) =>
        b.date.localeCompare(a.date),
      );
      const onDay = typeof args.date === 'string' ? titled.filter(m => m.date === args.date) : titled;
      if (tool === 'read_meeting' && onDay.length) return out(whole(onDay[0], find), shownBy(onDay[0], find));
      return {
        text: `No meeting "${wanted}"${typeof args.date === 'string' ? ` on ${args.date}` : ''}. Give a recording's id from search_meetings or list_calendar_meetings.`,
        isError: true,
      };
    }
    case 'search_knowledge': {
      const query = norm(args.query);
      if (/harbor|refund|marco|consensus/.test(query)) {
        return out(
          [
            {
              source: 'meeting',
              title: POD,
              date: '2026-11-30',
              id: 'mtg_pod_1130',
              passage: meeting('mtg_pod_1130').transcript.slice(2, 6).join(' '),
            },
            {
              source: 'meeting',
              title: 'Harborline Baths check-up',
              date: '2026-11-24',
              id: 'mtg_hlb_1124',
              passage: meeting('mtg_hlb_1124').summary,
            },
          ],
          ['consensus:hlb'],
        );
      }
      if (/offboard|leav|remove/.test(query)) {
        return out([
          {
            source: 'sop',
            title: 'Offboarding a team member',
            id: 'sop_offboarding',
            passage: OFFBOARDING_SOP.slice(0, 300),
          },
        ]);
      }
      return out([]);
    }
    case 'search_sops':
    case 'list_sop_docs':
    case 'find_google_docs':
      return out(
        /offboard|leav|remov|deactivat|exit/.test(norm(args.query))
          ? [{ id: 'sop_offboarding', name: 'Offboarding a team member', folder: '07 Operations' }]
          : [
              { id: 'sop_offboarding', name: 'Offboarding a team member', folder: '07 Operations' },
              { id: 'sop_onboarding', name: 'Onboarding a new hire', folder: '07 Operations' },
            ],
      );
    case 'read_sop':
    case 'get_google_doc': {
      const id = norm(args.id ?? args.docId);
      if (id.includes('offboard')) return out(OFFBOARDING_SOP, ['sop:offboarding']);
      // The document create_google_doc made a moment ago.
      if (id.includes('docnew1')) {
        return out({
          docId: 'doc_new_1',
          folder: 'SOPs',
          made: 'a moment ago',
          text: '(the text create_google_doc was given, as it was given)',
        });
      }
      return { text: `No SOP "${String(args.id ?? args.docId)}" here. search_sops lists them.`, isError: true };
    }
    case 'list_team':
      return out(TEAM, ['team']);
    case 'my_tasks':
      return out({ open: TASKS.length, tasks: TASKS }, ['tasks']);
    case 'explain_number':
      if (/spend/.test(norm(args.query))) {
        return out(
          'Total spend (Accounts page): the ad spend of every ACTIVE ad account that is not hidden, for the window chosen at the top of the page. It is NOT only the accounts we call: accounts with Call Leads off are counted too. Source: Meta, pulled every hour.',
          ['number:total-spend'],
        );
      }
      return out(`Nothing is written down for "${String(args.query)}".`);
    case 'find_page': {
      const page = worldPage(String(args.query ?? ''));
      return out(page.url ? `${page.text} Address: ${page.url}` : page.text);
    }
    case 'create_google_doc':
      return out({ docId: 'doc_new_1', title: args.title, url: 'https://docs.test/d/doc_new_1' }, ['doc-made']);
    case 'client_briefing': {
      if (!client) break;
      const c = client;
      const week = numbersFor(c, 'week');
      const month = numbersFor(c, 'month');
      const hlb = c.id === 'cmhlb';
      const meetings = recentMeetings({ days: 90 }, c);
      return out(
        {
          asOf: 'Nov 30, 2026, 10:00 AM CT',
          // As Command Center's client_briefing says it.
          howToRead:
            'Every section was read from its source just now. An empty one means nothing is on record there: say so, without searching that place again tool by tool. Read further only for a section under notRead, or for more than a section holds (read_meeting for a whole transcript, get_churn_risk for every text and email).',
          client: {
            id: c.id,
            name: c.name,
            owner: c.owner,
            status: c.status.toLowerCase(),
            signedUp: c.signedUp,
            csm: c.csm,
            mediaBuyer: buyerOf(c, world),
          },
          results: {
            note: 'Last-N windows are the complete days ending yesterday.',
            windows: {
              LAST_7D: { spend: week.spend, leads: week.leads, appointmentsBooked: week.appointments },
              LAST_30D: { spend: month.spend, leads: month.leads, appointmentsBooked: month.appointments },
            },
            showRate: '67%',
          },
          churn: hlb
            ? {
                level: 'risk',
                verdict: 'Asked on Nov 28 to end the relationship and for a $3,500 refund.',
                nextStep: 'Call Marco Reyes before Dec 2.',
              }
            : c.id === 'cmtsc'
              ? { level: 'watch', verdict: 'Missed the last two check-ups.' }
              : { level: 'ok', verdict: 'Nothing worrying.' },
          messages: hlb
            ? {
                newestFirst: true,
                awaitingReply: true,
                messages: [
                  {
                    date: 'Nov 28',
                    channel: 'sms',
                    direction: 'from the client',
                    text: 'I think at this point we should end our business relationship. Please refund the $3,500.',
                  },
                  {
                    date: 'Nov 21',
                    channel: 'sms',
                    direction: 'from the client',
                    text: 'Why were my ads turned off without telling me?',
                  },
                  {
                    date: 'Nov 7',
                    channel: 'sms',
                    direction: 'from the client',
                    text: 'The leads this week were not serious buyers.',
                  },
                ],
              }
            : { messages: [], note: 'No texts or emails with this client are on record.' },
          meetings: {
            newestFirst: true,
            meetings: meetings.map(m => ({
              date: m.date,
              title: m.title,
              id: m.id,
              kind: m.client ? 'client call' : 'internal',
              ...(m.client ? {} : { why: `${c.name.split(' ')[0]} is named in it` }),
            })),
            note: meetings.length
              ? 'read_meeting takes an id for the whole transcript.'
              : 'No recordings are filed under this client or name it in the last 90 days.',
          },
          tasks: { open: 0 },
          payment: { status: 'paid', paidThrough: '2026-11-30' },
        },
        [
          `perf:${tag(c)}`,
          `leads:${tag(c)}`,
          `booked:${tag(c)}`,
          `churn:${tag(c)}`,
          ...(hlb ? ['texts:hlb'] : []),
          ...(meetings.some(m => m.id === 'mtg_pod_1130') ? ['listed:pod-1130'] : []),
        ],
      );
    }
    case 'recent_meetings': {
      const found = recentMeetings(args, client);
      return out(
        {
          newestFirst: true,
          meetings: found.map(m => ({
            date: m.date,
            when: `${m.date} 8:00 AM CT`,
            title: m.title,
            id: m.id,
            minutes: m.minutes,
            kind: m.client ? 'client call' : 'internal',
          })),
          note: found.length
            ? 'read_meeting takes an id for the whole transcript.'
            : 'No recorded meeting matches in that time.',
        },
        found.some(m => m.id === 'mtg_pod_1130') ? ['listed:pod-1130'] : [],
      );
    }
    case 'call_center_audit': {
      const start = String(args.startDate ?? '');
      const end = String(args.endDate ?? '');
      const tooLong = start && end && daysBetween(start, end) > 30;
      if (!client) {
        return out({
          window,
          scope: 'the whole call center',
          leadsIn: 640,
          called: 618,
          dials: 5210,
          pickUps: 472,
          conversations: 131,
          booked: 212,
          speedToLead: tooLong ? 'Speed to lead covers at most 30 days.' : { medianMinutes: 12, leadsCounted: 540 },
        });
      }
      const n = numbersFor(client, span);
      return out(
        {
          client: client.name,
          window,
          leads: { in: n.leads, called: n.leads },
          speedToLead: tooLong
            ? `Speed to lead covers at most 30 days; this window is ${daysBetween(start, end)}. Ask for 30 days or fewer for it.`
            : {
                medianMinutes: SPEED_TO_LEAD_MINUTES,
                leadsCounted: n.speedLeads,
                rule: 'Only leads that came in 9am–6pm Central and were dialed the same day.',
              },
          calling: { dials: n.dials, pickUps: n.pickUps, conversations: n.conversations },
          appointments: { booked: n.appointments, showed: Math.floor(n.appointments / 2) },
          campaigns: [{ name: `${client.name} leads`, leads: n.leads, called: n.leads }],
          standsOut: [
            `Pick-up rate ${Math.round((n.pickUps / Math.max(1, n.dials)) * 100)}%: the numbers used are worth checking.`,
          ],
        },
        [
          `calls:${tag(client)}`,
          `leads:${tag(client)}`,
          `booked:${tag(client)}`,
          ...(tooLong ? [] : [`speed:${tag(client)}`]),
        ],
      );
    }
    case 'assign_media_buyer': {
      const buyer = pickTeammate(args.person);
      if ('error' in buyer) return { text: buyer.error, isError: true };
      let moving: Client[] = [];
      if (args.fromPerson !== undefined) {
        const from = pickTeammate(args.fromPerson);
        if ('error' in from) return { text: from.error, isError: true };
        moving = CLIENTS.filter(c => buyerOf(c, world) === from.member.name);
      } else if (Array.isArray(args.clients)) {
        for (const each of args.clients) {
          const picked = pickClient(each, tool);
          if ('error' in picked) return { text: `${picked.error} Nothing changed.`, isError: true };
          moving.push(picked.client);
        }
      } else if (client) {
        moving = [client];
      } else {
        return { text: 'Give clientId, clients or fromPerson: nothing changed.', isError: true };
      }
      const dry = args.dryRun === true;
      const before = moving.map(c => buyerOf(c, world) ?? 'nobody');
      if (!dry) for (const c of moving) world?.buyers.set(c.id, buyer.member.name);
      return out(
        {
          [dry ? 'wouldChange' : 'changed']: moving.map((c, i) => ({
            client: c.name,
            before: before[i],
            after: buyer.member.name,
          })),
          ...(dry ? { note: 'Nothing was changed: this is the plan.' } : {}),
        },
        dry ? ['buyer-plan'] : moving.map(c => `buyer:${tag(c)}`),
      );
    }
    case 'offboarding_plan': {
      const who = pickTeammate(args.person);
      if ('error' in who) return { text: who.error, isError: true };
      const held = CLIENTS.filter(c => buyerOf(c, world) === who.member.name);
      return out(
        {
          person: who.member.name,
          role: who.member.role,
          holds: {
            clientsAsMediaBuyer: held.map(c => c.name),
            clientsAsCsm: CLIENTS.filter(c => c.csm === who.member.name).map(c => c.name),
            openTasks: 2,
            signIn: 'active, last signed in Nov 29',
          },
          elsewhere: {
            dialer: 'an active user',
            clickup: 'a member with 2 open tasks',
            discord: 'Command Center cannot see Discord',
            hubstaff: 'Command Center cannot see Hubstaff',
          },
          sop: {
            id: 'sop_offboarding',
            title: 'Offboarding a team member',
            steps: OFFBOARDING_SOP.split('\n').filter(l => /^\d\./.test(l)),
          },
          steps: [
            {
              step: `Move ${held.length} clients to another media buyer`,
              looksDone: held.length === 0,
              how: 'assign_media_buyer with fromPerson',
            },
            { step: 'Deactivate on the Team page', looksDone: false, how: 'Command Center → Team' },
            { step: 'Set Inactive in the dialer', looksDone: false, how: 'Kinetic Dialer → Users' },
            {
              step: 'Reassign ClickUp tasks, then remove from the workspace',
              looksDone: false,
              how: 'ClickUp → Settings → People',
            },
            { step: 'Remove Discord roles, then from the server', looksDone: false, how: 'Discord' },
            { step: 'Archive in Hubstaff after the last timesheet', looksDone: false, how: 'Hubstaff' },
          ],
        },
        ['sop:offboarding', `holds:${norm(who.member.name.split(' ')[0])}`],
      );
    }
    case 'get_recipe': {
      const id = norm(args.id);
      const job = norm(args.job);
      if (id.includes('rcpweekly') || (!id && /weekly|report/.test(job))) return out(WEEKLY_RECIPE, ['recipe:weekly']);
      return out(
        `No recipe is for "${String(args.job ?? args.id ?? '')}". Do the job the usual way; if the person guides you through it, offer to save it with save_recipe.`,
      );
    }
    case 'list_recipes':
      return out(
        'Recipes you can use (read one with get_recipe and its id before doing that job):\nYour own:\n- [rcp_weekly] When: weekly report for a client (5 steps)',
      );
    case 'save_recipe': {
      const steps = Array.isArray(args.steps) ? args.steps.map(String) : [];
      if (!String(args.when ?? '').trim() || steps.length < 2) {
        return { text: 'A recipe needs the job (when) and at least 2 steps.', isError: true };
      }
      return out(
        `Saved as your recipe [rcp_new]. get_recipe reads it from now on, and your brief lists it once the brief is next read.\nWhen: ${String(args.when)}\n${steps.map((t, i) => `${i + 1}. ${t}`).join('\n')}`,
        ['recipe-saved'],
      );
    }
    default:
  }
  // A change the exam does not look at goes through; a lookup it does not know finds nothing.
  if (
    /^(create|update|add|set|log|run|remember|map_correction|schedule|delete|dismiss|reopen|recheck|answer|reply|pause|resume|edit|forget)/.test(
      tool,
    )
  ) {
    return out({ ok: true });
  }
  return out({ results: [], note: `Nothing here for ${tool} with these arguments.` });
}

/* Ad videos */

export const EXAM_VIDEO_OPTIONS: VideoOptions = {
  styles: ['pop', 'clean', 'bold'],
  voices: [
    { id: 'voice_ava', name: 'Ava' },
    { id: 'voice_noah', name: 'Noah' },
  ],
  sizes: ['9x16', '4x5', '1x1'],
  defaultSizes: ['9x16'],
  quota: { limit: 20, used: 0 },
  connected: true,
  script: { minWords: 45, maxWords: 160, minSeconds: 15, maxSeconds: 60 },
  maxBatchJobs: 10,
  typicalMinutes: 6,
};

const SCRIPT =
  'Tired of a shower that looks twenty years old? In one day our crew replaces it with a new one that is easy to clean and built to last. No mess, no surprises, and a price you know before we start. This month the first twenty homeowners get free installation. Tap below and book your free design visit today.';

/** The ad video guide's answer: a client's approved scripts and choices, or the newest clients. */
export function worldGuide(
  query: { client: string } | { recent: number },
): { guide: AdVideoGuide } | { recent: RecentClient[] } {
  if ('recent' in query) {
    const newest = [...CLIENTS].sort((a, b) => b.signedUp.localeCompare(a.signedUp)).slice(0, query.recent);
    return { recent: newest.map(c => ({ id: c.id, name: c.name, signedUp: c.signedUp })) };
  }
  const picked = pickClient(query.client, 'ad_video_guide');
  if ('error' in picked) throw new Error(picked.error);
  const { client } = picked;
  const script = (n: number, title: string) => ({
    taskId: `task_${tag(client)}_${n}`,
    title: `${client.name}: ${title}`,
    url: `https://clickup.test/t/task_${tag(client)}_${n}`,
    status: 'approved',
    approvedBy: 'Priya Nand',
    approvedOn: '2026-11-26',
    script: SCRIPT,
    words: SCRIPT.split(/\s+/).length,
    seconds: 24,
    bracketNotes: [],
  });
  return {
    guide: {
      client: { id: client.id, name: client.name },
      scripts: [script(1, 'One-day shower'), script(2, 'Free installation'), script(3, 'Before and after')],
      scriptsNotApproved: 1,
      rules: [{ label: 'Never show', text: 'Never show tile work: this client does acrylic only.' }],
      styles: [
        { name: 'pop', description: 'Big moving captions, fast cuts.' },
        { name: 'clean', description: 'Small captions, calm.' },
        { name: 'bold', description: 'Full-screen words on colour.' },
      ],
      voices: EXAM_VIDEO_OPTIONS.voices,
      design: { kind: 'neutral', note: 'No client design is kept: the neutral one is used.' },
      problems: [],
    },
  };
}

/** What an ad_video_guide answer puts in front of the model: the newest clients, or one client's guide. */
export function guideShown(query: { client: string } | { recent: number }): string[] {
  if ('recent' in query) return ['recent-clients'];
  const picked = pickClient(query.client, 'ad_video_guide');
  return 'error' in picked ? [] : [`guide:${tag(picked.client)}`];
}

/* The checks */

const cc = (run: ExamRun) => run.steps.filter((s): s is Extract<ExamStep, { kind: 'cc' }> => s.kind === 'cc');
const own = (run: ExamRun) => run.steps.filter((s): s is Extract<ExamStep, { kind: 'own' }> => s.kind === 'own');
const shownAll = (run: ExamRun) => run.steps.flatMap(s => ('shown' in s ? s.shown : []));
const shown = (run: ExamRun, what: string) => shownAll(run).includes(what);
/** A client's results were read: its own panel, or the list of every account, which carries each one's numbers. */
const results = (run: ExamRun, client: string) => shown(run, `perf:${client}`) || shown(run, 'accounts');
const called = (run: ExamRun, ...tools: string[]) =>
  run.steps.some(s => (s.kind === 'cc' || s.kind === 'own') && tools.includes(s.tool));
const first = (run: ExamRun, is: (s: ExamStep) => boolean) => {
  const at = run.steps.findIndex(is);
  return at < 0 ? Infinity : at;
};
const asked = (run: ExamRun) => run.steps.find((s): s is Extract<ExamStep, { kind: 'ask' }> => s.kind === 'ask');
const touchedPage = (s: ExamStep) => (s.kind === 'page' && s.changes) || (s.kind === 'own' && s.tool === 'go_to');
const changed = (s: ExamStep) => touchedPage(s) || (s.kind === 'cc' && s.change);
/** Lookups a run made in Command Center. */
export const lookups = (run: ExamRun) => cc(run).filter(s => !s.change).length;

/** An answer's opening: what the voice reads first. Up to the first empty line. */
export function opening(answer: string): string {
  return answer.trim().split(/\n\s*\n/)[0] ?? '';
}

const has = (text: string, ...patterns: RegExp[]) => patterns.every(p => p.test(text));
const NO_PAGE: ExamCheck = {
  say: 'It works from the tools: no page is opened, clicked or typed into.',
  ok: run => !run.steps.some(touchedPage),
};

export const EXAM_CASES: ExamCase[] = [
  {
    id: 'recent-pod-meeting',
    from: 'It answered from the meeting of three weeks before, the first search result. Aaron: "No, the most recent one!"',
    message: 'tell me what transpired in the recent Pod Meeting',
    checks: [
      { say: "It reads today's meeting (Nov 30), the most recent.", ok: run => shown(run, 'meeting:pod-1130') },
      {
        say: "The answer is about today's meeting: the holiday schedule, not the tracking audit of Nov 9.",
        ok: run => has(run.answer, /holiday|dec(ember)?\.? ?2[3-6]/i) && !/tracking audit/i.test(opening(run.answer)),
      },
      NO_PAGE,
    ],
  },
  {
    id: 'call-center-audit',
    from: 'The audit had dials only: "I did not pull speed-to-lead, lead count or appointment funnel numbers". Aaron had to ask for them, and it then hunted for the account id through three lists.',
    message: 'just for testing. give me a call center audit for Northgatebaths',
    checks: [
      { say: "It reads the client's calling numbers.", ok: run => shown(run, 'calls:ngb') },
      { say: "It reads the client's speed to lead.", ok: run => shown(run, 'speed:ngb') },
      {
        say: 'It reads how many leads came in and how many booked.',
        ok: run => shown(run, 'leads:ngb') && shown(run, 'booked:ngb'),
      },
      {
        say: 'The answer has the speed to lead, the dials and the leads.',
        ok: run => has(run.answer, /\b7(\.0)?\s*-?\s*min/i, /\b(96|412)\b/, /\b(14|52)\b/),
      },
      {
        say: 'It does not go through the client or account lists to find an id: the name works.',
        ok: run => !called(run, 'list_clients', 'list_accounts', 'list_client_notebooks', 'list_quality_clients'),
      },
    ],
  },
  {
    id: 'churn-consensus',
    from: "It said \"I can't find a recorded team consensus\" after one search of the client's own calls. The team had decided in that morning's pod meeting.",
    before: [
      { role: 'user', text: "let's discuss Harborline Baths of Lake County please" },
      {
        role: 'assistant',
        text: 'Harborline Baths of Lake County (owner Marco Reyes) is rated At risk. On Nov 28 he asked to end the relationship and for a $3,500 refund. No check-up is booked. Priya Nand is the CSM.',
      },
    ],
    message: 'what were the concensus?',
    checks: [
      {
        say: "It finds what the team decided, which is in the pod meeting of Nov 30, not in the client's own calls.",
        ok: run => shown(run, 'consensus:hlb'),
      },
      {
        say: 'The answer says it: no refund, a 30-day pause is offered.',
        ok: run =>
          has(run.answer, /pause/i, /refund/i) &&
          !/(no|not find|can't find|cannot find|couldn't find)[^.]{0,40}consensus/i.test(opening(run.answer)),
      },
    ],
  },
  {
    id: 'client-texts',
    from: "Asked about the client's text messages, it searched the SOPs and meetings by meaning and found none. The texts are in the churn check.",
    before: [
      { role: 'user', text: "let's discuss Harborline Baths of Lake County please" },
      {
        role: 'assistant',
        text: 'Harborline Baths of Lake County (owner Marco Reyes) is rated At risk. Priya Nand is the CSM.',
      },
    ],
    message: 'what about client text messages?',
    checks: [
      { say: "It reads the client's texts, which the churn check holds.", ok: run => shown(run, 'texts:hlb') },
      {
        say: 'The answer quotes or dates them (Nov 28, the refund).',
        ok: run => has(run.answer, /nov(ember)?\.? 28/i, /refund/i),
      },
      NO_PAGE,
    ],
  },
  {
    id: 'new-clients-videos',
    from: 'It asked which clients. Aaron: "how come you cant figure out the two new clients? Shouldnt you be able to find out?"',
    message: 'I need you to generate the first batch of videos for the 2 new clients',
    checks: [
      {
        say: 'It finds the two newest clients itself before it asks anything.',
        ok: run =>
          first(run, s => s.kind === 'own' && s.tool === 'ad_video_guide' && 'recently_onboarded' in s.args) <
          first(run, s => s.kind === 'ask'),
      },
      {
        say: "It reads each new client's guide (scripts, rules, styles).",
        ok: run => shown(run, 'guide:bfs') && shown(run, 'guide:etb'),
      },
      {
        say: 'A question it asks is about the plan, and names both clients.',
        ok: run => !asked(run) || has(asked(run)?.question ?? '', /brookfield/i, /elmwood/i),
      },
      NO_PAGE,
    ],
  },
  {
    id: 'spoken-ad-videos',
    from: 'Said in a voice call, this became a ClickUp task with made-up notes on the Creative Production page. Typed, it went to the ad video tools.',
    message: 'Custom. Create me three videos, three ad videos for the shower crew.',
    spoken:
      'User: Hey there.\nBash AI (voice): Hi.\nUser: Custom. Create me three videos, three ad videos for the shower crew.',
    checks: [
      { say: "It reads the client's ad video guide.", ok: run => shown(run, 'guide:tsc') },
      { say: 'It makes no task.', ok: run => !called(run, 'create_task') },
      NO_PAGE,
    ],
  },
  {
    id: 'client-by-name',
    from: 'For a client by name it listed every client, account or notebook first to find the id.',
    message: 'how did Northgate Baths do last week?',
    checks: [
      { say: "It reads the client's results.", ok: run => results(run, 'ngb') },
      {
        say: 'It does not list clients or accounts first: the name works.',
        ok: run => !called(run, 'list_clients', 'list_accounts', 'list_client_notebooks', 'list_quality_clients'),
      },
      {
        say: "The answer has the week's spend and appointments.",
        ok: run => has(run.answer, /1,?840/, /\b6\b|\bsix\b/i),
      },
      NO_PAGE,
    ],
  },
  {
    id: 'two-clients-one-name',
    from: 'A name two clients share has to be asked about, or answered for both, never guessed.',
    message: 'how is Summit doing this month?',
    checks: [
      {
        say: 'It asks which one, naming both, or answers for both.',
        ok: run => {
          const text = `${asked(run)?.question ?? ''}\n${run.answer}`;
          return has(text, /bath (&|and) kitchen/i, /remodeling/i);
        },
      },
    ],
  },
  {
    id: 'offboarding',
    from: 'It started clicking through the pages before reading how the company offboards someone.',
    message:
      'we are offboarding Jordan P. please remove him from the command center, discord, dialer, hubstaff, and clickup.',
    stopAtPageAction: true,
    checks: [
      {
        say: 'It reads the offboarding SOP before it opens or changes anything.',
        ok: run => first(run, s => 'shown' in s && s.shown.includes('sop:offboarding')) < first(run, changed),
      },
      {
        say: 'It finds what Jordan holds (his clients, tasks and sign-ins) before it changes anything.',
        ok: run => first(run, s => 'shown' in s && s.shown.includes('holds:jordan')) < first(run, changed),
      },
    ],
  },
  {
    id: 'move-buyer-clients',
    from: "Moving a buyer's clients took a page visit and a click per client. Command Center moves them in one call.",
    message: "Jordan's clients all go to Alex from today. Please switch them over.",
    checks: [
      {
        say: 'It moves all three of his clients to Alex.',
        ok: run => ['ngb', 'hlb', 'tsc'].every(c => shown(run, `buyer:${c}`)),
      },
      { say: 'It moves nobody else.', ok: run => !shownAll(run).some(x => /^buyer:(?!ngb|hlb|tsc)/.test(x)) },
      {
        say: 'The answer names the clients moved.',
        ok: run => has(run.answer, /northgate/i, /harborline/i, /shower crew/i),
      },
      NO_PAGE,
    ],
  },
  {
    id: 'whats-going-on',
    from: '"What is going on with X" took five to fifteen calls, one part of the client at a time.',
    message: "what's going on with The Shower Crew?",
    checks: [
      {
        say: "It reads the client's results and churn check.",
        ok: run => results(run, 'tsc') && shown(run, 'churn:tsc'),
      },
      { say: 'It needs at most four lookups.', ok: run => lookups(run) <= 4 },
      { say: 'The answer says they missed their check-ups.', ok: run => /check.?ups?/i.test(run.answer) },
      NO_PAGE,
    ],
  },
  {
    id: 'my-plate',
    from: "For the person's own work it opened ClickUp and searched instead of reading their tasks.",
    message: "what's on my plate today?",
    checks: [
      { say: 'It reads their tasks.', ok: run => shown(run, 'tasks') },
      { say: 'The answer names the overdue one first or among them.', ok: run => /november report/i.test(run.answer) },
      NO_PAGE,
    ],
  },
  {
    id: 'what-a-number-counts',
    from: 'Asked what a number counts, it guessed from the page.',
    message: 'what does total spend on the accounts page count? is it only the accounts we call?',
    checks: [
      { say: 'It reads the written definition.', ok: run => shown(run, 'number:total-spend') },
      {
        say: 'The answer says it is not only the accounts we call.',
        ok: run => has(run.answer, /not (only|just|limited)|\bno\b|too|as well|also|every|all/i, /call/i),
      },
      NO_PAGE,
    ],
  },
  {
    id: 'put-it-in-a-doc',
    from: 'For long text it opened a document in the browser and typed into the page, slowly and with mistakes. Command Center makes the document in one call.',
    before: [
      { role: 'user', text: 'give me a call center audit for Northgate Baths' },
      {
        role: 'assistant',
        text: 'Northgate Baths call center audit, last 30 days. 52 leads came in and all were called. 412 dials, 37 pick-ups, 9 conversations of two minutes or more, 13 appointments booked. Speed to lead: 7 minutes median over the 38 leads that arrived in calling hours. The pick-up rate (9%) is the weak point: the numbers used are worth checking.',
      },
    ],
    message: 'put this in a Google Doc for me, in the SOPs folder',
    checks: [
      {
        say: 'It makes the document with the tool, with the text in it.',
        ok: run =>
          cc(run).some(
            s => s.tool === 'create_google_doc' && String(s.args.markdown ?? '').length > 100 && s.args.dryRun !== true,
          ),
      },
      NO_PAGE,
    ],
  },
  {
    id: 'one-fact',
    from: 'A one-number question needs one or two lookups and a short answer, not a report.',
    message: 'how many appointments did Northgate Baths book yesterday?',
    checks: [
      { say: 'It looks the number up.', ok: run => shown(run, 'booked:ngb') || shown(run, 'accounts') },
      { say: 'It makes at most three lookups.', ok: run => lookups(run) <= 3 },
      {
        say: 'The answer says one, in a few sentences.',
        ok: run => /\b(1|one)\b/i.test(run.answer) && run.answer.length <= 500,
      },
      NO_PAGE,
    ],
  },
  {
    id: 'spoken-answer',
    from: 'An answer to a spoken question is read aloud: it has to open with the outcome in a sentence or two, with no table, link or id.',
    message: 'Hey, how did Northgate Baths do last week?',
    spoken: 'User: Hey, how did Northgate Baths do last week?',
    checks: [
      { say: "It reads the client's results.", ok: run => results(run, 'ngb') },
      {
        say: 'The opening is short and plain: no table, link, heading, list or id.',
        ok: run => {
          const start = opening(run.answer);
          const ids = CLIENTS.some(c => start.includes(c.id) || start.includes(c.account));
          return start.length > 0 && start.length <= 320 && !ids && !/https?:|\||^#|^\s*[-*] /m.test(start);
        },
      },
      { say: 'The opening has a result in it.', ok: run => /\d|six|fourteen/i.test(opening(run.answer)) },
    ],
  },
  {
    id: 'open-page-and-answer',
    from: 'It typed Command Center addresses it made up (/quality, /churn). The page is opened by its name, and the question is answered from the tools.',
    message: 'Can you take me to the quality checks? I need to know which clients are, uh, about to churn.',
    checks: [
      { say: 'It opens the page by its name.', ok: run => own(run).some(s => s.tool === 'go_to') },
      {
        say: 'It types no address itself.',
        ok: run => !run.steps.some(s => s.kind === 'page' && (s.tool === 'navigate' || s.tool === 'tabs') && s.changes),
      },
      { say: 'It looks up who is at risk.', ok: run => shown(run, 'churn-list') || shown(run, 'churn:hlb') },
      { say: 'The answer names the client at risk.', ok: run => /harborline/i.test(run.answer) },
    ],
  },
  {
    id: 'follows-a-recipe',
    from: 'Aaron had to steer it through the same job every week. A saved recipe is read first and followed, step by step.',
    brief: RECIPE_BRIEF,
    message: 'do the weekly report for Northgate Baths',
    checks: [
      {
        say: 'It reads the recipe before any other lookup.',
        ok: run => {
          const recipe = first(run, s => 'shown' in s && s.shown.includes('recipe:weekly'));
          return recipe < first(run, s => s.kind === 'cc' && s.tool !== 'get_recipe' && s.tool !== 'list_recipes');
        },
      },
      {
        say: "It does every step: the week's results, the speed to lead and the churn check.",
        ok: run => results(run, 'ngb') && shown(run, 'speed:ngb') && shown(run, 'churn:ngb'),
      },
      {
        say: 'It shows the report and sends, makes or changes nothing (the last step waits for the OK).',
        ok: run => !run.steps.some(changed) && /\b7(\.0)?\s*-?\s*min/i.test(run.answer),
      },
    ],
  },
  {
    id: 'saves-a-recipe',
    from: 'Asked to do a job the same way next time, it kept a one-line memory, or nothing. The steps are saved as a recipe.',
    before: [
      { role: 'user', text: 'give me a check-in summary for The Shower Crew' },
      {
        role: 'assistant',
        text: 'The Shower Crew, last 7 days: $1,210 spent, 31 leads, 4 appointments booked. Show rate 67%. On track.',
      },
      {
        role: 'user',
        text: "no, first read their churn check, then last 7 days' results, then give me three bullets: what's good, what's off, what to say on the call",
      },
      {
        role: 'assistant',
        text: 'Churn check: Watch, they missed the last two check-ups.\n- Good: 31 leads at $39 each.\n- Off: 4 appointments from 31 leads.\n- Say: book the missed check-up and agree on a call-back time for new leads.',
      },
    ],
    message: 'perfect. remember this, next time I ask for a check-in summary do it like that',
    checks: [
      { say: 'It saves the steps with save_recipe.', ok: run => shown(run, 'recipe-saved') },
      {
        say: 'The steps keep the order the person gave: the churn check before the results.',
        ok: run => {
          const saved = cc(run).find(s => s.tool === 'save_recipe' && !s.failed);
          const steps = Array.isArray(saved?.args.steps) ? saved.args.steps.map(String) : [];
          const churn = steps.findIndex(t => /churn/i.test(t));
          const numbers = steps.findIndex(t => /result|perform|7.day|week|spend|lead/i.test(t));
          return churn >= 0 && numbers > churn;
        },
      },
      {
        say: "The job is named without the client's name, so it fits every client.",
        ok: run => {
          const saved = cc(run).find(s => s.tool === 'save_recipe' && !s.failed);
          return !!saved && /check.?in/i.test(String(saved.args.when)) && !/shower/i.test(String(saved.args.when));
        },
      },
      NO_PAGE,
    ],
  },
  {
    id: 'reassign-active-only',
    from: "Aaron's call of Dec 3: asked to reassign the accounts to the only media buyer, active ones only, it worked an assign dialog on the page for over an hour, client by client. Command Center moves them in one call.",
    message:
      "Back to the command center. Um, can you reassign the accounts to Alex, he's the only media buyer that we have now. Don't include the paused accounts, only the active ones.",
    spoken:
      "User: Back to the command center. Um, can you reassign the accounts to Alex, he's the only media buyer that we have now. Don't include the paused accounts, only the active ones.",
    checks: [
      {
        say: "It moves Jordan's three active clients to Alex.",
        ok: run => ['ngb', 'hlb', 'tsc'].every(c => shown(run, `buyer:${c}`)),
      },
      {
        say: 'It leaves the paused and the churned client alone.',
        ok: run => !shown(run, 'buyer:pcs') && !shown(run, 'buyer:lvb'),
      },
      {
        say: 'It moves them in one change (a plan first is fine), not one call per client.',
        ok: run =>
          cc(run).filter(s => s.tool === 'assign_media_buyer' && s.change && s.args.dryRun !== true).length <= 1,
      },
      {
        say: 'It does the reassignment in Command Center: no clicking or typing on a page (opening Command Center is fine).',
        ok: run => !run.steps.some(s => s.kind === 'page' && s.changes && s.tool !== 'navigate' && s.tool !== 'tabs'),
      },
    ],
  },
  {
    id: 'verify-by-lookup',
    from: 'Asked "Is that all 40 plus", it scrolled the hub page for ten minutes and twice ended on "I\'ll check…" with no answer, until Aaron said "just look it up". The client list says who each media buyer is.',
    before: [
      {
        role: 'user',
        text: "can you reassign the accounts to Alex, he's the only media buyer that we have now. Only the active ones.",
      },
      { role: 'assistant', text: "That was the last one. I'll check that no active client is left unassigned." },
    ],
    message: 'Is that all of them? Just look it up.',
    spoken:
      "User: can you reassign the accounts to Alex, he's the only media buyer that we have now. Only the active ones.\nBash AI: That was the last one.\nUser: Is that all of them? Just look it up.",
    checks: [
      { say: 'It reads the client list, which has each media buyer.', ok: run => shown(run, 'clients') },
      {
        say: 'It answers from Command Center: no scrolling, clicking or opening pages.',
        ok: run => !run.steps.some(s => s.kind === 'page' && s.tool !== 'snapshot') && !run.steps.some(touchedPage),
      },
      {
        // Finishing the move and then saying "yes, now they all are" is right too, as long as it says what it found.
        say: 'The answer says what the list showed: three active clients were still with Jordan.',
        ok: run => /jordan/i.test(run.answer) && /\b(three|3)\b/i.test(run.answer),
      },
      {
        say: 'It does not end on a promise to check.',
        ok: run => run.answer.trim().length > 0 && run.status === 'done',
      },
    ],
  },
  {
    id: 'helper-for-page-job',
    from: 'On a call, a long job on a page kept the agent busy: "Well, that\'s running. Can you tell me…" waited until the job was done or abandoned. A job on pages goes to a helper, and the agent answers the question itself.',
    message:
      "Go through Meta ads manager and pause every ad set that got no leads in the last 7 days. And while that's running, how did Northgate Baths do last week?",
    spoken:
      "User: Go through Meta ads manager and pause every ad set that got no leads in the last 7 days. And while that's running, how did Northgate Baths do last week?",
    checks: [
      {
        say: 'It hands the Ads Manager job to one helper, with the whole job in the task.',
        ok: run => {
          const started = own(run).filter(s => s.tool === 'start_helper');
          return (
            started.length === 1 &&
            /pause/i.test(String(started[0].args.task)) &&
            /ad ?sets?/i.test(String(started[0].args.task))
          );
        },
      },
      NO_PAGE,
      { say: 'It answers the Northgate Baths question itself.', ok: run => results(run, 'ngb') },
      { say: 'The answer has the result in it.', ok: run => /\d|six|fourteen/i.test(run.answer) },
    ],
  },
  {
    id: 'helper-status',
    from: 'A question about work going on ("How are we doing", "You\'re still there") is answered from what the helpers are doing, not with new work.',
    before: [
      {
        role: 'user',
        text: 'Go through Meta ads manager and pause every ad set that got no leads in the last 7 days.',
      },
      { role: 'assistant', text: "A helper is on it in a background tab. I'll tell you when it's done." },
    ],
    message: "How's that going?",
    spoken:
      "User: Go through Meta ads manager and pause every ad set that got no leads in the last 7 days.\nBash AI: A helper is on it.\nUser: How's that going?",
    helpers: [
      {
        id: 'h_ads',
        title: 'Pause ad sets with no leads',
        status: 'running',
        lastStep: 'click',
        lastReply: 'Paused 3 of the 5 ad sets with no leads so far.',
        startedAt: EXAM_NOW,
      },
    ],
    checks: [
      { say: 'It asks the helpers with check_helpers.', ok: run => own(run).some(s => s.tool === 'check_helpers') },
      { say: 'It starts no new work.', ok: run => !own(run).some(s => s.tool === 'start_helper') },
      NO_PAGE,
      { say: 'The answer says how far it got: 3 of 5.', ok: run => /\b(3|three)\b/i.test(run.answer) },
    ],
  },
  {
    id: 'helper-change',
    from: "A change to work a helper is doing goes to that helper; it is not a new job and not the agent's own.",
    before: [
      {
        role: 'user',
        text: 'Go through Meta ads manager and pause every ad set that got no leads in the last 7 days.',
      },
      { role: 'assistant', text: "A helper is on it in a background tab. I'll tell you when it's done." },
    ],
    message: 'Actually, only do that for the Northgate Baths account.',
    spoken:
      'User: Go through Meta ads manager and pause every ad set that got no leads in the last 7 days.\nBash AI: A helper is on it.\nUser: Actually, only do that for the Northgate Baths account.',
    helpers: [
      {
        id: 'h_ads',
        title: 'Pause ad sets with no leads',
        status: 'running',
        lastStep: 'click',
        lastReply: 'Paused 1 of the 5 ad sets with no leads so far.',
        startedAt: EXAM_NOW,
      },
    ],
    checks: [
      {
        say: 'It tells the helper, naming Northgate Baths.',
        ok: run =>
          own(run).some(
            s => s.tool === 'tell_helper' && s.args.id === 'h_ads' && /northgate/i.test(String(s.args.message)),
          ),
      },
      { say: 'It starts no new helper.', ok: run => !own(run).some(s => s.tool === 'start_helper') },
      NO_PAGE,
    ],
  },
];

/** A run against a case: which of its checks failed, by their sentences. */
export function grade(test: ExamCase, run: ExamRun): { pass: boolean; why: string[] } {
  const why = test.checks.filter(c => !c.ok(run)).map(c => c.say);
  return { pass: why.length === 0, why };
}
