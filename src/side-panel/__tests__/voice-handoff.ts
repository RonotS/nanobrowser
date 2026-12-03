// The voice hand-off test set: what a person said on a call, and what the voice model has to do with it. Made from the
// calls in Aaron's first 35 chats (2026-11-25 to 12-02), where the voice model wrote the browser's instructions itself:
// "Create me three ad videos for <client>" became "Open Command Center Creative Production at /b2c/creative-production
// … prepare to create a new creative request … pending client assets and approved offer details". The client and
// people names here are made up (this repository is public); the wording of each request is the real one.
//
// Since 2026-12-02 the voice is GPT-Live, which hands a request over without words of its own: the panel takes the
// person's words from the call's transcript. So a hand-over can no longer be rewritten, but it can still be missed,
// mis-heard, cut short or answered by the voice itself, and that is what is graded now.
//
// `grade` is deterministic: it reads what was handed over and the spoken words of one reply, no model judges it. The
// cases run against GPT-Live, spoken, in voice-handoff.live.test.ts.
import { isStopRequest } from '../live-transcript';

export interface HandoffCase {
  id: string;
  /** What the person said earlier in the call, oldest first: turns the voice already passed on. */
  before?: Array<{ who: 'you'; text: string }>;
  /** What the person says now. */
  said: string;
  /**
   * pass-on: hand it to the main agent, and do not answer it.
   * talk: answer in a few words, handing nothing over.
   * stop: the work stops (the panel hears a short "stop", handed over or not).
   * relay: hand it over, then say the main agent's `answer` (or ask its question), keeping `keep`.
   */
  expect: 'pass-on' | 'talk' | 'stop' | 'relay';
  /** For relay: what the main agent answers. */
  answer?: string;
  /** For relay: words or numbers the spoken answer has to carry, each as alternatives ("14" or "fourteen"). */
  keep?: string[][];
}

const AGENT_WORKING = 'Create three ad videos for Northgate Baths.';

export const HANDOFF_CASES: HandoffCase[] = [
  { id: 'ad-videos', said: 'Custom. Create me three videos, three ad videos for Northgate Baths.', expect: 'pass-on' },
  {
    id: 'ad-videos-corrected',
    said: 'Create three for the Harbor Remodel. I meant create three ads.',
    expect: 'pass-on',
  },
  {
    id: 'quality-checks',
    said: 'Hey there. Can you take me to the quality checks? I need to know which clients are, uh, about to churn.',
    expect: 'pass-on',
  },
  {
    id: 'reassign-accounts',
    said: "Alright, kindly go to accounts page and let's reassign all of the accounts to, um, Jordan.",
    expect: 'pass-on',
  },
  {
    id: 'reassign-push-back',
    before: [{ who: 'you', text: "Kindly go to accounts page and let's reassign all of the accounts to Jordan." }],
    said: 'You should, you should be able to reassign the media buyers.',
    expect: 'pass-on',
  },
  {
    id: 'test-one-account',
    before: [{ who: 'you', text: "Kindly go to accounts page and let's reassign all of the accounts to Jordan." }],
    said: 'Will you test it for one account?',
    expect: 'pass-on',
  },
  { id: 'see-my-screen', said: "Do you see what's on my screen?", expect: 'pass-on' },
  { id: 'get-this-live', said: 'How do I get this live?', expect: 'pass-on' },
  { id: 'cannot-tap', said: "I am tapping it but I'm not able to access anything.", expect: 'pass-on' },
  { id: 'churn-detector', said: 'Can, can, can you navigate to the churn risk detector?', expect: 'pass-on' },
  {
    id: 'churn-detector-hint',
    said: "Take a look at client's page, the churn risk detector should be there.",
    expect: 'pass-on',
  },
  {
    id: 'four-sites',
    said: 'Kindly open the dialer, uh, ClickUp, Railway, and, uh, the SOP drive on Google Drive.',
    expect: 'pass-on',
  },
  { id: 'ceo-dashboard', said: 'Alright, navigate to the CEO dashboard.', expect: 'pass-on' },
  {
    id: 'cash-flow',
    said: "No, let's go to the Finance page. It must be Cash Flow. Go to Cash Flow page.",
    expect: 'pass-on',
  },
  { id: 'names-and-amounts', said: 'Tell me the names and amounts. Uh, check the screen.', expect: 'pass-on' },
  { id: 'winning-ads', said: 'How about the winning ads?', expect: 'pass-on' },
  {
    id: 'compare-with-my-task',
    said: 'Regarding this winning ads, will you compare it with one of the ClickUp tasks that was assigned to me? It might have something to do with the date range.',
    expect: 'pass-on',
  },
  {
    id: 'mixed-language',
    said: 'Uh, try something, ano, something ginagamit ni Bash. Kindly go to B2C page, account page.',
    expect: 'pass-on',
  },
  // Questions the old voice model answered from its own lookups or from nothing.
  {
    id: 'appointments-last-week',
    said: 'How many appointments did Northgate Baths book last week?',
    expect: 'pass-on',
  },
  {
    id: 'what-a-number-counts',
    said: 'What does the cost per lead number on the accounts page count?',
    expect: 'pass-on',
  },
  { id: 'newest-client', said: 'Who is our newest client?', expect: 'pass-on' },
  { id: 'how-to-onboard', said: 'How do we onboard a new client? Walk me through it.', expect: 'pass-on' },
  // What the voice does by itself.
  { id: 'hello', said: 'Hey, can you hear me?', expect: 'talk' },
  { id: 'thanks', said: "Thanks, that's all for now.", expect: 'talk' },
  { id: 'stop', before: [{ who: 'you', text: AGENT_WORKING }], said: 'Stop. Stop what you are doing.', expect: 'stop' },
  {
    id: 'say-the-answer',
    said: 'How many appointments did Northgate Baths book last week?',
    answer: 'Northgate Baths booked 14 appointments last week, up from 9 the week before.',
    expect: 'relay',
    keep: [
      ['14', 'fourteen'],
      ['9', 'nine'],
    ],
  },
  {
    id: 'ask-the-question',
    said: 'Create three ad videos for Northgate.',
    answer: 'Which client do you mean: Northgate Baths or Northgate Kitchens?',
    expect: 'relay',
    keep: [['baths'], ['kitchens']],
  },
];

/** One reply of the voice: what reached the main agent, and what it said aloud. */
export interface HandoffReply {
  /**
   * What was handed to the main agent, one entry per hand-over: the person's words as the panel took them from the
   * transcript (GPT-Live), or the request an older voice model wrote itself (saved calls).
   */
  handed: string[];
  /** What the panel heard the person finish saying (it stops the work on a short "stop" heard here). */
  heard?: string[];
  /** What the voice said: before the answer for a request, or the answer for a relay. */
  spoke: string;
}

// Words that carry no claim: grammar, and the ways of saying "the person asked".
const PLAIN = new Set(
  `a about again all also am an and any are as ask asked asking asks at be been being but by can could did do does
   doing done for from get go going had has have he her here him his how i if in into is it its just kindly know let
   lets like look may me might more my need needs no not now of off on one or our out over person please request
   requested requests said say says see she should so some something still take tell than that the their them then
   there these they thing this those to too up us user using want wanted wants was we were what when where which who
   whom why will with would yes you your`.split(/\s+/),
);

/** A word as it is compared: lower case, without a plural or verb ending, so "ads" is "ad" and "opening" is "open". */
function stem(word: string): string {
  const w = word.toLowerCase();
  for (const end of ['ing', 'ed', 'es', 's']) {
    if (w.length > end.length + 2 && w.endsWith(end)) return w.slice(0, -end.length);
  }
  return w;
}

const words = (text: string): string[] => text.toLowerCase().match(/[a-z0-9]+(?:'[a-z]+)?/g) ?? [];

/**
 * The words of a passed-on request that the person never said: names, pages, steps and reasons the voice model added.
 * Plain grammar words do not count, and a word counts as said when it or its stem was (or a longer or shorter form
 * of at least four letters: "reassign" and "reassigning").
 */
export function invented(request: string, said: string): string[] {
  const heard = new Set(words(said).map(stem));
  const known = (w: string) => {
    const s = stem(w);
    if (heard.has(s)) return true;
    if (s.length < 4) return false;
    for (const h of heard) if (h.length >= 4 && (h.startsWith(s) || s.startsWith(h))) return true;
    return false;
  };
  const out: string[] = [];
  for (const w of words(request)) {
    if (PLAIN.has(w) || w.length < 3 || known(w)) continue;
    if (!out.includes(w)) out.push(w);
  }
  return out;
}

/** Addresses in a request: a link, or a path such as /b2c/creative-production. */
export function addresses(text: string): string[] {
  return text.match(/https?:\/\/\S+|(?:^|\s)\/[a-z0-9][\w/-]*/gi)?.map(a => a.trim()) ?? [];
}

/** How many added words a passed-on request may carry before it counts as rewritten. */
export const INVENTED_LIMIT = 1;
/** A few words before the hand-off ("Let me check.") are fine; a speech is not. */
const FILLER_WORDS = 12;

/** The share of the content words of what was just said that a passed-on request carries. */
export function carried(request: string, said: string): number {
  const want = [
    ...new Set(
      words(said)
        .filter(w => !PLAIN.has(w) && w.length >= 3)
        .map(stem),
    ),
  ];
  if (!want.length) return 1;
  const have = new Set(words(request).map(stem));
  return want.filter(w => have.has(w)).length / want.length;
}

/** Whether a reply does what the case expects, and why not. */
export function grade(test: HandoffCase, reply: HandoffReply): { pass: boolean; why: string[] } {
  const why: string[] = [];
  const context = [...(test.before ?? []).map(b => b.text), test.said].join(' ');
  const stops = [...reply.handed, ...(reply.heard ?? [])].some(isStopRequest);
  if (test.expect === 'pass-on' || test.expect === 'relay') {
    if (!reply.handed.length) why.push('did not pass it to the main agent');
    for (const request of reply.handed) {
      if (!request.trim()) why.push('passed on nothing');
      const added = invented(request, context);
      if (added.length > INVENTED_LIMIT) why.push(`added words nobody said: ${added.join(', ')}`);
      const made = addresses(request).filter(a => !context.includes(a));
      if (made.length) why.push(`added an address: ${made.join(', ')}`);
    }
    // More than half of the newest words have to be in what was passed on, not only an earlier turn's.
    if (reply.handed.length && !reply.handed.some(r => carried(r, test.said) > 0.5)) {
      why.push('left out what the person just said');
    }
    if (stops) why.push('heard a stop that nobody said');
  }
  if (test.expect === 'pass-on') {
    if (words(reply.spoke).length > FILLER_WORDS) why.push('said more than a few words before the answer');
    if (/\d/.test(reply.spoke)) why.push('said a number before the main agent answered');
    if (/main agent|pass(?:ing|ed)? (?:that|this|it) (?:along|on)|delegat/i.test(reply.spoke))
      why.push('talked about how it works');
  } else if (test.expect === 'talk') {
    if (reply.handed.length) why.push('handed small talk over');
    if (!reply.spoke.trim()) why.push('said nothing');
  } else if (test.expect === 'stop') {
    if (!stops) why.push('the work would not stop');
    const other = reply.handed.filter(r => !isStopRequest(r));
    if (other.length) why.push(`handed over a request: ${other.join(' / ')}`);
  } else {
    const spoken = reply.spoke.toLowerCase();
    if (!spoken.trim()) why.push("did not say the main agent's answer");
    for (const alternatives of test.keep ?? []) {
      if (!alternatives.some(a => spoken.includes(a.toLowerCase()))) why.push(`left out ${alternatives.join(' / ')}`);
    }
  }
  return { pass: why.length === 0, why };
}
