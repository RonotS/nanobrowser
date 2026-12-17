// Progress and read-back on a voice call, in the wording of real calls (Dec 3 and 4, 2026). Client and people names are
// made up: this repository is public.
import { describe, expect, it } from 'vitest';
import type { DisplayEntry, ToolRow } from '@src/ui/protocol';
import { plainSpoken, SPOKEN_LIMIT } from '../live-transcript';
import {
  answerEnd,
  FIRST_PROGRESS_MS,
  isBackchannel,
  isGoOn,
  isNo,
  isPlainStop,
  isPlainYes,
  isStatusRequest,
  isTalkOver,
  isYes,
  MAX_PROGRESS_LINES,
  NEXT_PROGRESS_MS,
  OFFER_REST,
  OPENING_LIMIT,
  outcomeEnd,
  prefixEnd,
  progressDue,
  progressSpeech,
  READ_CHUNK,
  READ_GIVE_UP_MS,
  READ_QUIET_MS,
  readBackRequest,
  readStep,
  runProgress,
  sameWords,
  spokenOpening,
  spokenStep,
  splitSpoken,
} from '../voice-progress';

const AT = '2026-12-04T15:00:00.000Z';
const user = (id: string, text: string): DisplayEntry => ({ kind: 'user', id, text, at: AT });
const step = (tool: string, args: unknown, status: ToolRow['status']): ToolRow => ({
  toolCallId: `${tool}-${status}`,
  tool,
  args,
  status,
});
const reply = (id: string, text: string, tools: ToolRow[] = []): DisplayEntry => ({
  kind: 'assistant',
  id,
  text,
  at: AT,
  tools,
});

describe('a question about the work going on', () => {
  // Dec 3: asked while the main agent worked, never handed over, then glued onto the next request a minute later.
  it('is answered by the panel when it asks only how the work is going', () => {
    expect(isStatusRequest("What's the update on the first one")).toBe(true);
    expect(isStatusRequest('Are you done yet?')).toBe(true);
    expect(isStatusRequest("Um, how's it going?")).toBe(true);
    expect(isStatusRequest('Hello? Is it done?')).toBe(true);
    expect(isStatusRequest('Any updates?')).toBe(true);
    expect(isStatusRequest('Still working on it?')).toBe(true);
  });

  it('may name what was asked for in the work going on', () => {
    expect(isStatusRequest("How's the dialer going?", 'How did the dialer do yesterday?')).toBe(true);
    expect(isStatusRequest("How's the dialer going?")).toBe(false);
  });

  it('is a request for the main agent when it has a subject of its own', () => {
    expect(isStatusRequest('Can you give me an update on Northgate Baths?')).toBe(false);
    expect(isStatusRequest("What's the status of the Harbor Tile ad account?")).toBe(false);
    expect(isStatusRequest('How did the dialer do yesterday?')).toBe(false);
    // Dec 4: a status question followed by a new request in one breath.
    expect(
      isStatusRequest(
        "What's the update on the first one. All right. Let's see here. You said there were eight recorded calls. Can you give me a breakdown",
      ),
    ).toBe(false);
  });
});

describe('a request to hear the answer again', () => {
  // Dec 4 12:34: the voice had said "The rest is in the side panel", and the main agent then wrote a new answer.
  it('reads the part left in the side panel when that is what is asked for', () => {
    expect(
      readBackRequest(
        "Tell me more about what's going on, uh what you mentioned in the side panel. I want you to read it out. Um, I don't wanna read",
      ),
    ).toBe('rest');
    expect(readBackRequest('Read me the rest')).toBe('rest');
    expect(readBackRequest('Can you read the rest of it?')).toBe('rest');
  });

  it('reads it all again on "read it back", "say that again" and the like', () => {
    expect(readBackRequest('Can you read it back to me?')).toBe('all');
    expect(readBackRequest('Read it out loud please')).toBe('all');
    expect(readBackRequest('Say that again?')).toBe('all');
    expect(readBackRequest('Sorry, what did you say?')).toBe('all');
    expect(readBackRequest("I didn't catch that")).toBe('all');
    expect(readBackRequest('Repeat that')).toBe('all');
    expect(readBackRequest('Pardon?')).toBe('all');
  });

  it('goes on with "keep going", which means something only while part of an answer is left', () => {
    expect(readBackRequest('Keep going')).toBe('more');
    expect(readBackRequest('Okay, continue')).toBe('more');
  });

  it("is the main agent's when it asks for another job or a question of its own", () => {
    expect(readBackRequest('Open the onboarding SOP and read it out')).toBeNull();
    // Dec 4 10:08: a question about the answer, not a read-back.
    expect(
      readBackRequest('Sorry, can you tell me again how to try and um navigate to it? You said Harbor, right'),
    ).toBe(null);
    expect(
      readBackRequest('Can you repeat the numbers for Northgate from last week and compare them to this week'),
    ).toBe(null);
    expect(readBackRequest('How did the dialer do yesterday?')).toBeNull();
  });

  it('takes a short yes or no to "Want me to read the rest?"', () => {
    expect(isYes('Yes, read it all out')).toBe(true);
    expect(isYes('Yeah sure')).toBe(true);
    expect(isYes('Go ahead')).toBe(true);
    expect(isYes('No thanks')).toBe(false);
    expect(isYes('Yes, and then open the Creative Lab and make three ads for Northgate')).toBe(false);
    expect(isNo('No thanks')).toBe(true);
    expect(isNo("That's enough")).toBe(true);
    expect(isNo('Yes please')).toBe(false);
  });
});

describe('what the run shows', () => {
  it('names a step in a few words', () => {
    expect(spokenStep(step('command_center_read', { tool: 'dialer_activity' }, 'running'))).toBe('checking the dialer');
    expect(spokenStep(step('command_center_read', { tool: 'get_widget_stats' }, 'running'))).toBe(
      'looking up widget stats',
    );
    expect(spokenStep(step('go_to', { page: 'Accounts' }, 'running'))).toBe('opening the page');
    expect(spokenStep(step('some_new_tool', {}, 'running'))).toBe('');
  });

  it("reads the step on now and the newest note from the run since the person's message", () => {
    const entries = [
      user('u1', 'How was Discord this morning?'),
      reply('a1', 'Old answer about Discord.'),
      user('u2', 'How did the dialer do yesterday?'),
      reply('a2', "I'll check yesterday's calls first, then the bookings. **Next** the campaigns.", [
        step('command_center_read', { tool: 'dialer_activity' }, 'done'),
        step('command_center_read', { tool: 'list_appointments' }, 'running'),
      ]),
    ];
    expect(runProgress(entries)).toEqual({
      step: 'checking the appointments',
      note: { id: 'a2', text: "I'll check yesterday's calls first, then the bookings. Next the campaigns." },
    });
    expect(runProgress([...entries.slice(0, 3)])).toEqual({ step: '', note: null });
  });

  it('says it with no model, short', () => {
    const base = {
      note: null,
      step: '',
      seconds: 10,
      question: null,
      waiting: false,
      waitingText: 'Needs OK.',
      helpers: 0,
    };
    expect(progressSpeech({ ...base, proactive: false, step: 'checking the dialer' })).toBe(
      "I'm checking the dialer now.",
    );
    expect(progressSpeech({ ...base, proactive: false, step: 'checking the dialer', seconds: 95 })).toBe(
      "I'm checking the dialer now. It's been about 2 minutes.",
    );
    expect(progressSpeech({ ...base, proactive: true, note: 'Calls are in; now the bookings.' })).toBe(
      'Still on it. Calls are in; now the bookings.',
    );
    expect(progressSpeech({ ...base, proactive: true })).toBe('Still on it.');
    expect(progressSpeech({ ...base, proactive: false })).toBe('Still working on it.');
    expect(progressSpeech({ ...base, proactive: false, helpers: 2 })).toBe(
      'Still working on it. 2 helpers are working on other jobs too.',
    );
    expect(progressSpeech({ ...base, proactive: false, question: 'Which account?' })).toBe(
      "I'm waiting for your answer: Which account?",
    );
    expect(progressSpeech({ ...base, proactive: false, waiting: true })).toBe('Needs OK.');
  });

  it('speaks up after a quiet spell, less often after that, and only a few times', () => {
    const quiet = { since: 0, toldAt: 0, told: 0, spokeAt: 0, heardAt: 0 };
    expect(progressDue({ ...quiet, now: FIRST_PROGRESS_MS - 1 })).toBe(false);
    expect(progressDue({ ...quiet, now: FIRST_PROGRESS_MS })).toBe(true);
    // Someone spoke 5 s ago: the quiet starts over.
    expect(progressDue({ ...quiet, now: FIRST_PROGRESS_MS, heardAt: FIRST_PROGRESS_MS - 5_000 })).toBe(false);
    expect(progressDue({ ...quiet, told: 1, toldAt: 1_000, now: 1_000 + NEXT_PROGRESS_MS - 1 })).toBe(false);
    expect(progressDue({ ...quiet, told: 1, toldAt: 1_000, now: 1_000 + NEXT_PROGRESS_MS })).toBe(true);
    expect(progressDue({ ...quiet, told: MAX_PROGRESS_LINES, now: 10 * NEXT_PROGRESS_MS })).toBe(false);
  });
});

const LONG = Array.from(
  { length: 30 },
  (_, i) => `Week ${i + 1} at Northgate Baths had ${i + 3} appointments and ${i * 2} leads that never picked up.`,
).join(' ');

describe('reading an answer back', () => {
  it('cuts it into pieces the voice takes, each ending at a sentence, nothing lost', () => {
    const pieces = splitSpoken(LONG);
    expect(pieces.length).toBeGreaterThan(1);
    for (const piece of pieces) {
      expect(piece.text.length).toBeLessThanOrEqual(READ_CHUNK);
      expect(piece.text).toMatch(/\.$/);
    }
    expect(pieces.map(p => p.text).join(' ')).toBe(LONG);
    expect(pieces.at(-1)!.end).toBe(LONG.length);
    expect(LONG.slice(pieces[0].end).startsWith(pieces[1].text)).toBe(true);
  });

  it('gives the next piece once the voice finished the last one, and gives up on one it never started', () => {
    expect(readStep({ now: 10_000, sentAt: 5_000, spokeAt: 9_500 })).toBe('wait');
    expect(readStep({ now: 9_500 + READ_QUIET_MS, sentAt: 5_000, spokeAt: 9_500 })).toBe('next');
    expect(readStep({ now: 5_000 + READ_GIVE_UP_MS - 1, sentAt: 5_000, spokeAt: 1_000 })).toBe('wait');
    expect(readStep({ now: 5_000 + READ_GIVE_UP_MS + 1, sentAt: 5_000, spokeAt: 1_000 })).toBe('give-up');
  });

  it('knows a late hand-over of what it already answered', () => {
    expect(sameWords("What's the update on the first one?", 'whats the update on the first one')).toBe(true);
    expect(sameWords('Yes', 'Yes, read the rest')).toBe(true);
    expect(sameWords('Keep going', 'How did the dialer do?')).toBe(false);
    expect(sameWords('', 'anything')).toBe(false);
  });
});

describe('an answer while it is written', () => {
  it('starts on its first paragraph once that paragraph is finished', () => {
    expect(spokenOpening('Northgate Baths had 12 appointments last week, up from 8.\n\n- Robin booked 7')).toBe(
      'Northgate Baths had 12 appointments last week, up from 8.',
    );
    expect(spokenOpening('**Northgate** is on watch.\n| Week | Booked |')).toBe('Northgate is on watch.');
  });

  it('waits for two finished sentences while the first paragraph is still being written', () => {
    expect(spokenOpening('Northgate Baths had 12 appointments')).toBe('');
    expect(spokenOpening('Northgate had 12 appointments. Next')).toBe('');
    expect(spokenOpening('Northgate had 12 appointments. Robin booked 7. Qu')).toBe(
      'Northgate had 12 appointments. Robin booked 7.',
    );
    // The sentence being written is not said, even with a mark at its end so far.
    expect(spokenOpening('Northgate had 12 appointments. Robin booked 7.')).toBe('');
    expect(spokenOpening('Northgate had 12 appointments. Robin booked 7. Quinn booked 0.')).toBe(
      'Northgate had 12 appointments. Robin booked 7.',
    );
  });

  it('says the rest at the end, then offers what is left instead of pointing at the side panel', () => {
    const opening = spokenOpening(`${LONG.slice(0, LONG.indexOf('Week 3'))}Week`);
    expect(opening).toMatch(/^Week 1 at Northgate/);
    const end = answerEnd(LONG, opening);
    expect(end.speech.startsWith('Week 3')).toBe(true);
    expect(end.speech.endsWith(OFFER_REST)).toBe(true);
    expect(opening.length + 1 + end.speech.length).toBeLessThanOrEqual(SPOKEN_LIMIT);
    expect(end.more).toBe(true);
    expect(LONG.slice(0, end.saidUpTo)).toMatch(/\.$/);
    expect(end.speech).toContain(LONG.slice(opening.length + 1, end.saidUpTo));
  });

  it('says nothing more when the opening was all of it, and all of it when the answer was written again', () => {
    expect(answerEnd('Northgate is fine.', 'Northgate is fine.')).toEqual({
      speech: '',
      saidUpTo: 18,
      more: false,
      from: 18,
    });
    expect(answerEnd('Harbor Tile is fine. Nothing else.', 'Northgate is fine.')).toEqual({
      speech: 'Harbor Tile is fine. Nothing else.',
      saidUpTo: 34,
      more: false,
      from: 0,
    });
    expect(prefixEnd('Northgate — 12 appointments.', 'Northgate, 12 appointments')).toBe(27);
    expect(prefixEnd('Northgate', 'Harbor')).toBe(-1);
  });
});

describe('talking over the voice, and what GPT-Live did not hear', () => {
  it('knows a word or two that only keeps the speaker going', async () => {
    const { isBackchannel } = await import('../voice-progress');
    for (const t of ['Uh huh.', 'Mhm', 'Okay', 'Right.', 'Yeah', 'Got it']) expect(isBackchannel(t)).toBe(true);
    for (const t of ['Wait', 'Hold on, what about Harbor Tile?', 'No', 'Stop']) expect(isBackchannel(t)).toBe(false);
  });

  it('measures stretches of talking from the microphone level, above the room noise', async () => {
    const { TalkMeter, TALK_LEVEL } = await import('../voice-progress');
    const m = new TalkMeter();
    let t = 0;
    const run = (level: number, ms: number) => {
      for (let i = 0; i < ms; i += 100) m.sample(level, (t += 100));
    };
    run(0.01, 2_000);
    expect(m.last()).toBeNull();
    run(0.4, 1_200);
    run(0.01, 300);
    run(0.4, 500);
    // One stretch: the 300 ms pause is inside it.
    expect(m.last()).toEqual({ from: 2_100, to: 4_000, voiced: 1_700 });
    run(0.01, 2_000);
    run(0.4, 300);
    expect(m.last()).toEqual({ from: 6_100, to: 6_300, voiced: 300 });
    // A loud room: a steady level over TALK_LEVEL is its noise, not talking; talking over it still counts.
    const loud = new TalkMeter();
    for (let i = 1; i <= 100; i++) loud.sample(TALK_LEVEL * 1.5, i * 100);
    expect(loud.last()).toBeNull();
    loud.sample(0.8, 10_100);
    expect(loud.last()).toEqual({ from: 10_100, to: 10_100, voiced: 100 });
  });

  it('asks again only after real talking with no words, no voice and no recent ask', async () => {
    const { notHeard, NOT_HEARD_MS, MIN_TALK_MS, NOT_HEARD_EVERY_MS, ECHO_TAIL_MS } = await import('../voice-progress');
    const talk = { from: 100_000, to: 102_000, voiced: 1_600 };
    const base = { now: talk.to + NOT_HEARD_MS, talk, heardAt: 90_000, spokeAt: 95_000, sorryAt: 0 };
    expect(notHeard(base)).toBe(true);
    expect(notHeard({ ...base, now: talk.to + NOT_HEARD_MS - 1 })).toBe(false);
    expect(notHeard({ ...base, heardAt: talk.from + 300 })).toBe(false);
    expect(notHeard({ ...base, spokeAt: talk.to + 1_000 })).toBe(false);
    // The voice's own sound through the microphone: it ends when the voice does.
    expect(notHeard({ ...base, spokeAt: talk.to - ECHO_TAIL_MS + 100 })).toBe(false);
    // The voice stopped for the person, who went on talking, and no word came in (Dec 6 live test).
    expect(notHeard({ ...base, spokeAt: talk.from + 500 })).toBe(true);
    expect(notHeard({ ...base, talk: { ...talk, voiced: MIN_TALK_MS - 100 } })).toBe(false);
    expect(notHeard({ ...base, sorryAt: talk.from + 10 })).toBe(false);
    expect(notHeard({ ...base, sorryAt: base.now - NOT_HEARD_EVERY_MS + 1 })).toBe(false);
    expect(notHeard({ ...base, talk: null })).toBe(false);
  });

  it('says where the part to say starts in the answer', () => {
    const full = 'One. Two. Three.';
    expect(answerEnd(full, '').from).toBe(0);
    expect(answerEnd(full, 'One.').from).toBe(5);
  });
});

// Aaron 2026-12-10: "All right, stop" 43 s into an answer was taken for a yes, so for "uh huh", and the voice read on.
describe('stopping the voice', () => {
  it('does not take a stop that starts like a yes for a yes or for "uh huh"', () => {
    for (const t of ['All right, stop.', 'Okay, stop.', 'Yeah, wait.', 'Okay, hold on.', 'Alright, that is enough.']) {
      expect(isYes(t), t).toBe(false);
      expect(isBackchannel(t), t).toBe(false);
    }
    expect(isYes('All right.')).toBe(true);
    expect(isBackchannel('All right.')).toBe(true);
  });

  it('knows a stop and nothing else from a question that starts with one', () => {
    for (const t of ['Stop.', 'All right, stop.', 'Okay, stop talking please.', 'Stop, never mind.', 'Cancel that.'])
      expect(isPlainStop(t), t).toBe(true);
    for (const t of ['Hold on, what about Harbor Tile?', 'Stop. What about Harbor Tile?', 'Hold on.', 'Wait.'])
      expect(isPlainStop(t), t).toBe(false);
  });

  it('knows talking over the voice from words that keep it going', () => {
    for (const t of ['Uh huh.', 'Okay.', 'Yeah, makes sense.', 'Right, right.', 'Interesting.', 'Thank you.'])
      expect(isTalkOver(t), t).toBe(false);
    for (const t of ['Stop.', 'Wait.', 'No.', 'Which one is approved?', 'Okay so who joined?', 'Hold on.'])
      expect(isTalkOver(t), t).toBe(true);
  });

  it('knows "continue" to a paused run from a message that has more in it', () => {
    for (const t of ['Continue.', 'Okay, go ahead.', 'Yes, keep going.', "I'm done, you can go on now.", 'Resume.'])
      expect(isGoOn(t), t).toBe(true);
    for (const t of ['Continue with Northgate.', "Don't continue.", 'Okay.', 'Wait, go on.', 'Stop.', 'Not done yet.'])
      expect(isGoOn(t), t).toBe(false);
  });

  it('answers the offer only on a yes and nothing more', () => {
    for (const t of ['Yes.', 'Yes please.', 'Sure, go ahead.', 'Okay, read it.', 'Yeah, sounds good.'])
      expect(isPlainYes(t), t).toBe(true);
    for (const t of ['Okay so who joined?', 'Yes, and open the board.', 'All right, stop.'])
      expect(isPlainYes(t), t).toBe(false);
  });
});

// Aaron 2026-12-10: each answer took about a minute to read. Now the outcome, then "Want the details?".
describe('the outcome first', () => {
  const OUTCOME = 'Yes, it happened. Sam held the onboarding call yesterday, and Jordan joined from Harbor Tile.';
  const DETAILS = Array.from(
    { length: 12 },
    (_, i) => `- **Point ${i + 1}:** something about step ${i + 1} of the card.`,
  );
  const MARKDOWN = [OUTCOME, '', '**Details:**', ...DETAILS].join('\n');

  it('ends the outcome at the end of the first paragraph', () => {
    const full = plainSpoken(MARKDOWN);
    expect(full.slice(0, outcomeEnd(MARKDOWN, full))).toBe(OUTCOME);
    const end = answerEnd(full, '', outcomeEnd(MARKDOWN, full));
    expect(end).toEqual({ speech: `${OUTCOME} ${OFFER_REST}`, saidUpTo: OUTCOME.length, more: true, from: 0 });
  });

  it('says a short answer whole, and a lead into a list up to a few sentences', () => {
    const short = `${OUTCOME}\n\n- One more point.`;
    expect(outcomeEnd(short, plainSpoken(short))).toBe(plainSpoken(short).length);
    const lead = `Here's what I found:\n\n${DETAILS.join('\n')}\n${DETAILS.join('\n')}`;
    const full = plainSpoken(lead);
    const end = outcomeEnd(lead, full);
    expect(end).toBeGreaterThan("Here's what I found:".length);
    expect(end).toBeLessThanOrEqual(OPENING_LIMIT);
    expect(full.slice(0, end)).toMatch(/\.$/);
  });

  it('offers only the details when the outcome was said while the answer was written', () => {
    const full = plainSpoken(MARKDOWN);
    expect(answerEnd(full, OUTCOME, outcomeEnd(MARKDOWN, full))).toEqual({
      speech: OFFER_REST,
      saidUpTo: OUTCOME.length + 1,
      more: true,
      from: OUTCOME.length + 1,
    });
  });

  it('reads the details on "the details" and "tell me more", not on one about something else', () => {
    for (const t of ['The details.', 'Sure, give me the details.', 'What are the details?', 'Tell me more.'])
      expect(readBackRequest(t), t).toBe('rest');
    expect(readBackRequest('Give me the details on Northgate.')).toBeNull();
    expect(readBackRequest('Tell me more about Harbor Tile.')).toBeNull();
  });
});
