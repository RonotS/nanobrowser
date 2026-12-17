// A voice call between the person, GPT-Live and the main agent, with a fake voice and fake timers, in the moments of
// Aaron's calls of Dec 3 and 4, 2026. Client and people names are made up: this repository is public.
import { describe, expect, it } from 'vitest';
import type { Timers } from '../voice-agent';
import {
  CallFlow,
  INSTANT_NOTE,
  OPENING_NOTE,
  OWN_WAIT_MS,
  PAUSED_SPEECH,
  PROGRESS_NOTE,
  REST_NOTE,
  WORKING_NOTE,
} from '../voice-call-flow';
import type { FlowView, InstantAnswer } from '../voice-call-flow';
import {
  FIRST_PROGRESS_MS,
  MIN_TALK_MS,
  NEXT_PROGRESS_MS,
  NOT_HEARD_EVERY_MS,
  NOT_HEARD_MS,
  NOT_HEARD_SPEECH,
  OFFER_MORE,
  OFFER_REST,
  READ_IN_FULL_NOTE,
  READ_QUIET_MS,
} from '../voice-progress';
import { plainSpoken, SPOKEN_LIMIT } from '../live-transcript';

class FakeTimers implements Timers {
  t = 1_000_000;
  #due: Array<{ at: number; fn: () => void; id: number }> = [];
  #n = 0;
  set(fn: () => void, ms: number): unknown {
    const id = ++this.#n;
    this.#due.push({ at: this.t + ms, fn, id });
    return id;
  }
  clear(handle: unknown): void {
    this.#due = this.#due.filter(d => d.id !== handle);
  }
  now(): number {
    return this.t;
  }
  advance(ms: number): void {
    const end = this.t + ms;
    for (;;) {
      const next = this.#due.filter(d => d.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      this.#due = this.#due.filter(d => d !== next);
      this.t = next.at;
      next.fn();
    }
    this.t = end;
  }
}

/** The call, as the flow sees it: what the voice was given, and when it last spoke and heard. */
function setup(view: Partial<FlowView> = {}, opts: { transcript?: boolean } = {}) {
  const timers = new FakeTimers();
  const said: Array<{ d: string | null; text: string }> = [];
  const notes: Array<{ d: string | null; text: string }> = [];
  const sent: string[] = [];
  const answers: Array<{ id: string; text: string }> = [];
  const dropped: number[] = [];
  const saved: string[] = [];
  /** Each time the voice was stopped (`stopSpeaking`), and why. */
  const silenced: string[] = [];
  let stops = 0;
  /** How often a run paused by the person's own click was told to go on. */
  let goneOn = 0;
  /** What the panel was asked to do at once, and what comes of it (a test sets it). */
  const instants: string[] = [];
  const instant: { answer: InstantAnswer } = { answer: { handled: true } };
  // The microphone is not measured (talk undefined) unless a test says what it picked up.
  const activity: {
    spokeAt: number;
    heardAt: number;
    talk?: { from: number; to: number; voiced: number; over?: boolean } | null;
  } = { spokeAt: 0, heardAt: 0 };
  /** The voice's own transcript, when a test has one (`opts.transcript`). */
  const spoken: Array<{ at: number; text: string }> = [];
  const state: FlowView = {
    status: 'idle' as FlowView['status'],
    question: null,
    lastReply: null,
    helpersWorking: 0,
    progress: null,
    answerStream: null,
    ...view,
  };
  const voice = {
    say: (d: string | null, text: string) => said.push({ d, text }),
    note: (d: string | null, text: string) => notes.push({ d, text }),
    setBusy: () => undefined,
    activity: () => activity,
    dropHeard: (endMs: number) => dropped.push(endMs),
    stopSpeaking: (why: string) => silenced.push(why),
    ...(opts.transcript
      ? {
          spokenSince: (at: number) =>
            spoken
              .filter(x => x.at >= at)
              .map(x => x.text)
              .join(' '),
        }
      : {}),
  };
  const flow = new CallFlow(
    () => voice,
    () => state,
    {
      send: text => sent.push(text),
      instant: text => {
        if (!/^(scroll (up|down)|go back|more)\W*$/i.test(text)) return null;
        if (['queued', 'running', 'awaiting_user'].includes(state.status ?? ''))
          return Promise.resolve({ handled: false });
        instants.push(text);
        return Promise.resolve(instant.answer);
      },
      stopTask: () => (stops += 1),
      goOn: () => (goneOn += 1),
      answerQuestion: (id, text) => {
        answers.push({ id, text });
        return true;
      },
      remember: text => saved.push(text),
    },
    timers,
  );
  /** The person finished a sentence: GPT-Live's transcript has it 1 s after the last word. */
  const hear = (text: string, endMs = 5_000) => {
    activity.heardAt = timers.now() - 1_000;
    flow.heard(text, endMs);
  };
  /** The voice says something now and goes quiet. */
  const speak = (ms = 2_000) => {
    timers.advance(ms);
    activity.spokeAt = timers.now();
  };
  const status = (next: FlowView['status'], patch: Partial<FlowView> = {}) => {
    Object.assign(state, { status: next, ...patch });
    flow.onStatus();
  };
  const ticks = (ms: number) => {
    for (let t = 0; t < ms; t += 500) {
      timers.advance(500);
      flow.tick();
    }
  };
  return {
    flow,
    timers,
    said,
    notes,
    sent,
    answers,
    dropped,
    saved,
    silenced,
    spoken,
    stops: () => stops,
    goneOn: () => goneOn,
    instants,
    instant,
    activity,
    state,
    hear,
    speak,
    status,
    ticks,
  };
}

const DIALER = "Yesterday's dialer: 236 calls, 2 booked. Robin made most of the calls and booked both.";
/** An answer in the shape of Aaron's of Dec 10: the outcome in a paragraph of its own, then the details. */
const OUTCOME =
  "Yes, it happened. Sam held Harbor Tile's onboarding call yesterday at 12:31 PM Central. It ran for about an hour, and Jordan joined from Harbor Tile.";
const ANSWER = [
  OUTCOME,
  '',
  '**Details:**',
  '- **The recording:** Harbor Tile Onboarding Call, 59 minutes, filed under the client. Only Sam and Jordan were on it.',
  '- **Why the board still says "Waiting on CSM":** two CSM steps are still open on the card: the launch date and the ad account check.',
  '- **What comes next:** once both are ticked, the card moves to Creative on its own and the scripts are written overnight.',
].join('\n');

describe('asking how the work is going', () => {
  // Dec 3 09:34: "What's the update on the first one" while the main agent worked. GPT-Live did not hand it over and
  // nothing came back; a minute later the main agent got it glued in front of the next request.
  it('is answered at once from what the run shows, and never reaches the main agent', () => {
    const c = setup();
    c.flow.passOn({ id: 'd1', text: 'How did the dialer do yesterday?' });
    expect(c.sent).toEqual(['How did the dialer do yesterday?']);
    expect(c.notes.at(-1)).toEqual({ d: 'd1', text: WORKING_NOTE });
    c.status('running', { progress: { step: 'checking the dialer', note: null } });
    c.timers.advance(8_000);
    c.hear("What's the update on the first one", 12_345);
    // No wait for a hand-over: GPT-Live does not hand this over.
    c.timers.advance(1);
    expect(c.said).toEqual([{ d: 'd1', text: "I'm checking the dialer now." }]);
    expect(c.notes.at(-1)).toEqual({ d: 'd1', text: PROGRESS_NOTE });
    expect(c.sent).toHaveLength(1);
    // The words are dropped from the transcript, so the next hand-over does not carry them.
    expect(c.dropped).toEqual([12_345]);
    expect(c.saved).toContain("Progress: I'm checking the dialer now.");
  });

  it('is answered once when GPT-Live hands it over, before or after the panel heard it', () => {
    const c = setup();
    c.flow.passOn({ id: 'd1', text: 'Catch me up on Discord from this morning.' });
    c.status('running', { progress: { step: 'reading Discord', note: { id: 'n1', text: 'Two channels read.' } } });
    c.timers.advance(5_000);
    // Handed over first, then heard.
    c.flow.passOn({ id: 'd2', text: "What's the status?" });
    c.hear("What's the status?");
    c.timers.advance(OWN_WAIT_MS + 100);
    // Heard first, then a late hand-over of the same words.
    c.timers.advance(5_000);
    c.hear('Are you done yet?');
    c.timers.advance(OWN_WAIT_MS);
    c.flow.passOn({ id: 'd3', text: 'Are you done yet?' });
    expect(c.said).toEqual([
      { d: 'd2', text: 'Two channels read.' },
      { d: 'd1', text: "I'm reading Discord now." },
    ]);
    expect(c.sent).toEqual(['Catch me up on Discord from this morning.']);
  });

  it('says a few words by itself after a quiet spell, less often after that', () => {
    const c = setup();
    c.flow.passOn({ id: 'd1', text: 'Make three ads for the test client.' });
    c.status('running', { progress: { step: 'reading the ad guide', note: null } });
    c.ticks(FIRST_PROGRESS_MS - 1_000);
    expect(c.said).toEqual([]);
    c.ticks(1_000);
    expect(c.said).toEqual([{ d: 'd1', text: "Still on it. I'm reading the ad guide now." }]);
    c.state.progress = { step: 'sending the ad video to be made', note: null };
    c.ticks(NEXT_PROGRESS_MS);
    expect(c.said.at(-1)?.text).toBe("Still on it. I'm sending the ad video to be made now. It's been about a minute.");
    // Not while the person talks.
    c.activity.heardAt = c.timers.now() + NEXT_PROGRESS_MS - 1_000;
    c.ticks(NEXT_PROGRESS_MS);
    expect(c.said).toHaveLength(2);
  });

  it('leaves a question with a subject of its own to the main agent', () => {
    const c = setup();
    c.flow.passOn({ id: 'd1', text: 'How did the dialer do yesterday?' });
    c.status('running');
    c.flow.passOn({ id: 'd2', text: 'And give me an update on Northgate Baths too.' });
    expect(c.sent).toEqual(['How did the dialer do yesterday?', 'And give me an update on Northgate Baths too.']);
  });
});

const LONG = Array.from(
  { length: 60 },
  (_, i) => `Week ${i + 1} at Northgate Baths had ${i + 3} appointments and ${i * 2} leads that never picked up.`,
).join('\n\n');

describe('hearing an answer again', () => {
  // Dec 4 12:34: the voice had said "The rest is in the side panel." Asked to read it out, the main agent looked
  // everything up again and wrote a new answer.
  it('offers the rest instead of pointing at the side panel, and reads it on a yes, as written', () => {
    const c = setup();
    c.flow.passOn({ id: 'd1', text: "On Discord, tell me what's going on with the rest of the team" });
    c.status('running');
    c.status('done', { lastReply: LONG });
    const first = c.said[0];
    expect(first.d).toBe('d1');
    expect(first.text.endsWith(OFFER_REST)).toBe(true);
    expect(first.text.length).toBeLessThanOrEqual(SPOKEN_LIMIT);
    expect(first.text).not.toContain('side panel');
    c.speak();
    c.flow.passOn({ id: 'd2', text: 'Yes, read it all out' });
    expect(c.sent).toHaveLength(1);
    expect(c.notes.at(-1)).toEqual({ d: 'd2', text: READ_IN_FULL_NOTE });
    // The read-back goes on from where the voice stopped, piece by piece as the voice finishes each.
    const heard = first.text.slice(0, -OFFER_REST.length).trim();
    const lastHeardWeek = heard.match(/Week (\d+)/g)!.at(-1)!;
    const next = `Week ${Number(lastHeardWeek.split(' ')[1]) + 1} at`;
    expect(c.said[1].text.startsWith(next)).toBe(true);
    let pieces = 1;
    while (c.said.length < 20) {
      c.speak(1_000);
      const before = c.said.length;
      c.ticks(READ_QUIET_MS + 500);
      if (c.said.length === before) break;
      pieces += 1;
    }
    const read = c.said.slice(1).map(s => s.text);
    expect(pieces).toBeGreaterThan(1);
    expect(read.at(-1)).toMatch(/Week 60 at Northgate Baths had 62 appointments and 118 leads that never picked up\.$/);
    expect(read.join(' ')).not.toContain(OFFER_MORE);
    // Nothing skipped and nothing said twice.
    expect([heard, ...read].join(' ') === plainSpoken(LONG)).toBe(true);
  });

  it('asks before going on with a very long answer, and goes on with "keep going"', () => {
    const c = setup();
    const huge = Array.from({ length: 300 }, (_, i) => `Lead ${i + 1} at Harbor Tile was called ${i % 7} times.`).join(
      '\n',
    );
    c.flow.passOn({ id: 'd1', text: 'List every lead at Harbor Tile.' });
    c.status('running');
    c.status('done', { lastReply: huge });
    c.flow.passOn({ id: 'd2', text: 'Sure' });
    const readAll = () => {
      for (let i = 0; i < 20; i++) {
        c.speak(1_000);
        const before = c.said.length;
        c.ticks(READ_QUIET_MS + 500);
        if (c.said.length === before) return;
      }
    };
    readAll();
    expect(c.said.at(-1)?.text).toBe(OFFER_MORE);
    const pieces = c.said.length - 2;
    expect(pieces).toBe(6);
    c.flow.passOn({ id: 'd3', text: 'Keep going' });
    readAll();
    expect(c.sent).toEqual(['List every lead at Harbor Tile.']);
    const read = c.said
      .slice(1)
      .map(x => x.text)
      .filter(x => x !== OFFER_MORE);
    const first = c.said[0].text.slice(0, -OFFER_REST.length).trim();
    expect([first, ...read].join(' ') === plainSpoken(huge)).toBe(true);
  });

  it('reads the part left in the side panel when asked in those words', () => {
    const c = setup();
    c.flow.passOn({ id: 'd1', text: "On Discord, tell me what's going on with the rest of the team" });
    c.status('running');
    c.status('done', { lastReply: LONG });
    c.speak();
    c.flow.passOn({
      id: 'd2',
      text: "Tell me more about what's going on, uh what you mentioned in the side panel. I want you to read it out. Um, I don't wanna read",
    });
    expect(c.sent).toHaveLength(1);
    expect(c.said[1].d).toBe('d2');
    expect(c.said[1].text).not.toBe(c.said[0].text.slice(0, c.said[1].text.length));
    expect(c.said[1].text).toMatch(/^Week \d+ at Northgate/);
  });

  it('reads it all again on "read it back", when GPT-Live does not hand it over', () => {
    const c = setup();
    c.flow.passOn({ id: 'd1', text: 'How did the dialer do yesterday?' });
    c.status('running');
    c.status('done', { lastReply: DIALER });
    expect(c.said).toEqual([{ d: 'd1', text: DIALER }]);
    c.speak();
    c.timers.advance(10_000);
    c.hear('Can you read it back to me?');
    c.timers.advance(OWN_WAIT_MS);
    expect(c.said.at(-1)).toEqual({ d: 'd1', text: DIALER });
    expect(c.notes.at(-1)).toEqual({ d: 'd1', text: READ_IN_FULL_NOTE });
    expect(c.sent).toHaveLength(1);
  });

  it('leaves the repeat to GPT-Live when it says its words again by itself, and reads it when it was only finishing', () => {
    const c = setup();
    c.flow.passOn({ id: 'd1', text: 'How did the dialer do yesterday?' });
    c.status('running');
    c.status('done', { lastReply: DIALER });
    c.speak();
    c.timers.advance(10_000);
    // Quiet when the request was heard, then GPT-Live says it again itself: not read a second time.
    c.hear('Can you read it back to me?');
    c.activity.spokeAt = c.timers.now() + 600;
    c.timers.advance(OWN_WAIT_MS);
    expect(c.said).toHaveLength(1);
    // Still talking when the request was heard (live, 2026-12-06): the panel reads it.
    c.timers.advance(10_000);
    c.activity.spokeAt = c.timers.now() - 100;
    c.hear('Sorry, can you read that back to me?');
    c.activity.spokeAt = c.timers.now() + 600;
    c.timers.advance(OWN_WAIT_MS);
    expect(c.said.at(-1)).toEqual({ d: 'd1', text: DIALER });
    expect(c.sent).toHaveLength(1);
  });

  it('repeats the main agent\'s open question on "say that again", instead of taking it as the answer', () => {
    const c = setup();
    c.flow.passOn({ id: 'd1', text: 'Reassign the accounts to Alex.' });
    c.status('awaiting_user', { question: { id: 'q1', text: 'Only the active ones, or all of them?' } });
    expect(c.said).toEqual([{ d: 'd1', text: 'Only the active ones, or all of them?' }]);
    c.flow.passOn({ id: 'd2', text: 'Sorry, say that again?' });
    expect(c.said.at(-1)).toEqual({ d: 'd2', text: 'Only the active ones, or all of them?' });
    expect(c.answers).toEqual([]);
    c.flow.passOn({ id: 'd3', text: 'Only the active ones.' });
    expect(c.answers).toEqual([{ id: 'q1', text: 'Only the active ones.' }]);
  });

  it('takes a no, and leaves "keep going" to the main agent when nothing of the answer is left', () => {
    const c = setup();
    c.flow.passOn({ id: 'd1', text: "What's going on with the team?" });
    c.status('running');
    c.status('done', { lastReply: LONG });
    c.flow.passOn({ id: 'd2', text: 'No thanks' });
    expect(c.said.at(-1)).toEqual({ d: 'd2', text: 'Okay.' });
    c.flow.passOn({ id: 'd3', text: 'Open the Creative Lab.' });
    c.status('running');
    c.status('done', { lastReply: 'The Creative Lab is open.' });
    // The voice says it all.
    c.speak();
    c.ticks(1_000);
    c.flow.passOn({ id: 'd4', text: 'Keep going' });
    expect(c.sent).toEqual(["What's going on with the team?", 'Open the Creative Lab.', 'Keep going']);
  });

  // Live, 2026-12-06: "Yes please, read the rest." came as "Yes, please" and then "Read the rest".
  it('takes "yes" and "read the rest" heard one after the other as one request', () => {
    const c = setup();
    c.flow.passOn({ id: 'd1', text: "What's going on with the team?" });
    c.status('running');
    c.status('done', { lastReply: LONG });
    c.flow.passOn({ id: 'd2', text: 'Yes, please' });
    const firstPiece = c.said.at(-1);
    c.timers.advance(200);
    c.hear('Read the rest');
    c.timers.advance(OWN_WAIT_MS);
    c.flow.passOn({ id: 'd3', text: 'Read the rest' });
    expect(c.said.at(-1)).toBe(firstPiece);
    expect(c.said.filter(x => x.text === firstPiece?.text)).toHaveLength(1);
    expect(c.sent).toHaveLength(1);
  });

  it('stops reading when the person says something else, and that goes to the main agent', () => {
    const c = setup();
    c.flow.passOn({ id: 'd1', text: "What's going on with the team?" });
    c.status('running');
    c.status('done', { lastReply: LONG });
    c.flow.passOn({ id: 'd2', text: 'Yes' });
    const before = c.said.length;
    c.timers.advance(3_000);
    c.flow.passOn({ id: 'd3', text: 'Actually, open the dialer.' });
    c.speak();
    c.ticks(5_000);
    expect(c.said).toHaveLength(before);
    expect(c.sent.at(-1)).toBe('Actually, open the dialer.');
  });
});

describe('an answer while it is written', () => {
  it('has the voice start on it, then say only the rest at the end', () => {
    const c = setup();
    c.flow.passOn({ id: 'd1', text: 'How did the dialer do yesterday?' });
    c.status('running');
    const answer = `${DIALER}\n\nQuinn made 98 calls and booked none.`;
    c.state.answerStream = { id: 's1', text: "Yesterday's dialer: 236 calls, 2 booked. Robin made" };
    c.flow.onAnswerStream();
    expect(c.said).toEqual([]);
    c.state.answerStream = { id: 's1', text: `${DIALER}\n\nQuinn` };
    c.flow.onAnswerStream();
    c.state.answerStream = { id: 's1', text: `${DIALER}\n\nQuinn made 98` };
    c.flow.onAnswerStream();
    expect(c.said).toEqual([{ d: 'd1', text: DIALER }]);
    expect(c.notes.at(-1)).toEqual({ d: 'd1', text: OPENING_NOTE });
    // The voice says the opening; no progress line while the answer is being written.
    c.speak();
    c.ticks(FIRST_PROGRESS_MS * 2);
    expect(c.said).toHaveLength(1);
    c.state.answerStream = null;
    c.status('done', { lastReply: answer });
    expect(c.said).toEqual([
      { d: 'd1', text: DIALER },
      { d: 'd1', text: 'Quinn made 98 calls and booked none.' },
    ]);
    expect(c.notes.at(-1)).toEqual({ d: 'd1', text: REST_NOTE });
  });

  it('says the whole answer when the one written at the end is not the one it started on', () => {
    const c = setup();
    c.flow.passOn({ id: 'd1', text: 'How did the dialer do yesterday?' });
    c.status('running');
    c.state.answerStream = { id: 's1', text: `${DIALER}\n\nmore` };
    c.flow.onAnswerStream();
    c.state.answerStream = null;
    c.status('done', { lastReply: 'Northgate had 12 appointments.' });
    // Once the voice has finished the opening.
    c.speak();
    c.ticks(1_000);
    expect(c.said.at(-1)).toEqual({ d: 'd1', text: 'Northgate had 12 appointments.' });
  });
});

// Aaron 2026-12-06: one voice. Each piece is asked for as written (session.instructions.append), and such a request
// cuts off what GPT-Live is saying: live, the rest of an answer given while its opening was said cut off half a
// sentence. So the next piece waits until the voice has finished.
describe('one piece at a time', () => {
  it('gives the rest of an answer only once the voice has finished its opening', () => {
    const c = setup();
    c.flow.passOn({ id: 'd1', text: 'How did the dialer do yesterday?' });
    c.status('running');
    c.state.answerStream = { id: 's1', text: `${DIALER}\n\nQuinn made 98` };
    c.flow.onAnswerStream();
    c.speak(1_000);
    c.state.answerStream = null;
    c.status('done', { lastReply: `${DIALER}\n\nQuinn made 98 calls and booked none.` });
    expect(c.said).toEqual([{ d: 'd1', text: DIALER }]);
    // Still saying the opening.
    c.speak(500);
    c.flow.tick();
    expect(c.said).toHaveLength(1);
    // Quiet a moment after its last word: the rest.
    c.ticks(1_000);
    expect(c.said.at(-1)).toEqual({ d: 'd1', text: 'Quinn made 98 calls and booked none.' });
  });

  it('reads the rest from after the first part on a yes, even before the voice went quiet', () => {
    const c = setup();
    c.flow.passOn({ id: 'd1', text: "What's going on with the rest of the team?" });
    c.status('running');
    c.status('done', { lastReply: LONG });
    const first = c.said[0].text;
    expect(first.endsWith(OFFER_REST)).toBe(true);
    c.speak();
    // GPT-Live hands the yes over before the panel saw it go quiet.
    c.flow.passOn({ id: 'd2', text: 'Yes please, read the rest.' });
    c.speak(1_000);
    c.ticks(1_000);
    const part = first.slice(0, -OFFER_REST.length).trim();
    expect(plainSpoken(LONG).startsWith(`${part} ${c.said[1].text}`)).toBe(true);
    expect(c.sent).toHaveLength(1);
  });

  it('says no more of an answer the person talked over, and reads it from where it was cut off', () => {
    const c = setup();
    c.flow.passOn({ id: 'd1', text: 'Read me the weekly numbers' });
    c.status('running');
    c.status('done', { lastReply: LONG });
    c.speak(3_000);
    c.hear('Hold on, what about Harbor Tile?');
    c.timers.advance(OWN_WAIT_MS);
    // GPT-Live stopped when talked over; nothing of the answer is given again by itself.
    c.ticks(20_000);
    expect(c.said).toHaveLength(1);
    c.hear('Okay, go on, read the rest.');
    c.timers.advance(OWN_WAIT_MS);
    expect(c.said.at(-1)?.text).toBe(plainSpoken(LONG).slice(0, c.said.at(-1)?.text.length));
  });

  it('takes "stop" during a read-back as stop reading, not as no work to stop', () => {
    const c = setup();
    c.flow.passOn({ id: 'd1', text: 'Read me the weekly numbers' });
    c.status('running');
    c.status('done', { lastReply: LONG });
    c.speak();
    c.ticks(1_000);
    c.flow.passOn({ id: 'd2', text: 'Read it back from the start' });
    const reads = c.said.length;
    c.speak(2_000);
    c.hear('Stop.');
    c.flow.passOn({ id: 'd3', text: 'Stop.' });
    expect(c.silenced).toEqual(['stop']);
    // "Okay." once the voice is quiet, on the hand-over of the stop, and once.
    c.speak();
    c.ticks(20_000);
    expect(c.said.at(-1)).toEqual({ d: 'd3', text: 'Okay.' });
    expect(c.said).toHaveLength(reads + 1);
  });
});

// Aaron 2026-12-10, on a call about a client's onboarding: "All right, stop" 43 s into an answer, and it read on (the
// words were taken for "uh huh"). He could not interrupt it.
describe('stopping the voice', () => {
  /** An answer being read: the main agent's, the outcome and "Want the details?" given to the voice. */
  function reading() {
    const c = setup();
    c.flow.passOn({ id: 'd1', text: 'Was the onboarding call held?' });
    c.status('running');
    c.status('done', { lastReply: ANSWER });
    c.speak(1_000);
    return c;
  }

  it('stops at "All right, stop" while it is still being heard, and says "Okay." once the voice is quiet', () => {
    const c = reading();
    c.flow.hearing('All right,', 'you-3');
    expect(c.silenced).toEqual([]);
    c.flow.hearing('All right, stop.', 'you-3');
    expect(c.silenced).toEqual(['stop']);
    const given = c.said.length;
    // The rest of the words, and GPT-Live's own few words while it is turned off: nothing is said over them.
    c.flow.hearing('All right, stop.', 'you-3');
    c.speak(500);
    c.flow.tick();
    expect(c.said).toHaveLength(given);
    c.ticks(1_500);
    expect(c.said.at(-1)).toEqual({ d: 'd1', text: 'Okay.' });
    // The finished sentence and a late hand-over of it: no second "Okay.", and its words are dropped.
    c.hear('All right, stop.', 8_000);
    c.flow.passOn({ id: 'd2', text: 'All right, stop.' });
    c.ticks(5_000);
    expect(c.said.filter(s => s.text === 'Okay.')).toHaveLength(1);
    expect(c.dropped).toEqual([8_000]);
    expect(c.sent).toEqual(['Was the onboarding call held?']);
    expect(c.stops()).toBe(0);
  });

  it('stops for a question asked over it, with no reply, and the question goes to the main agent', () => {
    const c = reading();
    c.flow.hearing('Wait', 'you-3');
    expect(c.silenced).toEqual(['over']);
    c.flow.hearing('Wait, which of them is approved?', 'you-3');
    expect(c.silenced).toEqual(['over']);
    // The finished sentence: not stopped again, which would cut off GPT-Live answering it.
    const now = c.timers.now();
    c.activity.talk = { from: now - 2_500, to: now - 500, voiced: 2_000, over: true };
    c.speak(1_500);
    c.hear('Wait, which of them is approved?');
    expect(c.silenced).toEqual(['over']);
    c.flow.passOn({ id: 'd2', text: 'Wait, which of them is approved?' });
    c.ticks(5_000);
    expect(c.sent.at(-1)).toBe('Wait, which of them is approved?');
    expect(c.said.some(s => s.text === 'Okay.')).toBe(false);
  });

  it('takes three words that ask something as talking over it, and goes on for "uh huh" and "okay, makes sense"', () => {
    const c = reading();
    for (const t of ['Uh huh.', 'Okay.', 'Okay, makes sense.', 'Yeah, right.']) c.flow.hearing(t, `you-${t}`);
    c.flow.hearing('Okay so', 'you-9');
    expect(c.silenced).toEqual([]);
    c.flow.hearing('Okay so who joined', 'you-9');
    expect(c.silenced).toEqual(['over']);
  });

  it('takes "Yes, go ahead" after "Want the details?" as a yes, also once the voice has finished asking', () => {
    const c = reading();
    c.ticks(1_500);
    c.flow.hearing('Yes, go ahead', 'you-3');
    expect(c.silenced).toEqual([]);
    c.hear('Yes, go ahead.');
    c.timers.advance(OWN_WAIT_MS);
    expect(c.said.at(-1)?.text.startsWith('Details: The recording: Harbor Tile')).toBe(true);
    expect(c.sent).toHaveLength(1);
  });

  it('does not take the late words of a request said before the answer came for talking over the answer', () => {
    const c = setup();
    c.flow.passOn({ id: 'd1', text: 'Kindly open those in separate tabs' });
    c.status('running');
    const done = c.timers.now();
    c.activity.talk = { from: done - 4_000, to: done, voiced: 3_500 };
    c.timers.advance(2_000);
    c.status('done', { lastReply: ANSWER });
    c.flow.hearing('the scripts for the ads and also the folder for the media', 'you-1');
    expect(c.silenced).toEqual([]);
    // Talking again after the answer was given is.
    c.speak(1_000);
    c.activity.talk = { from: c.timers.now() - 600, to: c.timers.now(), voiced: 600 };
    c.flow.hearing('Wait, which one', 'you-2');
    expect(c.silenced).toEqual(['over']);
  });

  it('does not take "Hold on, what about Harbor Tile?" for a stop: no "Okay.", and the question is passed on', () => {
    const c = reading();
    c.speak(2_000);
    c.hear('Hold on, what about Harbor Tile?');
    expect(c.silenced).toEqual(['over']);
    c.flow.passOn({ id: 'd2', text: 'Hold on, what about Harbor Tile?' });
    c.ticks(5_000);
    expect(c.said.some(s => s.text === 'Okay.')).toBe(false);
    expect(c.sent.at(-1)).toBe('Hold on, what about Harbor Tile?');
  });

  it('drops its "Okay." when the sentence goes on past the stop', () => {
    const c = reading();
    c.flow.hearing('Stop.', 'you-3');
    c.flow.hearing('Stop. What about Harbor Tile?', 'you-3');
    expect(c.silenced).toEqual(['stop', 'over']);
    c.ticks(5_000);
    expect(c.said.some(s => s.text === 'Okay.')).toBe(false);
  });

  it('stops the work too when "stop" comes over a progress line, and says "Stopped." once', () => {
    const c = setup();
    c.flow.passOn({ id: 'd1', text: 'Open the onboarding board.' });
    c.status('running');
    c.ticks(FIRST_PROGRESS_MS + 1_000);
    expect(c.said).toHaveLength(1);
    c.speak(1_000);
    c.flow.hearing('Stop', 'you-2');
    expect(c.stops()).toBe(1);
    c.flow.passOn({ id: 'd2', text: 'Stop' });
    c.status('stopped');
    c.ticks(5_000);
    expect(c.said.filter(s => s.text === 'Stopped.')).toEqual([{ d: 'd2', text: 'Stopped.' }]);
  });

  it('stops talking at the button, with no reply, and the work goes on', () => {
    const c = setup();
    c.flow.passOn({ id: 'd1', text: 'Open the onboarding board.' });
    c.status('running');
    c.ticks(FIRST_PROGRESS_MS + 1_000);
    c.speak(1_000);
    c.flow.stopTalking();
    expect(c.silenced).toEqual(['stop']);
    c.ticks(5_000);
    expect(c.said).toHaveLength(1);
    expect(c.stops()).toBe(0);
    c.status('done', { lastReply: 'The board is open.' });
    expect(c.said.at(-1)).toEqual({ d: 'd1', text: 'The board is open.' });
  });

  it('stops when the person talked over the sound, even when the piece looked finished after GPT-Live\'s "Sure."', () => {
    const c = reading();
    // "Sure." and a pause: taken for the end of the piece (no transcript here), and a while ago.
    c.ticks(8_000);
    const now = c.timers.now();
    c.activity.talk = { from: now - 1_500, to: now - 200, voiced: 1_200, over: false };
    c.flow.hearing('All right, stop.', 'you-4');
    expect(c.silenced).toEqual([]);
    c.activity.talk = { from: now - 1_500, to: now - 200, voiced: 1_200, over: true };
    c.flow.hearing('All right, stop.', 'you-5');
    expect(c.silenced).toEqual(['stop']);
  });

  it("takes a piece as said only once its last words are in the voice's transcript", () => {
    const c = setup({}, { transcript: true });
    c.flow.passOn({ id: 'd1', text: 'Read me the weekly numbers' });
    c.status('running');
    c.status('done', { lastReply: LONG });
    c.speak();
    c.spoken.push({ at: c.timers.now(), text: c.said[0].text });
    c.ticks(1_000);
    c.flow.passOn({ id: 'd2', text: 'Read it all back' });
    const given = c.said.length;
    // "Sure." and a pause of 3 s before it reads: not the end of the piece.
    c.spoken.push({ at: c.timers.now(), text: 'Sure.' });
    c.speak(500);
    c.ticks(3_000);
    expect(c.said).toHaveLength(given);
    c.spoken.push({ at: c.timers.now(), text: c.said[given - 1].text });
    c.speak(1_000);
    c.ticks(1_000);
    expect(c.said).toHaveLength(given + 1);
  });

  it('holds the next piece back while the person talks over the one being said', () => {
    const c = setup();
    c.flow.passOn({ id: 'd1', text: 'Read me the weekly numbers' });
    c.status('running');
    c.status('done', { lastReply: LONG });
    c.flow.passOn({ id: 'd2', text: 'Read it all back' });
    const given = c.said.length;
    c.speak(2_000);
    const now = c.timers.now();
    c.activity.talk = { from: now - 800, to: now, voiced: 800 };
    // GPT-Live went quiet for them: not the end of the piece.
    c.ticks(2_000);
    expect(c.said).toHaveLength(given);
  });
});

describe('the outcome first', () => {
  it('says the first paragraph, then asks "Want the details?", and reads the rest on "the details"', () => {
    const c = setup();
    c.flow.passOn({ id: 'd1', text: 'Was the onboarding call held?' });
    c.status('running');
    c.status('done', { lastReply: ANSWER });
    expect(c.said).toEqual([{ d: 'd1', text: `${OUTCOME} ${OFFER_REST}` }]);
    c.speak();
    c.ticks(1_000);
    c.hear('Sure, the details.');
    c.timers.advance(OWN_WAIT_MS);
    expect(c.said[1].text.startsWith('Details: The recording: Harbor Tile')).toBe(true);
    expect(c.sent).toHaveLength(1);
  });

  it('says a short answer whole', () => {
    const c = setup();
    c.flow.passOn({ id: 'd1', text: 'How did the dialer do yesterday?' });
    c.status('running');
    c.status('done', { lastReply: `${DIALER}\n\nQuinn made 98 calls and booked none.` });
    expect(c.said).toEqual([{ d: 'd1', text: `${DIALER} Quinn made 98 calls and booked none.` }]);
  });

  it('says only "Want the details?" when the outcome was said while the answer was written', () => {
    const c = setup();
    c.flow.passOn({ id: 'd1', text: 'Was the onboarding call held?' });
    c.status('running');
    c.state.answerStream = { id: 's1', text: `${OUTCOME}\n\n**Details:**` };
    c.flow.onAnswerStream();
    c.speak();
    c.ticks(1_000);
    c.state.answerStream = null;
    const notes = c.notes.length;
    c.status('done', { lastReply: ANSWER });
    expect(c.said).toEqual([
      { d: 'd1', text: OUTCOME },
      { d: 'd1', text: OFFER_REST },
    ]);
    expect(c.notes.slice(notes)).toEqual([]);
  });
});

describe('what was there before', () => {
  it('still stops the work on a short "stop" GPT-Live keeps to itself, and drops the word', () => {
    const c = setup();
    c.flow.passOn({ id: 'd1', text: 'Open the onboarding board.' });
    c.status('running');
    c.hear('Stop, never mind.', 7_000);
    expect(c.stops()).toBe(1);
    expect(c.dropped).toEqual([7_000]);
    c.status('stopped');
    expect(c.said).toEqual([]);
  });

  it("still answers the main agent's question with what GPT-Live did not hand over", () => {
    const c = setup();
    c.flow.passOn({ id: 'd1', text: 'Make three ads for the test client.' });
    c.status('awaiting_user', { question: { id: 'q1', text: 'Which angle?' } });
    c.hear('The savings one', 9_000);
    c.timers.advance(OWN_WAIT_MS);
    expect(c.answers).toEqual([{ id: 'q1', text: 'The savings one' }]);
    expect(c.dropped).toEqual([9_000]);
  });

  it("still says a helper's result on the newest hand-over", () => {
    const c = setup();
    c.flow.passOn({ id: 'd1', text: 'Have a helper check the ad accounts.' });
    c.status('running');
    c.status('done', { lastReply: 'A helper is on it.' });
    c.flow.onHelperNews('Ad accounts: all 12 are spending.');
    // Once the voice has finished saying the answer before it.
    c.speak();
    c.ticks(1_000);
    expect(c.said.at(-1)).toEqual({ d: 'd1', text: 'Ad accounts: all 12 are spending.' });
  });
});

// Dec 6 live tests: the person talked and GPT-Live heard none of it, so nothing came back. The microphone's level
// shows the talking; GPT-Live is asked to say "Sorry, I didn't catch that".
describe('talking GPT-Live did not hear', () => {
  const talk = (c: ReturnType<typeof setup>, ms = 1_500) => {
    const from = c.timers.now();
    c.timers.advance(ms);
    c.activity.talk = { from, to: c.timers.now(), voiced: ms };
  };

  it('has GPT-Live ask once to say it again, after the person stopped, with no hand-over needed', () => {
    const c = setup();
    c.timers.advance(30_000);
    talk(c);
    c.ticks(NOT_HEARD_MS - 500);
    expect(c.said).toEqual([]);
    c.ticks(1_000);
    // No hand-over came (GPT-Live heard nothing), so it is asked for the call, not for a request.
    expect(c.said).toEqual([{ d: null, text: NOT_HEARD_SPEECH }]);
    c.speak(1_000);
    c.ticks(NOT_HEARD_EVERY_MS);
    expect(c.said).toHaveLength(1);
    // Asked again for new talking, once enough time has passed.
    c.timers.advance(5_000);
    talk(c);
    c.ticks(NOT_HEARD_MS + 500);
    expect(c.said).toHaveLength(2);
  });

  it('says nothing when words came in, the voice spoke, or the sound was too short to be talking', () => {
    const heard = setup();
    heard.timers.advance(30_000);
    talk(heard);
    heard.activity.heardAt = heard.timers.now() - 500;
    heard.ticks(NOT_HEARD_MS * 2);
    const answered = setup();
    answered.timers.advance(30_000);
    talk(answered);
    answered.activity.spokeAt = answered.timers.now() + 800;
    answered.ticks(NOT_HEARD_MS * 2);
    const cough = setup();
    cough.timers.advance(30_000);
    talk(cough, MIN_TALK_MS - 100);
    cough.ticks(NOT_HEARD_MS * 2);
    expect([heard, answered, cough].map(c => c.said.length)).toEqual([0, 0, 0]);
  });

  // Dec 6 live test: a question asked over a long answer stopped the voice, then GPT-Live heard none of it.
  it('asks when the voice stopped for the person and their words were lost', () => {
    const c = setup();
    c.flow.passOn({ id: 'd1', text: "What's going on with the team?" });
    c.status('running');
    c.status('done', { lastReply: DIALER });
    c.speak(1_500);
    // The person cuts in; the voice stops 300 ms later, and the person goes on for 2.5 s.
    const from = c.timers.now() - 300;
    c.timers.advance(2_500);
    c.activity.talk = { from, to: c.timers.now(), voiced: 2_500 };
    c.ticks(NOT_HEARD_MS - 500);
    expect(c.said.at(-1)?.text).not.toBe(NOT_HEARD_SPEECH);
    c.ticks(1_000);
    expect(c.said.at(-1)).toEqual({ d: 'd1', text: NOT_HEARD_SPEECH });
  });

  it('asks on the last hand-over when there is one', () => {
    const c = setup();
    c.flow.passOn({ id: 'd1', text: 'How did the dialer do yesterday?' });
    c.status('running');
    c.status('done', { lastReply: DIALER });
    c.speak();
    c.timers.advance(30_000);
    talk(c);
    c.ticks(NOT_HEARD_MS + 500);
    expect(c.said.at(-1)).toEqual({ d: 'd1', text: NOT_HEARD_SPEECH });
  });
});

/** Lets the instant command's answer come in. */
const settled = () => new Promise<void>(resolve => setTimeout(resolve, 0));

// Aaron 2026-12-15: "scroll down" typed went to the main agent like any request, about seven seconds for one scroll; said
// on a call it did nothing at all, as GPT-Live says "On it." and does not hand it over (0 of 5 live).
describe('an instant command', () => {
  it('is done when it is heard, with nothing for the main agent and nothing more to say', async () => {
    const c = setup();
    c.flow.heard('Scroll down.', 1_200);
    await settled();
    expect(c.instants).toEqual(['Scroll down.']);
    expect(c.sent).toEqual([]);
    expect(c.said).toEqual([]);
    expect(c.notes).toEqual([{ d: null, text: INSTANT_NOTE }]);
    expect(c.saved).toEqual(['Done at once: Scroll down.']);
    expect(c.flow.working).toBe(false);
    // Its words are not glued onto the next request.
    expect(c.dropped).toEqual([1_200]);
  });

  it('is done once when GPT-Live hands it over too, before or after', async () => {
    const c = setup();
    c.flow.heard('Scroll down.', 1_200);
    c.timers.advance(800);
    c.flow.passOn({ id: 'd1', text: 'Scroll down' });
    await settled();
    expect(c.instants).toHaveLength(1);
    c.timers.advance(3_000);
    c.flow.passOn({ id: 'd2', text: 'Scroll down.' });
    c.timers.advance(800);
    c.flow.heard('Scroll down.', 5_200);
    await settled();
    expect(c.instants).toHaveLength(2);
    expect(c.sent).toEqual([]);
  });

  it('is done again when it is said again', async () => {
    const c = setup();
    for (const end of [1_200, 3_000, 4_800]) {
      c.flow.heard('Scroll down.', end);
      await settled();
      c.timers.advance(1_800);
    }
    expect(c.instants).toHaveLength(3);
  });

  it('leaves a longer request that starts the same way to the main agent', async () => {
    const c = setup();
    c.flow.heard('Scroll down.', 1_200);
    c.timers.advance(2_000);
    c.flow.passOn({ id: 'd1', text: 'Scroll down to the prices and tell me the lowest one.' });
    await settled();
    expect(c.sent).toEqual(['Scroll down to the prices and tell me the lowest one.']);
  });

  it('says so when there was nothing left to do', async () => {
    const c = setup();
    c.instant.answer = { handled: true, say: 'Already at the bottom.' };
    c.flow.heard('Scroll down.', 1_200);
    await settled();
    expect(c.said).toEqual([{ d: null, text: 'Already at the bottom.' }]);
    expect(c.sent).toEqual([]);
  });

  it('goes to the main agent when it could not be done here, and its answer is said', async () => {
    const c = setup();
    c.instant.answer = { handled: false };
    c.flow.heard('Scroll down.', 1_200);
    await settled();
    expect(c.sent).toEqual(['Scroll down.']);
    expect(c.flow.working).toBe(true);
    // Handed over late: not sent twice, and the answer goes to that hand-over.
    c.flow.passOn({ id: 'd1', text: 'Scroll down.' });
    await settled();
    expect(c.sent).toHaveLength(1);
    c.status('running');
    c.status('done', { lastReply: 'The map is at its lower edge.' });
    expect(c.said).toEqual([{ d: 'd1', text: 'The map is at its lower edge.' }]);
  });

  it('reaches the main agent while it works, and answers its question when it waits on one', async () => {
    const working = setup();
    working.flow.passOn({ id: 'd1', text: 'How did the dialer do yesterday?' });
    working.status('running');
    working.flow.heard('Scroll down.', 9_000);
    const typed = setup({ status: 'running' });
    typed.flow.heard('Scroll down.', 1_200);
    const asked = setup({ status: 'awaiting_user', question: { id: 'q1', text: 'Go on, or go back?' } });
    asked.flow.passOn({ id: 'd1', text: 'Go back.' });
    await settled();
    expect([working, typed, asked].map(c => c.instants)).toEqual([[], [], []]);
    expect(working.sent).toEqual(['How did the dialer do yesterday?', 'Scroll down.']);
    expect(typed.sent).toEqual(['Scroll down.']);
    expect(asked.answers).toEqual([{ id: 'q1', text: 'Go back.' }]);
  });

  it('leaves the words that answer the offer of the rest to it', async () => {
    const c = setup();
    c.flow.passOn({ id: 'd1', text: "Did Harbor Tile's onboarding call happen?" });
    c.status('running');
    c.status('done', { lastReply: ANSWER });
    c.speak();
    c.ticks(READ_QUIET_MS + 1_000);
    c.flow.passOn({ id: 'd2', text: 'More details.' });
    await settled();
    expect(c.instants).toEqual([]);
    expect(c.said.at(-1)?.text).toContain('The recording');
  });
});

// Aaron 2026-12-16: "yes build the automatic pause". The person clicked on the page a run works in.
describe('a run paused because the person uses the page', () => {
  const paused = () => {
    const c = setup();
    c.flow.passOn({ id: 'd1', text: 'Fill in the order form for Harbor Tile.' });
    c.status('running');
    c.timers.advance(5_000);
    c.status('awaiting_user', { paused: true });
    return c;
  };

  it('is said in its own words, not as an approval', () => {
    const c = paused();
    c.ticks(5_000);
    expect(c.said).toEqual([{ d: 'd1', text: PAUSED_SPEECH }]);
    c.hear("What's the status?");
    c.timers.advance(OWN_WAIT_MS);
    expect(c.said.at(-1)?.text).toBe(PAUSED_SPEECH);
  });

  it('goes on at "continue", once, whether it was heard, handed over or both', () => {
    const c = paused();
    c.hear('Okay, continue.', 7_000);
    c.flow.passOn({ id: 'd2', text: 'Okay, continue.' });
    c.timers.advance(OWN_WAIT_MS);
    expect(c.goneOn()).toBe(1);
    expect(c.dropped).toContain(7_000);
    // No message in the chat for it.
    expect(c.sent).toEqual(['Fill in the order form for Harbor Tile.']);
  });

  it('goes on at a "continue" that was only handed over, with no message in the chat', () => {
    const c = paused();
    c.flow.passOn({ id: 'd2', text: 'Continue.' });
    expect(c.goneOn()).toBe(1);
    expect(c.sent).toHaveLength(1);
  });

  it('passes a request on as a message, which lets the run go on too', () => {
    const c = paused();
    c.flow.passOn({ id: 'd2', text: 'Continue with Northgate instead.' });
    expect(c.goneOn()).toBe(0);
    expect(c.sent.at(-1)).toBe('Continue with Northgate instead.');
  });

  it('"continue" to a run that is not paused is not taken for this', () => {
    const c = setup();
    c.flow.passOn({ id: 'd1', text: 'Fill in the order form for Harbor Tile.' });
    c.status('running');
    c.flow.passOn({ id: 'd2', text: 'Continue.' });
    expect(c.goneOn()).toBe(0);
  });
});
