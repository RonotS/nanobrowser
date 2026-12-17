// Progress and read-back on a voice call. Pure: no browser, no network.
//
// Aaron 2026-12-06, after his calls of Dec 3 and 4: asked "what's the update on the first one" while the main agent
// worked, he got nothing for a minute (GPT-Live does not hand a status question over; it says "Still pulling it
// together." by itself, checked live the same day), and his question was then glued onto his next request. Asked to
// "read it out", the main agent looked things up again and wrote a new answer, because the voice only ever had the first
// 1,400 characters of the old one. So the panel now answers both itself, at once: how the work is going, from what the
// run shows (the step it is on, its last note), and the last answer read back from where the voice stopped. And the
// voice starts on an answer while it is still being written, instead of after the whole of it.
import type { DisplayEntry, ToolRow } from '@src/ui/protocol';
import { isStopRequest, plainSpoken, SPOKEN_LIMIT } from './live-transcript';

/**
 * Asked after the outcome of an answer when there is more (Aaron 2026-12-10, after a call where each answer took about a
 * minute to read: the outcome first, then "Want the details?"). A yes reads the rest from where the voice stopped.
 */
export const OFFER_REST = 'Want the details?';
/** An answer this short is said whole: there are no details worth asking about. */
export const WHOLE_ANSWER_LIMIT = 450;
/** Asked when a read-back stops before the end of a very long answer. */
export const OFFER_MORE = 'Want me to keep going?';
/** Told to the voice (not said) before an answer is read back, so it reads it as written (checked live 2026-12-06). */
export const READ_IN_FULL_NOTE =
  'The person asked to hear the answer in full. Say the text you are given next exactly as it is written, every sentence, without shortening or summarizing it.';
/** At most this much is given to the voice at a time when an answer is read back. */
export const READ_CHUNK = 1_300;
/** At most this many pieces are read for one request (about eight minutes of speech); then the voice asks. */
export const MAX_READ_CHUNKS = 6;
/** The opening said while the answer is still being written: its first paragraph, up to this long. */
export const OPENING_LIMIT = 600;

function words(text: string): string[] {
  return (
    text
      .toLowerCase()
      .replace(/[’‘]/g, "'")
      .match(/[a-z0-9']+/g) ?? []
  );
}

function said(text: string): string {
  return words(text).join(' ');
}

/** Words that carry no subject of their own in a status question or a read-back ("what's the update on it?"). */
const EMPTY_WORDS = new Set(
  `um uh uhm erm hmm mm oh so okay ok hey well yeah yes yep alright all right sorry bash ai please kindly just can could
  would will you tell me give let know what whats what's is isn't the a an on of with about for it its it's that thats
  that's this those them these there there's first second third last one ones task tasks job jobs work request requests
  thing things still now yet any far how hows how's going doing are we at where done finished ready status update updates
  progress be been again to and or i my your you're youre in up come coming along long take taking will gonna much more
  time left new news luck happening happened hello almost nearly close working already have has got get see check
  checking quick quickly real been looking look whole everything all back out aloud loud read reading say said repeat
  catch hear heard get got didn't didnt did not couldn't couldnt rest keep go carry continue once side panel answer
  wrote write put mentioned found want wanna don't dont me again pardon details detail sure`.split(/\s+/),
);

function onlyEmpty(text: string, related: string): boolean {
  const ok = new Set(words(related).filter(w => w.length >= 3));
  return words(text).every(w => EMPTY_WORDS.has(w) || ok.has(w));
}

const STATUS_CUE =
  /\b(status|progress|updates?|how('s| is| are)? (it|that|this|things|everything|we)( (going|coming( along)?|doing|looking))?|how('s| is| are) ([a-z0-9']+ ){1,4}(going|coming along|looking)|how far|how long|are you (done|finished|there|still)|is (it|that|this|everything) (done|finished|ready)|(done|finished|ready) yet|still (working|on it)|what('s| is) (happening|going on|taking)|where are (we|you)|any (news|luck|updates?)|hello)\b/;

/**
 * Whether the person is asking how the work going on is doing ("what's the update on the first one", "are you done?",
 * "how's the dialer going?"), and nothing else: a sentence with a subject of its own ("give me an update on Northgate")
 * is a request for the main agent. `related` is what the person asked for in the work going on: its words may appear.
 */
export function isStatusRequest(text: string, related = ''): boolean {
  const all = words(text);
  if (!all.length || all.length > 16) return false;
  if (!STATUS_CUE.test(all.join(' '))) return false;
  return onlyEmpty(text, related);
}

/** A request to do something else, which makes "read it out" about a page or a document, not the last answer. */
const OTHER_JOB = /\b(open|go to|navigate|pull up|find|look up|search|create|make|send|post|write|draft|email|text)\b/;

const READ_ALL = [
  /\bread (it|that|this|them|everything)( all)? (back|out|aloud|out loud|again)\b/,
  /\bread (me )?(back |out )?(what you (wrote|said|put|mentioned|found)|the (whole )?answer)\b/,
  /\bread (me )?(out |back )?(the |what'?s (in|on) the )?side ?panel\b/,
  /\b(say|tell me) (that|it|this) (again|one more time)\b/,
  /\brepeat (that|it|this|the answer|what you said)\b/,
  /\bwhat did you (just )?say\b/,
  /\bi (didn'?t|did not|couldn'?t|could not) (catch|hear|get) (that|it|this|what you said)\b/,
  /\bcome again\b/,
];
const READ_REST = /\b(the rest|keep (going|reading)|read on|go on|carry on|continue|details?)\b/;
/** Asks for what was not said: the part left in the side panel ("tell me more … what you mentioned in the side panel"). */
const MORE_CUE = /\b(the rest|tell me more|more about|side ?panel|what you mentioned)\b/;
/** Asks the reading to go on, with nothing that says what: "keep going", "continue". */
const GO_ON = /^(?:(?:um|uh|okay|ok|yes|yeah|yep|sure|please|and|so|then)\s)*(keep going|go on|carry on|continue)\b/;
const READ_SHORT = /\b(repeat|again|pardon)\b/;

/**
 * Whether the person asks to hear the last answer again ("read it out", "say that again": 'all'), the part of it not
 * read yet ("read me the rest", "what you mentioned in the side panel, read it out": 'rest'), or for the reading to go
 * on ("keep going": 'more', which means something only when part of an answer is left). Null for anything else, and for
 * a sentence that also asks for another job ("open the SOP and read it out"): that is the main agent's.
 */
export function readBackRequest(text: string): 'all' | 'rest' | 'more' | null {
  const s = said(text);
  if (!s || words(text).length > 40 || OTHER_JOB.test(s)) return null;
  if (READ_ALL.some(re => re.test(s))) return MORE_CUE.test(s) || READ_REST.test(s) ? 'rest' : 'all';
  if (words(text).length > 10 || !onlyEmpty(text, '')) return null;
  // "The details", "tell me more": the answer to "Want the details?".
  if (/\b(the rest|keep reading|read on|details?|tell me more)\b/.test(s)) return 'rest';
  if (GO_ON.test(s)) return 'more';
  return READ_SHORT.test(s) ? 'all' : null;
}

/** A short yes: the answer to "Want me to read the rest?". */
export function isYes(text: string): boolean {
  const all = words(text).filter(w => !['um', 'uh', 'oh', 'well', 'so', 'hmm'].includes(w));
  if (!all.length || all.length > 8) return false;
  const s = all.join(' ');
  // "All right, stop" and "okay, wait" start like a yes but ask the opposite (Dec 10: "All right, stop" was taken for a
  // yes, and so for "uh huh", and the voice read on).
  if (/\b(no|not|don't|dont|nope|nah|stop|cancel|wait|hold|enough|abort|halt|never|forget|pause|quiet)\b/.test(s))
    return false;
  return /^(yes|yeah|yep|yup|sure|ok|okay|please|go ahead|go for it|do it|read it|go on|of course|absolutely|definitely|sounds good|why not|alright|all right|that'll help|that would help)\b/.test(
    s,
  );
}

const YES_WORDS = new Set("ahead absolutely definitely course sounds good help that'll yup".split(' '));

/**
 * A yes and nothing more ("yes please", "sure, go ahead", "okay, read it"): the answer to the offer at the end of what
 * the voice says. "Okay so who joined?" starts like a yes but asks something: that goes to the main agent.
 */
export function isPlainYes(text: string): boolean {
  return isYes(text) && words(text).every(w => EMPTY_WORDS.has(w) || YES_WORDS.has(w));
}

/**
 * "Continue", "okay, go ahead", "I'm done, you can go on": a run that paused because the person used the page goes on.
 * With anything more in it ("continue with Northgate") it is a message for the main agent, which goes on with that.
 */
export function isGoOn(text: string): boolean {
  const s = words(text).join(' ');
  if (isStopRequest(text) || /\b(no|not|don't|dont|wait|yet)\b/.test(s)) return false;
  return (
    /\b(continue|resume|go on|go ahead|carry on|keep going|proceed|(i'm|im|i am|all) done)\b/.test(s) &&
    onlyEmpty(
      text,
      "continue resume go on ahead carry keep going proceed i'm im i am all done you can now yes yeah okay",
    )
  );
}

/** A short no to the same question. */
export function isNo(text: string): boolean {
  const all = words(text);
  if (!all.length || all.length > 6) return false;
  return /^(no|nope|nah|not now|no thanks|that's (fine|ok|okay|enough|all)|i'm good|all good)\b/.test(all.join(' '));
}

/** What Command Center lookups are doing, in words to say ("I'm … now."). */
const LOOKUPS: Record<string, string> = {
  client_briefing: 'reading up on the client',
  get_client: "reading the client's record",
  list_clients: 'looking through the clients',
  get_client_performance: "checking the client's numbers",
  client_performance: "checking the client's numbers",
  get_client_notebook: "reading the client's notebook",
  client_notebook: "reading the client's notebook",
  client_calls: "checking the client's calls",
  client_appointments: "checking the client's appointments",
  get_account: 'checking the ad account',
  get_account_daily: "checking the ad account's days",
  list_accounts: 'looking through the ad accounts',
  ad_account_changes: "checking the ad account's changes",
  get_churn_risk: 'reading the churn check',
  list_churn_risks: 'checking churn risk',
  discord_catch_up: 'reading Discord',
  read_discord: 'reading Discord',
  search_discord: 'searching Discord',
  my_tasks: 'checking your tasks',
  recent_meetings: 'finding the meeting',
  search_meetings: 'searching the meetings',
  read_meeting: 'reading the meeting',
  get_meeting: 'reading the meeting',
  meeting_prep: 'reading the meeting prep',
  list_calendar_meetings: 'checking the calendar',
  dialer_activity: 'checking the dialer',
  dialer_campaigns: "checking the dialer's campaigns",
  why_not_called: 'checking the dialer',
  get_calling_stats: 'checking the calling numbers',
  call_center_audit: 'going through the call center numbers',
  get_speed_to_lead: 'checking speed to lead',
  get_funnel_summary: 'checking the funnel',
  list_appointments: 'checking the appointments',
  lookup_lead: 'looking up the lead',
  find_page: 'finding the page',
  explain_number: 'looking up what that number means',
  search_sops: 'searching the SOPs',
  read_sop: 'reading the SOP',
  list_sop_docs: 'looking through the SOPs',
  search_knowledge: 'searching past notes',
  search_past_chats: 'searching past chats',
  read_past_chat: 'reading a past chat',
  get_recipe: 'reading the steps for this job',
  list_team: 'checking the team',
  get_company_brief: 'reading the company brief',
  list_quality_problems: 'checking the quality checks',
  assign_media_buyer: 'assigning the media buyer',
  offboarding_plan: 'working out the offboarding',
  remember: 'saving that',
};

/** What the agent's own tools are doing. */
const STEPS: Record<string, string> = {
  go_to: 'opening the page',
  navigate: 'opening the page',
  tabs: 'working with the tabs',
  snapshot: 'reading the page',
  read: 'reading the page',
  find: 'looking at the page',
  screenshot: 'looking at the page',
  click: 'clicking on the page',
  set: 'filling in the page',
  type: 'typing on the page',
  fill: 'filling in the page',
  press: 'working on the page',
  hover: 'working on the page',
  scroll: 'scrolling the page',
  wait: 'waiting for the page',
  handle_dialog: 'answering a dialog',
  upload: 'uploading the file',
  save_file: 'saving the file',
  read_attachment: 'reading the attachment',
  generate_image: 'making the image',
  generate_video: 'making the video',
  ad_video_guide: 'reading the ad guide',
  render_ad_video: 'sending the ad video to be made',
  revise_ad_video: 'sending the video revision',
  start_helper: 'handing a job to a helper',
  check_helpers: 'checking on the helpers',
  tell_helper: 'updating a helper',
  stop_helper: 'stopping a helper',
  ask_user: 'waiting for your answer',
  done: 'writing the answer',
};

/** A step of the run in a few spoken words ("checking the dialer"), or '' when there is nothing to say. */
export function spokenStep(row: Pick<ToolRow, 'tool' | 'args'>): string {
  if (row.tool === 'command_center_read' || row.tool === 'command_center_action') {
    const name = (row.args as { tool?: unknown } | undefined)?.tool;
    if (typeof name !== 'string' || !name) return 'looking it up in Command Center';
    return (
      LOOKUPS[name] ??
      `looking up ${name
        .replace(/^(get|list|read|search|find)_/, '')
        .replace(/_/g, ' ')
        .trim()}`
    );
  }
  return STEPS[row.tool] ?? '';
}

/** What the run going on shows now: the step it is on, and its newest note to the person (text it wrote between steps). */
export interface RunProgress {
  step: string;
  note: { id: string; text: string } | null;
}

/** The first sentences of a text, up to `limit` characters, cut at a sentence. */
export function firstSentences(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const head = text.slice(0, limit);
  const end = Math.max(head.lastIndexOf('. '), head.lastIndexOf('? '), head.lastIndexOf('! '));
  return end > 0 ? head.slice(0, end + 1) : `${head.slice(0, head.lastIndexOf(' '))}…`;
}

/** Reads the run going on from the panel's entries: everything after the person's newest message. */
export function runProgress(entries: DisplayEntry[]): RunProgress {
  let start = 0;
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i].kind === 'user') {
      start = i + 1;
      break;
    }
  }
  let step = '';
  let note: RunProgress['note'] = null;
  for (let i = entries.length - 1; i >= start; i--) {
    const e = entries[i];
    if (e.kind !== 'assistant') continue;
    if (!step && e.tools.length) {
      const row = [...e.tools].reverse().find(r => r.status === 'running' || r.status === 'waiting') ?? e.tools.at(-1);
      if (row) step = spokenStep(row);
    }
    if (!note && e.text.trim()) note = { id: e.id, text: firstSentences(plainSpoken(e.text), 300) };
    if (step && note) break;
  }
  return { step, note };
}

function duration(seconds: number): string {
  const minutes = Math.max(1, Math.round(seconds / 60));
  return minutes === 1 ? 'a minute' : `${minutes} minutes`;
}

/**
 * What the voice says about the work going on, made by the panel from what the run shows, with no model: the run's new
 * note when there is one (it says what is done and what comes next), else the step it is on.
 */
export function progressSpeech(p: {
  /** Said without being asked, after a silence. */
  proactive: boolean;
  /** The run's newest note, when it was not said before. */
  note: string | null;
  step: string;
  /** How long the work has gone on. */
  seconds: number;
  /** The main agent's open question, which waits on the person. */
  question: string | null;
  /** The work waits for the person's OK in the side panel. */
  waiting: boolean;
  waitingText: string;
  helpers: number;
}): string {
  if (p.question) return `I'm waiting for your answer: ${p.question}`;
  if (p.waiting) return p.waitingText;
  const parts: string[] = [];
  if (p.proactive) parts.push('Still on it.');
  if (p.note) parts.push(p.note);
  else if (p.step) parts.push(`I'm ${p.step} now.`);
  else if (!p.proactive) parts.push('Still working on it.');
  if (p.seconds >= 60) parts.push(`It's been about ${duration(p.seconds)}.`);
  if (p.helpers === 1) parts.push('A helper is working on another job too.');
  else if (p.helpers > 1) parts.push(`${p.helpers} helpers are working on other jobs too.`);
  return parts.join(' ');
}

/** Where each sentence of a plain text ends (after its mark), in order. */
function sentenceEnds(text: string): number[] {
  const ends: number[] = [];
  const re = /[.!?…]["')\]]?(?=\s|$)/g;
  for (let m = re.exec(text); m; m = re.exec(text)) ends.push(m.index + m[0].length);
  return ends;
}

/** The longest start of `text` that ends at a sentence and is at most `limit` long ('' when the first is longer). */
export function sentencesUpTo(text: string, limit: number): string {
  if (limit <= 0) return '';
  if (text.length <= limit) return text;
  const end = sentenceEnds(text)
    .filter(e => e <= limit)
    .at(-1);
  return end ? text.slice(0, end) : '';
}

/** A plain text in pieces of at most `limit`, each ending at a sentence (a sentence longer than that at a word). */
export function splitSpoken(text: string, limit = READ_CHUNK): Array<{ text: string; end: number }> {
  const pieces: Array<{ text: string; end: number }> = [];
  let at = 0;
  while (at < text.length) {
    const rest = text.slice(at);
    let take = sentencesUpTo(rest, limit);
    if (!take) {
      const head = rest.slice(0, limit);
      const space = head.lastIndexOf(' ');
      take = rest.length <= limit ? rest : space > 0 ? head.slice(0, space) : head;
    }
    const piece = take.trim();
    at += take.length;
    while (at < text.length && /\s/.test(text[at])) at++;
    if (piece) pieces.push({ text: piece, end: at });
  }
  return pieces;
}

/** The answer's first paragraph, raw: up to a blank line or the first list, table or heading line. */
function firstParagraph(markdown: string): { text: string; complete: boolean } {
  const lines = markdown.split('\n');
  const kept: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const last = i === lines.length - 1;
    if (!line.trim() || /^\s*([-*+]\s|\d+[.)]\s|\||#)/.test(line)) {
      if (kept.length) return { text: kept.join(' '), complete: true };
      if (!last) continue;
      return { text: '', complete: false };
    }
    if (last) return { text: [...kept, line].join(' '), complete: false };
    kept.push(line);
  }
  return { text: kept.join(' '), complete: false };
}

/**
 * What the voice can say of an answer that is still being written: its first paragraph (where the main agent puts the
 * outcome on a call, prompt.ts VOICE) once that paragraph is finished, or its first sentences once there are two of
 * them; '' until then. At most OPENING_LIMIT long, ending at a sentence.
 */
export function spokenOpening(partial: string): string {
  const { text, complete } = firstParagraph(partial);
  const plain = plainSpoken(text);
  if (!plain) return '';
  if (complete) return sentencesUpTo(plain, OPENING_LIMIT) || firstSentences(plain, OPENING_LIMIT);
  // Not finished: only sentences the model has moved past (a space after the mark) count.
  const ends = sentenceEnds(plain).filter(e => e < plain.length);
  if (ends.length < 2 && (ends.at(-1) ?? 0) < 280) return '';
  return sentencesUpTo(plain.slice(0, ends.at(-1)), OPENING_LIMIT);
}

function loose(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** Where `said` ends in `full`, matching letters and digits only; -1 when `full` does not start with it. */
export function prefixEnd(full: string, said: string): number {
  const want = loose(said);
  if (!want) return 0;
  let seen = 0;
  for (let i = 0; i < full.length; i++) {
    if (!/[a-z0-9]/i.test(full[i])) continue;
    if (full[i].toLowerCase() !== want[seen]) return -1;
    seen += 1;
    if (seen === want.length) return i + 1;
  }
  return -1;
}

/** The start of `text` up to `limit`, ending at a sentence, else at a word. */
function headUpTo(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const sentences = sentencesUpTo(text, limit);
  if (sentences) return sentences;
  const space = text.lastIndexOf(' ', limit);
  return space > 0 ? text.slice(0, space) : text.slice(0, limit);
}

/**
 * Where the outcome of an answer ends in `full` (the answer plain, `plainSpoken`): at the end of the answer's first
 * paragraph, where the main agent puts the outcome on a call (prompt.ts VOICE; Aaron's answers of Dec 10 each opened
 * with one of about 200 characters). When there is no such paragraph, or it only leads into a list ("Here's what I
 * found:"), the first sentences up to OPENING_LIMIT. A short answer is all outcome.
 */
export function outcomeEnd(markdown: string, full: string): number {
  if (full.length <= WHOLE_ANSWER_LIMIT) return full.length;
  const lead = plainSpoken(firstParagraph(markdown).text);
  const at = lead && !/:$/.test(lead) ? full.indexOf(lead) : -1;
  return at >= 0 ? at + lead.length : headUpTo(full, OPENING_LIMIT).length;
}

/**
 * What the voice says when the work ends, given the whole answer (plain), what it already said of it while it was
 * written, and where its outcome ends (`outcomeEnd`): the rest of the outcome, at most SPOKEN_LIMIT in all, then
 * OFFER_REST when there is more. `saidUpTo` is where it stopped, for "read me the rest". An answer that does not start
 * with what was said (the agent wrote it again) is said from its start.
 */
export function answerEnd(
  full: string,
  saidEarly: string,
  outcome = full.length,
  limit = SPOKEN_LIMIT,
): { speech: string; saidUpTo: number; more: boolean; from: number } {
  let from = saidEarly ? prefixEnd(full, saidEarly) : 0;
  let spoken = from > 0 ? saidEarly.length : 0;
  if (from < 0) {
    from = 0;
    spoken = 0;
  }
  // The match ends at the last letter or digit said: the mark after it was said too.
  while (from < full.length && /[\s.,;:!?…)"'\]]/.test(full[from])) from++;
  const rest = full.slice(from);
  if (!rest) return { speech: '', saidUpTo: full.length, more: false, from };
  const wanted = Math.max(0, outcome - from);
  if (wanted >= rest.length && spoken + rest.length <= limit)
    return { speech: rest, saidUpTo: full.length, more: false, from };
  const next = headUpTo(rest.slice(0, wanted), Math.max(0, limit - spoken - OFFER_REST.length - 1)).trim();
  const end = from + next.length;
  if (!full.slice(end).trim()) return { speech: next, saidUpTo: full.length, more: false, from };
  return { speech: [next, OFFER_REST].filter(Boolean).join(' '), saidUpTo: end, more: true, from };
}

/** A progress line comes by itself after this long with nothing said by anyone, then after NEXT_PROGRESS_MS. */
export const FIRST_PROGRESS_MS = 20_000;
export const NEXT_PROGRESS_MS = 40_000;
/** At most this many progress lines the person did not ask for, per request. */
export const MAX_PROGRESS_LINES = 4;

/** Whether the voice should say, unasked, how the work is going: the call has been quiet long enough. */
export function progressDue(p: {
  now: number;
  /** When the work started. */
  since: number;
  /** When the last progress line was said (asked for or not). */
  toldAt: number;
  /** How many unasked lines were said. */
  told: number;
  spokeAt: number;
  heardAt: number;
}): boolean {
  if (p.told >= MAX_PROGRESS_LINES) return false;
  const quiet = p.now - Math.max(p.since, p.toldAt, p.spokeAt, p.heardAt);
  return quiet >= (p.told ? NEXT_PROGRESS_MS : FIRST_PROGRESS_MS);
}

/** The voice has finished a piece of a read-back once it spoke after the piece was given and then went quiet this long. */
export const READ_QUIET_MS = 900;
/** A piece the voice has not started on after this long is given up on. */
export const READ_GIVE_UP_MS = 15_000;

/** What to do with a read-back going on: give the next piece, wait, or give up. */
export function readStep(p: { now: number; sentAt: number; spokeAt: number }): 'next' | 'wait' | 'give-up' {
  if (p.spokeAt > p.sentAt) return p.now - p.spokeAt >= READ_QUIET_MS ? 'next' : 'wait';
  return p.now - p.sentAt > READ_GIVE_UP_MS ? 'give-up' : 'wait';
}

/** A word or two that keeps the speaker going ("uh huh", "right"): not talking over what the voice says. */
export function isBackchannel(text: string): boolean {
  if (isStopRequest(text)) return false;
  if (isYes(text)) return true;
  const s = words(text).join(' ');
  return /^(uh huh|uh-huh|mhm|mm|mm hmm|hmm|right|i see|got it|cool|nice|great|wow|oh|ah|ok|okay|yeah)$/.test(s);
}

/** Words that only keep the speaker going, or fill a pause: what the person says while listening. */
const LISTENING_WORDS = new Set(
  `uh huh uh-huh um uhm mhm mm hmm hm right yes yeah yep yup ok okay sure alright all i see got it cool nice great wow oh
  ah gotcha interesting true exactly that that's makes sense so and go on please thanks thank you good perfect`.split(
    /\s+/,
  ),
);

const STOP_CUE = /\b(stop|cancel|abort|halt|never ?mind|forget (it|that)|enough)\b/;
/** Words that can come with "stop" in a stop and nothing more ("okay, stop talking please"). */
const STOP_ONLY_WORDS = new Set(
  `stop stopping cancel abort halt never mind nevermind forget enough please okay ok all right alright just now it that
  that's thats thanks thank you bash ai reading talking yeah yes no uh um so hey can could would will there the
  voice`.split(/\s+/),
);

/**
 * A stop and nothing else ("Stop.", "All right, stop.", "Okay, stop talking"): the voice stops and says "Okay.". "Hold
 * on, what about Harbor Tile?" is a stop request for the work (`isStopRequest`), but over the voice it is the person
 * talking: no "Okay.", and the question is heard.
 */
export function isPlainStop(text: string): boolean {
  if (!isStopRequest(text)) return false;
  const all = words(text);
  return STOP_CUE.test(all.join(' ')) && all.every(w => STOP_ONLY_WORDS.has(w));
}

/**
 * Whether what the person says over the voice asks it to give way: "stop", or more than "uh huh", "okay" or "yes,
 * makes sense" (a question, "wait", "no"). The words of the sentence so far are enough to tell.
 */
export function isTalkOver(text: string): boolean {
  if (isStopRequest(text)) return true;
  const all = words(text);
  if (!all.length || all.every(w => LISTENING_WORDS.has(w))) return false;
  return all.length >= 3 || !isBackchannel(text);
}

/** Whether two transcripts are the same words (one may hold a little more of them): a hand-over of what was heard. */
export function sameWords(a: string, b: string): boolean {
  const x = loose(a);
  const y = loose(b);
  return Boolean(x && y) && (x.includes(y) || y.includes(x));
}

/** How loud the microphone has to be (`loudness`, 0 to 1) to be someone talking, and well above the room's noise. */
export const TALK_LEVEL = 0.1;
/** Sound with gaps shorter than this is one stretch of talking. */
const TALK_GAP_MS = 500;

/**
 * Stretches of talking the microphone picked up, from its level sampled about every 100 ms. Knows nothing of words:
 * it is how the panel can tell the person said something that GPT-Live did not hear.
 */
export class TalkMeter {
  #floor = -1;
  #from = 0;
  #to = 0;
  #voiced = 0;

  /** One reading of the microphone's level; true when it is talking. */
  sample(level: number, now: number, stepMs = 100): boolean {
    // The room's own noise: follows the level down quickly and up slowly, so talking does not raise it much.
    this.#floor = this.#floor < 0 ? level : this.#floor + (level - this.#floor) * (level < this.#floor ? 0.3 : 0.005);
    if (level < Math.max(TALK_LEVEL, this.#floor * 3)) return false;
    if (!this.#to || now - this.#to > TALK_GAP_MS) {
      this.#from = now;
      this.#voiced = 0;
    }
    this.#to = now;
    this.#voiced += stepMs;
    return true;
  }

  /** The last stretch of talking: when it started and stopped, and how much of it was sound. Null before any. */
  last(): { from: number; to: number; voiced: number } | null {
    return this.#to ? { from: this.#from, to: this.#to, voiced: this.#voiced } : null;
  }
}

/** The panel says it did not catch what was said this long after the person stopped with no words heard. */
export const NOT_HEARD_MS = 4_000;
/** Less talking than this (a cough, a word to someone else) is not asked about. */
export const MIN_TALK_MS = 800;
/** At most once in this long. */
export const NOT_HEARD_EVERY_MS = 20_000;
/** What the panel says then. */
export const NOT_HEARD_SPEECH = "Sorry, I didn't catch that. Could you say it again?";
/**
 * The voice's own sound coming back through the microphone ends about when the voice does: talking that goes on longer
 * than this after the voice went quiet is the person's.
 */
export const ECHO_TAIL_MS = 1_000;

/**
 * Whether the person talked and GPT-Live heard none of it. Dec 6 live tests: "Yes please, read the rest." came back as
 * nothing at all; and a question asked over a long answer stopped the voice and was then lost (no words, no hand-over),
 * and the call went quiet. Not when any word came in for it, when the voice spoke after it (GPT-Live answered) or until
 * about its end (it was the voice coming back through the microphone), or when it was already asked about.
 */
export function notHeard(p: {
  now: number;
  talk: { from: number; to: number; voiced: number } | null;
  heardAt: number;
  spokeAt: number;
  /** When the panel last said it did not catch something (0: never). */
  sorryAt: number;
}): boolean {
  const talk = p.talk;
  if (!talk || talk.voiced < MIN_TALK_MS || p.now - talk.to < NOT_HEARD_MS) return false;
  if (p.heardAt >= talk.from || p.spokeAt >= talk.to - ECHO_TAIL_MS) return false;
  return p.sorryAt < talk.from && p.now - p.sorryAt >= NOT_HEARD_EVERY_MS;
}
