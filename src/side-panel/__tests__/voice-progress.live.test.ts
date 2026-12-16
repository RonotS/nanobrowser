// @vitest-environment node
// The panel's own answers on a live GPT-Live call (2026-12-06), from Aaron's calls of Dec 3 and 4: the panel's CallFlow
// and LiveEvents, the real voice instructions, GPT-Live over its server WebSocket, the person spoken with OpenAI's
// text-to-speech in real time, and a scripted main agent. Client and people names are made up: this repository is
// public.
//
// GPT-Live is the only voice, and what it is given to say goes as the panel sends it (`sayEvent`: OpenAI's request for
// exact wording). The call's sound goes on every 110 ms: the person's words or silence, with a TalkMeter on what the
// microphone picks up, as LiveCall has.
//
//   NB_LIVE=1 OPENAI_API_KEY=… pnpm vitest run src/side-panel/__tests__/voice-progress.live.test.ts
//
// NB_VOICE_LOG=<file> appends each call's log to that file (Vitest can drop the console output of tests run at once).
import { appendFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { instantCommand } from '../../store/instant-command';
import type { InstantCommand, LastInstant } from '../../store/instant-command';
import { loudness } from '../../ui/realtime-audio';
import { plainSpoken, spokenAnswer } from '../live-transcript';
import { LiveEvents, sayEvent } from '../voice-agent';
import type { LiveServerEvent } from '../voice-agent';
import { CallFlow } from '../voice-call-flow';
import type { FlowView } from '../voice-call-flow';
import { answerEnd, NOT_HEARD_SPEECH, outcomeEnd, TalkMeter } from '../voice-progress';
import { voiceInstructions } from '../VoiceBar';

const live = process.env.NB_LIVE === '1';
const KEY = process.env.OPENAI_API_KEY;
const MODEL = process.env.NB_VOICE_MODEL ?? 'gpt-live-1.1';
const PERSON = { user: { id: 'm1', name: 'Alex Rivera', email: 'alex@example.com', role: 'manager' } };
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
/** 100 ms of 24 kHz 16-bit mono sound, sent every 110 ms: GPT-Live refuses sound that comes too fast. */
const SAMPLES = 2_400;
const STEP_MS = 110;

async function speech(text: string): Promise<Buffer> {
  const response = await fetch('https://api.openai.com/v1/audio/speech', {
    method: 'POST',
    headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'gpt-4o-mini-tts', voice: 'alloy', input: text, response_format: 'pcm' }),
  });
  if (!response.ok) throw new Error(`text-to-speech refused (${response.status})`);
  return Buffer.from(await response.arrayBuffer());
}

/** What the person heard GPT-Live say, a line at a time. */
interface Heard {
  at: number;
  text: string;
}

/** A call: the panel's flow on a GPT-Live session, with a main agent that does what the test says. */
interface Call {
  view: FlowView;
  flow: CallFlow;
  /** What reached the main agent. */
  sent: string[];
  /** The instant commands done (src/store/instant-command.ts), and when. */
  instants: Array<{ command: InstantCommand; at: number }>;
  /** Sets the run's status and tells the flow, as the panel's status effect does. */
  status(next: FlowView['status'], patch?: Partial<FlowView>): void;
  /**
   * Says a sentence into the call in real time and answers when it started. `unheard`: the microphone picks it up but
   * GPT-Live gets silence, as when its hearing drops out.
   */
  say(text: string, unheard?: boolean): Promise<number>;
  /** Until the voice said something after `from` and has been quiet for `quietMs` (with `idle`, no work going on). */
  waitQuiet(from: number, max: number, quietMs?: number, idle?: boolean): Promise<void>;
  silence(ms: number): Promise<void>;
  /** What the person heard after `from` (a time). */
  heardSince(from: number): string;
  /** When the person first heard words matching `re` (the start of the line they are in), or 0. */
  saidAt(re: RegExp): number;
  /** When the panel had the voice say it did not catch something, and whether GPT-Live had heard words of it. */
  sorry: Array<{ at: number; heard: boolean }>;
  log: string[];
  t(): string;
  close(): Promise<void>;
}

async function call(main: (text: string, c: Call) => void): Promise<Call> {
  const socket = new WebSocket('wss://api.openai.com/v1/live/sessions', {
    headers: { Authorization: `Bearer ${KEY}` },
  } as never);
  let lastOut = 0;
  const heard: Heard[] = [];
  // Every piece of the voice's own transcript with the time it came, as LiveCall keeps it for spokenSince.
  const spoken: Heard[] = [];
  const t0 = Date.now();
  let failure: Error | null = null;
  let started: () => void = () => undefined;
  const ready = new Promise<void>(resolve => (started = resolve));
  const send = (event: object) => {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(event));
  };
  const view: FlowView = {
    status: 'idle',
    question: null,
    lastReply: null,
    helpersWorking: 0,
    progress: null,
    answerStream: null,
  };
  const log: string[] = [];
  const t = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;
  const talk = new TalkMeter();
  /** The person's sentences waiting to be spoken, the first one going on. */
  const queue: Array<{ audio: Buffer; unheard: boolean; done: () => void }> = [];
  let lastPersonAt = 0;

  // The call's clock: each step the microphone picks up the person, or silence.
  const pump = setInterval(() => {
    const person = queue[0];
    let words: Buffer | null = null;
    if (person) {
      words = person.audio.subarray(0, SAMPLES * 2);
      person.audio = person.audio.subarray(SAMPLES * 2);
      if (!person.audio.length) {
        queue.shift();
        person.done();
      }
    }
    const mic = new Float32Array(SAMPLES);
    const toLive = Buffer.alloc(SAMPLES * 2);
    for (let i = 0; i < SAMPLES; i++) {
      const p = words && i * 2 + 1 < words.length ? words.readInt16LE(i * 2) / 32_768 : 0;
      mic[i] = p;
      if (!person?.unheard) toLive.writeInt16LE(Math.round(Math.max(-1, Math.min(1, p)) * 32_767), i * 2);
    }
    talk.sample(loudness(mic), Date.now());
    send({ type: 'session.input_audio.append', audio: toLive.toString('base64') });
  }, STEP_MS);

  // The panel's LiveCall.say and .note, over the server WebSocket instead of WebRTC's data channel.
  const voice = {
    say: (d: string | null, text: string) => {
      log.push(`${t()} SAY on ${d?.slice(-6) ?? 'the call'}: ${text.slice(0, 90)}…`);
      if (text === NOT_HEARD_SPEECH)
        c.sorry.push({ at: Date.now(), heard: lastPersonAt > 0 && liveEvents.lastHeardAt >= lastPersonAt });
      const event = sayEvent(d, text);
      if (event) send(event);
    },
    note: (d: string | null, text: string) =>
      send({ type: 'session.thinking.append', delegation_id: d, content: spokenAnswer(text, 1_000) }),
    setBusy: () => undefined,
    activity: () => ({ spokeAt: liveEvents.lastSpokeAt, heardAt: liveEvents.lastHeardAt, talk: talk.last() }),
    dropHeard: (endMs: number) => liveEvents.heard.dropUntil(endMs),
    spokenSince: (at: number) =>
      spoken
        .filter(s => s.at >= at)
        .map(s => s.text)
        .join(''),
  };
  const c: Call = {
    view,
    flow: null as unknown as CallFlow,
    sent: [],
    instants: [],
    status: (next, patch = {}) => {
      Object.assign(view, { status: next, ...patch });
      c.flow.onStatus();
    },
    say: async (text, unheard = false) => {
      const audio = await speech(text);
      if (failure) throw failure;
      const at = Date.now();
      await new Promise<void>(resolve => {
        log.push(`${t()} PERSON${unheard ? ' (GPT-Live gets silence)' : ''}: ${text}`);
        lastPersonAt = at;
        queue.push({ audio, unheard, done: resolve });
      });
      return at;
    },
    waitQuiet: async (from, max, quietMs = 3_000, idle = true) => {
      for (let waited = 0; waited < max; waited += 100) {
        if (failure) throw failure;
        await sleep(100);
        if (lastOut > 0 && lastOut >= from && Date.now() - lastOut > quietMs && (!idle || !c.flow.working)) return;
      }
    },
    silence: ms => sleep(ms),
    heardSince: from =>
      heard
        .filter(h => h.at >= from)
        .map(h => h.text.trim())
        .join(' '),
    saidAt: re => heard.find(h => re.test(h.text))?.at ?? 0,
    sorry: [],
    log,
    t,
    close: async () => {
      clearInterval(ticker);
      clearInterval(pump);
      c.flow.reset();
      send({ type: 'session.close' });
      liveEvents.close();
      await sleep(300);
      socket.close();
    },
  };
  c.flow = new CallFlow(
    () => voice,
    () => view,
    {
      send: text => {
        c.sent.push(text);
        log.push(`${t()} MAIN AGENT GOT: ${text}`);
        main(text, c);
      },
      // The panel's matcher, and a page that does what it is asked.
      instant: text => {
        const last = c.instants.at(-1) ?? null;
        const command = instantCommand(text, last satisfies LastInstant | null);
        if (!command) return null;
        if (view.status === 'running') return Promise.resolve({ handled: false });
        c.instants.push({ command, at: Date.now() });
        log.push(`${t()} DONE AT ONCE: ${text} ${JSON.stringify(command)}`);
        return Promise.resolve({ handled: true });
      },
      stopTask: () => log.push(`${t()} STOP`),
      answerQuestion: () => false,
      remember: text => log.push(`${t()} note: ${text.slice(0, 120)}`),
    },
  );
  const liveEvents = new LiveEvents({
    onStarted: () => started(),
    // As VoiceBar does: the person's words as they come, so a stop or a question over the voice is acted on at once.
    onLine: line => {
      if (line.who === 'you') c.flow.hearing(line.text, line.id);
    },
    onUtterance: (text, endMs) => {
      log.push(`${t()} heard: ${text}`);
      c.flow.heard(text, endMs);
    },
    onDelegation: d => {
      log.push(`${t()} HANDED OVER: ${d.text}`);
      c.flow.passOn(d);
    },
    onError: message => (failure = new Error(message)),
    onClosed: () => undefined,
  });
  const ticker = setInterval(() => c.flow.tick(), 500);
  socket.onmessage = message => {
    const event = JSON.parse(String(message.data)) as LiveServerEvent;
    if (event.type === 'session.output_transcript.delta') {
      const now = Date.now();
      const last = heard.at(-1);
      if (last && now - lastOut < 1_500) last.text += event.delta ?? '';
      else heard.push({ at: now, text: event.delta ?? '' });
      spoken.push({ at: now, text: event.delta ?? '' });
      lastOut = now;
    }
    if (event.type === 'error') log.push(`${t()} ERROR ${JSON.stringify(event).slice(0, 300)}`);
    liveEvents.handle(event);
  };
  socket.onerror = () => (failure = new Error('connection failed'));
  await new Promise<void>((resolve, reject) => {
    socket.onopen = () => resolve();
    setTimeout(() => reject(new Error('no connection in 15 s')), 15_000);
  });
  send({
    type: 'session.start',
    session: {
      model: MODEL,
      instructions: voiceInstructions(PERSON),
      audio: { format: { type: 'audio/pcm', rate: 24_000 }, output: { voice: 'marin' } },
      delegation: { type: 'client' },
    },
  });
  await Promise.race([ready, sleep(15_000).then(() => Promise.reject(new Error('the session did not start')))]);
  await sleep(500);
  return c;
}

/** Number words: GPT-Live says "two hundred" as "200" as often as not. */
const NUMBER_WORDS = new Set(
  'one two three four five six seven eight nine ten eleven twelve twenty thirty forty fifty hundred thousand'.split(
    ' ',
  ),
);

/** How much of `given` was said: the share of its words (3 letters or more) heard. */
function overlap(given: string, said: string): number {
  const words = (x: string) => (x.toLowerCase().match(/[a-z]{3,}/g) ?? []).filter(w => !NUMBER_WORDS.has(w));
  const heard = new Set(words(said));
  const g = words(given);
  return g.length ? g.filter(w => heard.has(w)).length / g.length : 1;
}

/** Words that may be said with any answer. */
const FILLER = new Set(
  'check sure okay alright right here that thats there want more detail details gist about also just then this with'.split(
    ' ',
  ),
);

/** Words of four letters or more the voice said that are in none of the texts it was given: what it made up. */
function added(given: string[], said: string): string[] {
  const stem = (w: string) => w.replace(/'s$/, '').replace(/s$/, '');
  const words = (x: string) => x.toLowerCase().match(/[a-z']{4,}/g) ?? [];
  const known = new Set(given.flatMap(words).map(stem));
  return [...new Set(words(said).map(stem))].filter(w => !known.has(w) && !FILLER.has(w));
}

/** Capitalized words that are not names: GPT-Live sometimes starts over in the middle of a sentence ("… and It made"). */
const COMMON = new Set(
  'I It The That This They There Then And But So Yes Sure Okay Want Let Here We You He She On One Still Step Just Also Now Over In At For Sorry Could'.split(
    ' ',
  ),
);

/**
 * Names the voice said that are in none of the texts it was given: the clearest sign it made something up (Dec 6: "Mia
 * said they cleared yesterday's backlog", in an answer with no Mia). A word with a capital after a sentence's end is
 * not counted, as it is only the start of a sentence.
 */
function newNames(given: string[], said: string): string[] {
  const known = new Set(given.flatMap(g => g.toLowerCase().match(/[a-z]+/g) ?? []).map(w => w.replace(/s$/, '')));
  const names = [...said.matchAll(/(?<![.!?:;—-]\s|^\s*)\b[A-Z][a-z]+/g)].map(m => m[0]);
  return [...new Set(names)].filter(n => !known.has(n.toLowerCase().replace(/s$/, '')) && !COMMON.has(n));
}

function report(name: string, c: Call, extra: string[] = []) {
  const text = [`── ${name}`, ...c.log, ...extra, `HEARD: ${c.heardSince(0).replace(/\s+/g, ' ')}`].join('\n');
  console.log(text);
  if (process.env.NB_VOICE_LOG) appendFileSync(process.env.NB_VOICE_LOG, `${text}\n\n`);
}

/** Times the voice asked the person to say it again although GPT-Live had heard their words: it should not. */
function falseSorries(c: Call): number {
  return c.sorry.filter(s => s.heard).length;
}

const TEAM_OPENING =
  'The team had a busy morning on Discord: the media buyers moved two clients to new ad sets, and the setters asked for a fresh lead list.';
const TEAM = [
  TEAM_OPENING,
  'Jordan in the media buyers channel said the Harbor Tile ads were tired, so he paused the old carousel and started a video test with a smaller budget. He wants a look at the numbers on Friday before anything else changes.',
  'Priya posted that Northgate Baths asked for a weekend promotion. She drafted the offer and is waiting on the owner to approve the price before the creative team starts on it.',
  'In the setters channel, Devon said the morning list ran dry before lunch and asked for the older leads to be loaded again. Dana replied that the list will be refreshed this afternoon and that nobody should call the leads marked do not contact.',
  'The creative team shared three new video scripts for the bathroom remodel angle. Two of them are approved, and the third needs a shorter opening because the first line runs too long for a mobile screen.',
  'Over in operations, Sam reminded everyone that payroll questions go to the finance thread, not the general channel, and that the new time sheet form opens on Monday morning.',
  'The hiring channel had two new applications for the setter role. Riley wants to schedule both interviews for Thursday and asked who can sit in on the second one.',
  'Casey flagged that the onboarding board still shows the test client on the launch step. She thinks the page builder stalled overnight and plans to check it again after lunch.',
  'Taylor shared a win from a client call: the owner of Summit Showers said the leads this month are the best they have had, and he wants to talk about adding a second location.',
  'Nothing in the support channel needs you today; the two open questions there are already answered by the team.',
].join('\n\n');
/** What the voice says of TEAM before it offers the details (its outcome, the first paragraph), and the rest. */
const TEAM_PLAIN = plainSpoken(TEAM);
const TEAM_SAID = answerEnd(TEAM_PLAIN, '', outcomeEnd(TEAM, TEAM_PLAIN)).saidUpTo;
const TEAM_FIRST = TEAM_PLAIN.slice(0, TEAM_SAID);
const TEAM_REST = TEAM_PLAIN.slice(TEAM_SAID);

const DIALER = 'Yesterday the dialer made a little over two hundred calls and booked two appointments, both by Robin.';

/** Said as written: every word of it heard, but for a word GPT-Live's own transcript of its speech got wrong. */
const AS_WRITTEN = 0.9;

/** Says a sentence; when the voice then asks to hear it again (GPT-Live heard nothing), says it once more. */
async function sayHeard(c: Call, text: string): Promise<number> {
  const sent = c.sent.length;
  const at = await c.say(text);
  const ended = Date.now();
  for (let waited = 0; waited < 7_000; waited += 200) {
    await sleep(200);
    if (c.sent.length > sent || c.sorry.some(s => s.at >= at) || c.heardSince(ended)) break;
  }
  if (!c.sorry.some(s => s.at >= at)) return at;
  c.log.push(`${c.t()} (asked again, so the person says it again)`);
  await c.waitQuiet(at, 10_000, 800, false);
  return c.say(text);
}

describe.skipIf(!live)('the panel answers on a live call', () => {
  // Dec 3: "What's the update on the first one" while the main agent worked got nothing back for a minute.
  it.concurrent(
    'says how the work is going at once, and the question never reaches the main agent',
    async () => {
      const c = await call((_, c2) => c2.status('running', { progress: { step: 'reading Discord', note: null } }));
      try {
        await c.say('Catch me up on Discord from this morning.');
        await c.waitQuiet(0, 10_000, 1_500, false);
        await c.silence(3_000);
        const spokenAt = await sayHeard(c, "What's the status?");
        await c.waitQuiet(spokenAt, 20_000, 4_000, false);
        const after = c.heardSince(spokenAt);
        const progressAt = c.saidAt(/reading discord/i);
        report('status', c, [
          `progress started ${progressAt ? ((progressAt - spokenAt) / 1000).toFixed(1) : '-'}s after the question started`,
          `status heard ${overlap("I'm reading Discord now.", after).toFixed(2)}`,
        ]);
        expect(c.sent).toHaveLength(1);
        expect(overlap("I'm reading Discord now.", after)).toBeGreaterThanOrEqual(AS_WRITTEN);
        expect(falseSorries(c)).toBe(0);
      } finally {
        await c.close();
      }
    },
    120_000,
  );

  // Dec 4 12:34: "The rest is in the side panel", then a request to read it out had the main agent write a new answer.
  it.concurrent(
    'offers the rest of a long answer and reads it as written on a yes',
    async () => {
      const c = await call((_, c2) => {
        c2.status('running');
        void sleep(1_500).then(() => c2.status('done', { lastReply: TEAM }));
      });
      try {
        await c.say("What's going on with the rest of the team on Discord?");
        await c.waitQuiet(0, 120_000, 3_000);
        const first = c.heardSince(0);
        const yesAt = await sayHeard(c, 'Yes please, read the rest.');
        await c.waitQuiet(yesAt, 150_000, 4_000);
        const rest = c.heardSince(yesAt);
        report('offer and read the rest', c, [
          `first part offered the details: ${/the details\b/i.test(first)}`,
          `first part heard ${overlap(TEAM_FIRST, first).toFixed(2)}`,
          `rest heard ${overlap(TEAM_REST, rest).toFixed(2)}`,
          `first part said again after the yes: ${overlap(TEAM_FIRST.slice(0, 300), rest).toFixed(2)}`,
        ]);
        expect(c.sent).toHaveLength(1);
        expect(first).toMatch(/the details\b/i);
        // The outcome only: nothing of the details before the person asked for them.
        expect(first).not.toMatch(/Jordan|Harbor Tile/i);
        expect(overlap(TEAM_FIRST, first)).toBeGreaterThanOrEqual(AS_WRITTEN);
        expect(overlap(TEAM_REST, rest)).toBeGreaterThanOrEqual(AS_WRITTEN);
        // The rest starts after the first part, not over again.
        expect(rest).not.toMatch(/busy morning/i);
        expect(newNames([TEAM], c.heardSince(0))).toEqual([]);
        expect(falseSorries(c)).toBe(0);
      } finally {
        await c.close();
      }
    },
    300_000,
  );

  it.concurrent(
    'reads the last answer back without asking the main agent again',
    async () => {
      const c = await call((_, c2) => {
        c2.status('running');
        void sleep(1_000).then(() => c2.status('done', { lastReply: DIALER }));
      });
      try {
        await c.say('How did the dialer do yesterday?');
        await c.waitQuiet(0, 30_000, 2_500);
        const first = c.heardSince(0);
        const askedAt = await sayHeard(c, 'Sorry, can you read that back to me?');
        // GPT-Live may say "On it." first: listen until it has been quiet a while.
        await c.waitQuiet(askedAt, 30_000, 4_000);
        const back = c.heardSince(askedAt);
        report('read back', c, [
          `first ${overlap(DIALER, first).toFixed(2)}`,
          `read back ${overlap(DIALER, back).toFixed(2)}`,
        ]);
        expect(c.sent).toHaveLength(1);
        expect(overlap(DIALER, first)).toBeGreaterThanOrEqual(AS_WRITTEN);
        expect(overlap(DIALER, back)).toBeGreaterThanOrEqual(AS_WRITTEN);
        expect(newNames([DIALER], back)).toEqual([]);
        expect(falseSorries(c)).toBe(0);
      } finally {
        await c.close();
      }
    },
    120_000,
  );

  it.concurrent(
    'starts on the answer while it is still written, offers the details at the end, and reads them on a yes',
    async () => {
      let doneTime = 0;
      // As long as a real answer: the main agent goes on writing for several seconds after the opening.
      const answer = TEAM.split('\n\n').slice(0, 5).join('\n\n');
      const c = await call((_, c2) => {
        c2.status('running');
        // The main agent writes its answer at about 270 characters a second, as a model does.
        void (async () => {
          await sleep(2_000);
          for (let n = 40; n <= answer.length; n += 40) {
            c2.view.answerStream = { id: 's1', text: answer.slice(0, n) };
            c2.flow.onAnswerStream();
            await sleep(150);
          }
          await sleep(2_000);
          c2.view.answerStream = null;
          doneTime = Date.now();
          c2.status('done', { lastReply: answer });
        })();
      });
      try {
        await c.say("What's going on with the team on Discord?");
        await c.waitQuiet(0, 120_000, 4_000);
        const first = c.heardSince(0);
        const openingAt = c.saidAt(/busy|media buyers moved|new ad sets|fresh lead list/i);
        // The opening is the outcome: once it was said while the answer was written, the end only offers the details.
        const yesAt = await sayHeard(c, 'Yes please.');
        await c.waitQuiet(yesAt, 120_000, 4_000);
        const details = c.heardSince(yesAt);
        const all = c.heardSince(0);
        const answerPlain = plainSpoken(answer);
        const detailsWritten = answerPlain.slice(answerPlain.indexOf(TEAM_OPENING) + TEAM_OPENING.length);
        const invented = newNames([answer], all);
        report('early opening', c, [
          `opening started ${((doneTime - openingAt) / 1000).toFixed(1)}s before the answer was done`,
          `offered the details: ${/the details\b/i.test(first)}`,
          `details heard after the yes ${overlap(detailsWritten, details).toFixed(2)}`,
          `names in no answer: ${invented.join(', ') || '(none)'}`,
          `other words in no answer: ${added([answer], all).join(', ') || '(none)'}`,
        ]);
        expect(c.sent).toHaveLength(1);
        expect(openingAt).toBeGreaterThan(0);
        expect(openingAt).toBeLessThan(doneTime);
        expect(invented).toEqual([]);
        expect(overlap(TEAM_OPENING, first)).toBeGreaterThanOrEqual(AS_WRITTEN);
        expect(first).toMatch(/the details\b/i);
        expect(first).not.toMatch(/Jordan|Harbor Tile/i);
        expect(overlap(detailsWritten, details)).toBeGreaterThanOrEqual(AS_WRITTEN);
        // The opening is said once, not again with the details.
        expect(all.match(/busy morning/gi)?.length ?? 0).toBeLessThanOrEqual(1);
        expect(falseSorries(c)).toBe(0);
      } finally {
        await c.close();
      }
    },
    240_000,
  );

  it.concurrent(
    'takes a new question asked over the details of a long answer, and does not go back to them after it',
    async () => {
      let asked = 0;
      const c = await call((_, c2) => {
        asked += 1;
        const reply = asked === 1 ? TEAM : DIALER;
        c2.status('running');
        void sleep(1_200).then(() => c2.status('done', { lastReply: reply }));
      });
      try {
        await c.say("What's going on with the team on Discord?");
        // The outcome comes first; the person asks for the details, and a few seconds into them cuts in.
        for (let waited = 0; waited < 60_000 && !/the details\b/i.test(c.heardSince(0)); waited += 200)
          await sleep(200);
        await sleep(1_500);
        await sayHeard(c, 'Yes please.');
        for (let waited = 0; waited < 30_000 && !/Jordan/.test(c.heardSince(0)); waited += 200) await sleep(200);
        // GPT-Live can stop for the person and then lose their words (Dec 6): the voice asks, and they say it again.
        const cutStart = Date.now();
        const cutAt = await sayHeard(c, 'Hold on, how many calls did the dialer make yesterday?');
        await c.waitQuiet(cutAt, 40_000, 4_000);
        const after = c.heardSince(cutAt);
        report('talked over', c, [`asked again: ${c.sorry.length}`, `after the cut: ${c.heardSince(cutStart)}`]);
        expect(c.sent).toHaveLength(2);
        expect(overlap(DIALER, after)).toBeGreaterThanOrEqual(AS_WRITTEN);
        // The later paragraphs of the first answer are not said after the person cut in.
        expect(c.heardSince(cutStart)).not.toMatch(/Sam reminded|payroll|Riley/i);
        expect(falseSorries(c)).toBe(0);
      } finally {
        await c.close();
      }
    },
    240_000,
  );

  it.concurrent(
    "says it didn't catch that when GPT-Live heard nothing, and only then",
    async () => {
      const c = await call((_, c2) => {
        c2.status('running');
        void sleep(1_000).then(() => c2.status('done', { lastReply: DIALER }));
      });
      try {
        await c.silence(1_000);
        const lostAt = await c.say('How did the dialer do yesterday?', true);
        const endedAt = Date.now();
        for (let waited = 0; waited < 12_000 && !c.sorry.length; waited += 200) await sleep(200);
        await c.waitQuiet(lostAt, 10_000, 1_500, false);
        const sorryHeard = c.heardSince(lostAt);
        const againAt = await c.say('How did the dialer do yesterday?');
        await c.waitQuiet(againAt, 30_000, 3_000);
        report("didn't catch that", c, [
          `asked again ${c.sorry[0] ? ((c.sorry[0].at - endedAt) / 1000).toFixed(1) : '-'}s after the person stopped`,
          `said: ${sorryHeard}`,
        ]);
        expect(c.sorry).toHaveLength(1);
        expect(overlap(NOT_HEARD_SPEECH, sorryHeard)).toBeGreaterThanOrEqual(AS_WRITTEN);
        expect(c.sent).toHaveLength(1);
        expect(overlap(DIALER, c.heardSince(againAt))).toBeGreaterThanOrEqual(AS_WRITTEN);
      } finally {
        await c.close();
      }
    },
    120_000,
  );

  // Dec 15: "scroll down" went to the main agent like any request, about seven seconds for one scroll.
  it.concurrent(
    'does "scroll down" and the like at once, with no word about it, and still hands a question over',
    async () => {
      const c = await call((_, c2) => {
        c2.status('running');
        void sleep(1_000).then(() => c2.status('done', { lastReply: DIALER }));
      });
      const steps: Array<[string, InstantCommand['kind']]> = [
        ['Scroll down.', 'scroll'],
        ['Scroll down a bit more.', 'scroll'],
        ['Go to the top of the page.', 'scroll-to'],
        ['Go back.', 'back'],
        ['Next tab, please.', 'tab'],
      ];
      try {
        const lines: string[] = [];
        const said: string[] = [];
        for (const [words] of steps) {
          const before = c.instants.length;
          const at = await c.say(words);
          const ended = Date.now();
          for (let waited = 0; waited < 8_000 && c.instants.length === before; waited += 50) await sleep(50);
          const done = c.instants.length > before ? `${((c.instants.at(-1)!.at - ended) / 1000).toFixed(1)}s` : 'never';
          await sleep(3_500);
          said.push(c.heardSince(at));
          lines.push(`${words} done ${done} after the person stopped; the voice said: "${said.at(-1)}"`);
        }
        const askedAt = await sayHeard(c, 'How did the dialer do yesterday?');
        await c.waitQuiet(askedAt, 30_000, 3_000);
        report('instant commands', c, lines);
        expect(c.instants.map(i => i.command.kind)).toEqual(steps.map(([, kind]) => kind));
        expect(c.sent).toHaveLength(1);
        expect(overlap(DIALER, c.heardSince(askedAt))).toBeGreaterThanOrEqual(AS_WRITTEN);
        // "On it." at most: nothing about what was done.
        for (const words of said) expect(words.split(/\s+/).length).toBeLessThanOrEqual(4);
      } finally {
        await c.close();
      }
    },
    120_000,
  );
});
