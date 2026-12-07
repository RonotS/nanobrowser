// What happens on a voice call between the person, GPT-Live and the main agent: what goes to the main agent, what the
// panel answers itself, and what the voice is given to say. No React and no browser: VoiceBar drives it with the call
// and the panel's state, and the tests drive it with a fake voice and fake timers.
//
// The panel answers some things itself, at once (Aaron 2026-12-06, after his calls of Dec 3 and 4): how the work is
// going, from what the run shows; and the last answer read back as it was written, from where the voice stopped. And it
// has the voice start on an answer while the main agent still writes it.
//
// GPT-Live says all of it, in one voice, asked to say each piece as written (`sayEvent` in voice-agent.ts). Such a
// request cuts off what GPT-Live is saying, so the pieces go one at a time: the next once the voice has finished the
// one before (#say, #pump). Aaron 2026-12-06 turned down a second voice reading the exact text (text-to-speech): the
// switch between voices hurt the call.
import type { RunStatus } from '@src/store/types';
import { isStopRequest, plainSpoken } from './live-transcript';
import { isActive } from './state';
import { UTTERANCE_PAUSE_MS } from './voice-agent';
import type { Delegation, Timers } from './voice-agent';
import {
  answerEnd,
  isBackchannel,
  isNo,
  isStatusRequest,
  isYes,
  MAX_READ_CHUNKS,
  NOT_HEARD_SPEECH,
  notHeard,
  OFFER_MORE,
  progressDue,
  progressSpeech,
  READ_IN_FULL_NOTE,
  readBackRequest,
  readStep,
  sameWords,
  spokenOpening,
  splitSpoken,
} from './voice-progress';
import type { RunProgress } from './voice-progress';

const ENDED: ReadonlySet<RunStatus> = new Set(['done', 'failed', 'stopped', 'capped', 'interrupted']);

/** What the voice is given to say when the main agent's work ends. */
export function endSpeech(status: RunStatus, answer: string | null | undefined): string {
  const text = answer?.trim() ?? '';
  if (status === 'done') return text || "It's done.";
  if (status === 'stopped') return 'Stopped.';
  if (status === 'failed') return text ? `That didn't work. ${text}` : "That didn't work.";
  return text || 'It stopped before it finished.';
}

/** Said when the main agent waits for the person to approve or do a step in the side panel. */
export const APPROVAL_SPEECH = 'It needs your OK in the side panel before it goes on.';
/** Told to the voice (not said) when work starts, so it does not make up the answer meanwhile. */
export const WORKING_NOTE =
  'The main agent is working on what the person just asked. Its answer is not in yet: do not guess it, and do not say it is done.';
/** Told to the voice (not said) when the person stops the work. */
export const STOPPED_NOTE = 'The person asked to stop, and the work was stopped.';
/**
 * Told to the voice (not said) before the start of an answer still being written. Without it, in a live run on
 * 2026-12-06, GPT-Live said the opening and the rest, then made up a line about something the opening had named.
 */
export const OPENING_NOTE =
  "Next comes the start of the main agent's answer; it is still writing the rest, which follows. Say exactly the text you are given and add nothing: do not finish, sum up or fill in the answer yourself.";
/**
 * Told to the voice (not said) before a line on how the work is going. Without it GPT-Live sometimes said its own
 * "Still on it, just a sec." instead of the step it was given (live, 2026-12-06).
 */
export const PROGRESS_NOTE =
  'Next is how the work is going right now. Say it to the person as it is written, step and all, and add nothing.';
/** Told to the voice (not said) before the rest of an answer whose start it already said. */
export const REST_NOTE =
  'Next comes the rest of the same answer, which you have started saying. Say it as it is written, and add nothing of your own.';

/** How long "Want me to read the rest?" stays open for a yes. */
export const OFFER_MS = 90_000;
/** How long a sentence the panel answered itself is remembered, so its late hand-over is not answered again. */
const HANDLED_MS = 6_000;
/**
 * How long the panel waits after a finished sentence before answering it itself, so GPT-Live's hand-over of it comes
 * first when there is one (a hand-over comes about 0.6 to 1.6 s after the person stops; a sentence is finished 1 s after).
 */
export const OWN_WAIT_MS = 1_500;
/** The voice has finished what it was saying after this long without a word. */
const VOICE_QUIET_MS = 700;
/** How long a status's card gets to show up before the plain "it needs your OK". */
const APPROVAL_WAIT_MS = 600;

/** The call: what the voice can be told. */
export interface FlowVoice {
  /** Has the voice say this now, as written, on a hand-over or for the call (null). Cuts off what it is saying. */
  say(delegationId: string | null, text: string): void;
  note(delegationId: string | null, text: string): void;
  setBusy(busy: boolean): void;
  /**
   * When the voice and the person last said a word (0: not yet), on the timers' clock; and the last stretch of talking
   * the microphone picked up, words or not (none: not measured).
   */
  activity(): { spokeAt: number; heardAt: number; talk?: { from: number; to: number; voiced: number } | null };
  /** Words up to `endMs` (the call's time) the panel dealt with itself: they are not handed over with the next request. */
  dropHeard(endMs: number): void;
}

/** What the panel shows now, read fresh at every step. */
export interface FlowView {
  status: RunStatus;
  /** A question the main agent asked the person and still waits on. */
  question: { id: string; text: string } | null;
  /** The main agent's latest answer. */
  lastReply: string | null;
  helpersWorking: number;
  /** What the work going on shows; null when nothing runs. */
  progress: RunProgress | null;
  /** The run's answer while it is written. */
  answerStream: { id: string; text: string } | null;
}

export interface FlowActions {
  /** Puts the person's request in the chat. */
  send(text: string): void;
  stopTask(): void;
  /** Answers the main agent's open question; false when it cannot be answered from here. */
  answerQuestion(id: string, text: string): boolean;
  /** Notes a line in the saved call. */
  remember(text: string): void;
}

/** Work passed to the main agent whose end the voice has not been given yet. */
interface CallTask {
  /** The hand-over its answer goes to (the newest, when the person added to it). */
  delegation: string;
  /** The voice was told of a wait for the person. */
  waiting: boolean;
  /** The question the voice was given to ask. */
  asked: string | null;
  stopped: boolean;
  /** When the work started (0: before the call, not known). */
  since: number;
  /** What the person asked for in it, whose words may come back in "how's the dialer going?". */
  asks: string[];
  /** Progress lines said without being asked, and when the last line about progress was said. */
  told: number;
  toldAt: number;
  /** The run's note said last, so it is not said twice. */
  saidNote: string | null;
}

/** Something for the voice to say, as written: given when it has finished what it was saying. */
interface Piece {
  delegation: string | null;
  text: string;
  /** Where it ends in the last answer: once said in full, a read-back of the rest starts there. */
  end?: number;
  /** An offer of more ("Want me to read the rest?"), open for a yes from when it is given. */
  offers?: boolean;
  /** Part of a read-back. */
  read?: boolean;
}

const realTimers: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
};

export class CallFlow {
  #task: CallTask | null = null;
  /** The last answer given to the voice, plain, and how far it was said: a read-back reads it, not the main agent. */
  #lastAnswer: { full: string; saidUpTo: number } | null = null;
  /** When the voice was given "Want me to read the rest?" (or "keep going?"), open for a yes. */
  #offer: number | null = null;
  /** The opening of the answer said while it was still being written. */
  #early: { id: string; said: string } | null = null;
  /** What the voice was given last and is saying (when given), and what waits for it to finish. */
  #current: (Piece & { sentAt: number }) | null = null;
  #queue: Piece[] = [];
  /** When the person last talked over what the panel had the voice say, which dropped the rest of it. */
  #cutAt = 0;
  /** When the panel last asked the person to say something again because nothing was heard. */
  #sorryAt = 0;
  /** The last sentence the panel answered itself, and the last one handed over: neither is answered twice. */
  #handled: { text: string; at: number } | null = null;
  #lastPassOn: { text: string; at: number } | null = null;
  /** The main agent's open question the person already answered, so it is not answered twice. */
  #answered: string | null = null;
  /** The newest hand-over of the call: a helper's result is said on it, since the voice speaks only on a hand-over. */
  #lastDelegation: string | null = null;
  #ownTimer: unknown = null;
  #waitTimer: unknown = null;

  constructor(
    private readonly voice: () => FlowVoice | null,
    private readonly view: () => FlowView,
    private readonly act: FlowActions,
    private readonly timers: Timers = realTimers,
  ) {}

  /** Work passed on is still going: the call shows "thinking" while nobody talks. */
  get working(): boolean {
    return Boolean(this.#task);
  }

  /** GPT-Live handed a request over: the person's own words go to the main agent, unless the panel answers them. */
  passOn(delegation: Delegation): void {
    const voice = this.voice();
    if (!voice) return;
    this.#lastDelegation = delegation.id;
    const text = delegation.text.trim();
    if (!text) {
      this.#say(delegation.id, NOT_HEARD_SPEECH);
      return;
    }
    const now = this.timers.now();
    // A late hand-over of a sentence the panel already answered itself.
    const own = this.#handled;
    if (own && now - own.at < HANDLED_MS && sameWords(own.text, text)) return;
    this.#lastPassOn = { text, at: now };
    // "Stop" while the voice read something out, or just after the person's first word cut it off: about the
    // reading, not work.
    const wasReading = Boolean(this.#current || this.#queue.length || now - this.#cutAt < HANDLED_MS);
    // Something new from the person: what was still to be said of the last thing is not said after it.
    this.#cut(text);
    // With only helpers working, "stop" goes to the main agent, which knows which one is meant.
    if (isStopRequest(text) && (this.#task || !this.view().helpersWorking)) {
      this.#offer = null;
      if (this.#task) {
        this.#stopWork();
        this.#say(delegation.id, 'Stopped.');
      } else this.#say(delegation.id, wasReading ? 'Okay.' : 'Nothing is running right now.');
      return;
    }
    this.timers.clear(this.#ownTimer);
    this.#ownTimer = null;
    if (this.#answerOwn(delegation.id, text, null)) return;
    this.#offer = null;
    // The main agent is waiting on a question it asked: what the person said is its answer.
    if (this.#answerOpen(text)) {
      if (this.#task) this.#task.delegation = delegation.id;
      else this.#begin(delegation.id, text);
      voice.note(delegation.id, WORKING_NOTE);
      voice.setBusy(true);
      return;
    }
    // Something more while work goes on reaches the running conversation like typed words; the answer then goes to
    // this newest hand-over.
    this.#begin(delegation.id, text);
    // Not "Asked the browser: ", as calls wrote before 2026-12-02: Command Center's learning takes a chat line with
    // that note for Bash AI's own words, and these are the person's.
    this.act.remember(`Passed on: ${text}`);
    this.act.send(text);
    voice.note(delegation.id, WORKING_NOTE);
    voice.setBusy(true);
  }

  /**
   * Something the person finished saying (`endMs`: when, in the call's time). GPT-Live answers "stop" by itself without
   * handing it over, so the panel stops the work here; it does not hand over "what's the status?" while work goes on
   * either (checked live 2026-12-06), so the panel answers that here, and a read-back; and an answer to the main
   * agent's question that GPT-Live did not hand over still reaches it. What the panel dealt with is dropped from the
   * transcript, so it is not glued onto the next request (Dec 4: "What's the update on the first one" went to the main
   * agent a minute later, in front of the next request).
   */
  heard(text: string, endMs: number): void {
    const saidAt = this.timers.now() - UTTERANCE_PAUSE_MS;
    // Whether the voice had gone quiet by now, and when it last spoke: what it says after this is its own answer.
    const spokeAt = this.voice()?.activity().spokeAt ?? 0;
    const voiceBefore = { spokeAt, quiet: this.timers.now() - spokeAt >= VOICE_QUIET_MS };
    // Talking over what the voice was given cut it off (GPT-Live stops when talked over): the rest of it is not said
    // after, but "okay", "yes" or "uh huh" while listening do not stop it.
    const current = this.#current;
    if (current && saidAt > current.sentAt + 300 && !isBackchannel(text)) {
      this.#cut(text);
      this.#cutAt = this.timers.now();
    }
    if (isStopRequest(text)) this.#offer = null;
    if (this.#task && !this.#task.stopped && isStopRequest(text)) {
      this.#stopWork();
      this.voice()?.dropHeard(endMs);
      return;
    }
    const { question: open, status } = this.view();
    const openUnanswered = Boolean(open && this.#answered !== open.id);
    // GPT-Live does not hand "what's the status?" over while work goes on: answered with no wait (a late hand-over of
    // it is known by its words and dropped).
    const progress =
      isActive(status) && !this.#task?.stopped && isStatusRequest(text, this.#task?.asks.join(' ') ?? '');
    const mine = progress || readBackRequest(text) !== null || (this.#offer !== null && (isYes(text) || isNo(text)));
    if (!openUnanswered && !mine) return;
    this.timers.clear(this.#ownTimer);
    this.#ownTimer = this.timers.set(
      () => {
        this.#ownTimer = null;
        // GPT-Live handed it over after all: passOn dealt with it.
        const passed = this.#lastPassOn;
        if (passed && passed.at >= saidAt - 500 && sameWords(passed.text, text)) return;
        if (this.#answerOwn(this.#task?.delegation ?? this.#lastDelegation, text, voiceBefore)) {
          this.voice()?.dropHeard(endMs);
          return;
        }
        if (this.#answerOpen(text)) this.voice()?.dropHeard(endMs);
      },
      progress ? 0 : OWN_WAIT_MS,
    );
  }

  /**
   * The run's status or its open question changed: ask the question aloud, say when it waits for the person, and say
   * the answer when it ends.
   */
  onStatus(): void {
    const pending = this.#task;
    const voice = this.voice();
    this.timers.clear(this.#waitTimer);
    this.#waitTimer = null;
    if (!pending || !voice) return;
    const { status, question } = this.view();
    if (status === 'awaiting_user') {
      voice.setBusy(false);
      if (question && pending.asked !== question.id) {
        pending.asked = question.id;
        pending.waiting = true;
        this.#answered = null;
        this.#say(pending.delegation, question.text);
      } else if (!question && !pending.waiting) {
        // The status can arrive just before its card: a question gets a moment to show before the plain notice.
        this.#waitTimer = this.timers.set(() => {
          if (this.#task !== pending || pending.waiting || this.voice() !== voice) return;
          pending.waiting = true;
          this.#say(pending.delegation, APPROVAL_SPEECH);
        }, APPROVAL_WAIT_MS);
      }
    } else if (status === 'running') {
      pending.waiting = false;
      voice.setBusy(true);
    } else if (ENDED.has(status)) {
      this.#task = null;
      voice.setBusy(false);
      this.act.remember(status === 'done' ? 'The work finished.' : `The work ended (${status}).`);
      if (pending.stopped) return;
      // The rest of the answer after the opening said while it was written, up to what a voice turn takes; then the
      // voice offers the rest, which the panel reads from this answer if the person wants it.
      const early = status === 'done' ? this.#early : null;
      this.#early = null;
      const reply = this.view().lastReply;
      const text = endSpeech(status, reply);
      if (status !== 'stopped' && reply?.trim()) this.#sayAnswer(pending.delegation, text, early?.said ?? '');
      else this.#say(pending.delegation, text);
    }
  }

  /**
   * The answer as it is written: once its first paragraph (or first sentences) is there, the voice starts on it, and
   * the rest follows when the work ends. Before (Dec 4), nothing was said until the whole answer was written.
   */
  onAnswerStream(): void {
    const stream = this.view().answerStream;
    const pending = this.#task;
    const voice = this.voice();
    if (!stream || !pending || pending.stopped || !voice || this.#early?.id === stream.id) return;
    const opening = spokenOpening(stream.text);
    if (!opening) return;
    this.#early = { id: stream.id, said: opening };
    this.#offer = null;
    voice.note(pending.delegation, OPENING_NOTE);
    this.#say(pending.delegation, opening);
  }

  /** A helper's result (or its question) came in during the call: it is said on the call's newest hand-over. */
  onHelperNews(text: string): void {
    const delegation = this.#task?.delegation ?? this.#lastDelegation;
    if (!this.voice() || !delegation) return;
    this.act.remember(`Helper: ${text}`);
    this.#sayAnswer(delegation, text);
  }

  /**
   * Called every half second while the call is live: the next thing to say once the voice finished the last one, a
   * "didn't catch that" when the person talked and GPT-Live heard none of it, and a few words on how the work is going
   * when nobody has said anything for a while.
   */
  tick(): void {
    const voice = this.voice();
    if (!voice) return;
    const now = this.timers.now();
    const { spokeAt, heardAt, talk } = voice.activity();
    const current = this.#current;
    if (current) {
      const step = readStep({ now, sentAt: current.sentAt, spokeAt });
      if (step === 'wait') return;
      this.#current = null;
      if (step === 'next') this.#said(current);
      // Not said at all: the rest of a read-back is dropped, anything else still said.
      else this.#queue = current.read ? this.#queue.filter(p => !p.read) : this.#queue;
      this.#pump();
      if (this.#current) return;
    }
    // The person talked and GPT-Live heard none of it: asked again, instead of a silence nobody explains.
    if (notHeard({ now, talk: talk ?? null, heardAt, spokeAt, sorryAt: this.#sorryAt })) {
      this.#sorryAt = now;
      this.act.remember('Heard talking but no words: asked the person to say it again.');
      this.#say(this.#task?.delegation ?? this.#lastDelegation, NOT_HEARD_SPEECH);
      return;
    }
    const pending = this.#task;
    const view = this.view();
    if (!pending || pending.stopped || view.status !== 'running' || view.answerStream?.text) return;
    const due = progressDue({
      now,
      since: pending.since,
      toldAt: pending.toldAt,
      told: pending.told,
      spokeAt,
      heardAt,
    });
    if (!due) return;
    pending.told += 1;
    const speech = this.#progressNow(true);
    this.#sayLine(pending.delegation, speech);
    voice.note(pending.delegation, WORKING_NOTE);
    this.act.remember(`Progress: ${speech}`);
  }

  /** The call ended: nothing carries over to the next one. */
  reset(): void {
    this.#hush();
    this.#cutAt = 0;
    this.#sorryAt = 0;
    this.timers.clear(this.#ownTimer);
    this.timers.clear(this.#waitTimer);
    this.#ownTimer = null;
    this.#waitTimer = null;
    this.#task = null;
    this.#answered = null;
    this.#lastDelegation = null;
    this.#lastAnswer = null;
    this.#offer = null;
    this.#early = null;
    this.#handled = null;
    this.#lastPassOn = null;
  }

  /** Stops the main agent's work because the person said so. */
  #stopWork(): void {
    const pending = this.#task;
    if (!pending || pending.stopped) return;
    pending.stopped = true;
    this.#hush();
    this.act.stopTask();
    this.act.remember('Stopped by the person.');
    this.voice()?.note(pending.delegation, STOPPED_NOTE);
  }

  /** Answers the main agent's open question with what the person said. */
  #answerOpen(text: string): boolean {
    const open = this.view().question;
    if (!open || this.#answered === open.id) return false;
    if (!this.act.answerQuestion(open.id, text)) return false;
    this.#answered = open.id;
    this.act.remember(`Passed on as the answer: ${text}`);
    return true;
  }

  /** Work starts on a hand-over, or work going on takes one more: its answer then goes to this newest hand-over. */
  #begin(delegation: string, text: string): void {
    const prev = this.#task;
    const at = this.timers.now();
    this.#early = null;
    this.#task =
      prev && !prev.stopped
        ? {
            ...prev,
            delegation,
            waiting: false,
            asked: null,
            asks: [...prev.asks, text].slice(-4),
            told: 0,
            toldAt: at,
          }
        : {
            delegation,
            waiting: false,
            asked: null,
            stopped: false,
            since: at,
            asks: [text],
            told: 0,
            toldAt: at,
            saidNote: null,
          };
  }

  /** How the work is going, in a few words made from what the run shows: no model, so it is said at once. */
  #progressNow(proactive: boolean): string {
    const pending = this.#task;
    const view = this.view();
    const shown = view.progress ?? { step: '', note: null };
    const note = shown.note && shown.note.id !== pending?.saidNote ? shown.note : null;
    const now = this.timers.now();
    if (pending) {
      if (note) pending.saidNote = note.id;
      pending.toldAt = now;
    }
    return progressSpeech({
      proactive,
      note: note?.text ?? null,
      step: shown.step,
      seconds: pending?.since ? (now - pending.since) / 1_000 : 0,
      question: view.question?.text ?? null,
      waiting: view.status === 'awaiting_user' && !view.question,
      waitingText: APPROVAL_SPEECH,
      helpers: view.helpersWorking,
    });
  }

  /**
   * Has an answer said (the main agent's or a helper's), kept for a read-back, with an offer of the rest when it is
   * longer than one voice turn.
   */
  #sayAnswer(delegation: string, text: string, saidEarly = ''): void {
    const voice = this.voice();
    if (!voice) return;
    const full = plainSpoken(text);
    const end = answerEnd(full, saidEarly);
    // How far it was said moves on once the voice has said it, so a read-back of the rest starts where the voice was
    // cut off, if it was.
    this.#lastAnswer = { full, saidUpTo: end.speech ? end.from : end.saidUpTo };
    this.#offer = null;
    if (!end.speech) return;
    if (saidEarly) voice.note(delegation, REST_NOTE);
    // The offer stays at the end of the answer. Given on its own (tried live 2026-12-06), GPT-Live asked it early, then
    // said from memory what it had skipped of the answer and dropped the rest it was given.
    this.#say(delegation, end.speech, { end: end.saidUpTo, offers: end.more });
  }

  /** A line the panel makes itself (how the work is going), said as written. */
  #sayLine(delegation: string, text: string): void {
    this.voice()?.note(delegation, PROGRESS_NOTE);
    this.#say(delegation, text);
  }

  /** Has the voice say a piece as written: now, or once it has finished what it was given before. */
  #say(delegation: string | null, text: string, more: Omit<Piece, 'delegation' | 'text'> = {}): void {
    if (!text.trim()) return;
    this.#queue.push({ delegation, text, ...more });
    this.#pump();
  }

  /** Gives the voice the next piece when it is not saying one. */
  #pump(): void {
    const voice = this.voice();
    if (this.#current || !voice) return;
    const next = this.#queue.shift();
    if (!next) return;
    const now = this.timers.now();
    this.#current = { ...next, sentAt: now };
    if (next.offers) this.#offer = now;
    voice.say(next.delegation, next.text);
  }

  /** A piece was said in full: a read-back of the rest starts after it. */
  #said(piece: Piece): void {
    const answer = this.#lastAnswer;
    if (answer && piece.end !== undefined) answer.saidUpTo = Math.max(answer.saidUpTo, piece.end);
  }

  /**
   * The person said something over what the voice was given: the rest is not said. An answer to the offer at its end
   * ("yes, read the rest") means it was heard to the end, so a read-back of the rest starts after it.
   */
  #cut(text: string): void {
    const current = this.#current;
    if (current?.offers && (isYes(text) || isNo(text) || readBackRequest(text) !== null)) this.#said(current);
    this.#hush();
  }

  /** Nothing more of what was given is said. */
  #hush(): void {
    this.#current = null;
    this.#queue = [];
  }

  /** A read-back is going on or waiting to be said. */
  #reading(): boolean {
    return Boolean(this.#current?.read || this.#queue.some(p => p.read));
  }

  /** Reads the last answer to the person as it was written: all of it, or from where the voice stopped. */
  #readBack(delegation: string, from: 'all' | 'rest'): void {
    const answer = this.#lastAnswer;
    if (!this.voice() || !answer) return;
    // Asked for the rest while the offer of it is being said: it was heard.
    if (from === 'rest' && this.#current?.offers) this.#said(this.#current);
    let base = from === 'rest' ? answer.saidUpTo : 0;
    while (base < answer.full.length && /\s/.test(answer.full[base])) base++;
    if (from === 'all') answer.saidUpTo = 0;
    const pieces = splitSpoken(answer.full.slice(base));
    this.#offer = null;
    this.#hush();
    if (!pieces.length) {
      this.#say(delegation, 'That was all of it.');
      return;
    }
    this.voice()?.note(delegation, READ_IN_FULL_NOTE);
    for (const p of pieces.slice(0, MAX_READ_CHUNKS)) this.#say(delegation, p.text, { end: base + p.end, read: true });
    if (pieces.length > MAX_READ_CHUNKS) this.#say(delegation, OFFER_MORE, { offers: true, read: true });
    this.act.remember(from === 'all' ? 'Read the last answer back.' : 'Read the rest of the last answer.');
  }

  /** What the panel answers itself, at once, instead of the main agent. True when it did. */
  #answerOwn(
    delegation: string | null,
    text: string,
    voiceBefore: { spokeAt: number; quiet: boolean } | null,
  ): boolean {
    const voice = this.voice();
    if (!voice || !delegation) return false;
    const pending = this.#task;
    const { status, question: open, lastReply } = this.view();
    const now = this.timers.now();
    const done = () => {
      this.#handled = { text, at: now };
      return true;
    };
    if (isActive(status) && !pending?.stopped && isStatusRequest(text, pending?.asks.join(' ') ?? '')) {
      // Work typed before the call, asked about on it: its end is said too (how long it has gone is not known).
      if (!pending) {
        this.#begin(delegation, '');
        if (this.#task) this.#task.since = 0;
      }
      const speech = this.#progressNow(false);
      this.#sayLine(delegation, speech);
      this.act.remember(`Progress: ${speech}`);
      return done();
    }
    const kind = readBackRequest(text);
    // Already reading: "yes … read the rest" heard in two pieces is one request, not two (live, 2026-12-06).
    if (this.#reading() && (kind === 'rest' || kind === 'more' || isYes(text))) return done();
    if (!this.#lastAnswer && kind && lastReply?.trim())
      this.#lastAnswer = { full: plainSpoken(lastReply), saidUpTo: 0 };
    const answer = this.#lastAnswer;
    const left = Boolean(answer && answer.saidUpTo < answer.full.length);
    const offered = this.#offer !== null && now - this.#offer < OFFER_MS && left && !open;
    if (offered && (isYes(text) || kind === 'rest' || kind === 'more')) {
      this.#readBack(delegation, 'rest');
      return done();
    }
    if (offered && isNo(text)) {
      this.#offer = null;
      this.#say(delegation, 'Okay.');
      return done();
    }
    if (!kind) return false;
    // "Say that again" while the main agent waits on a question: the question.
    if (kind === 'all' && open) {
      this.#say(delegation, open.text);
      return done();
    }
    if (!answer) return false;
    // Heard but not handed over: when the voice had gone quiet and then spoke again, it answered by itself (GPT-Live
    // says its own words again when it keeps the request), and the answer is not read a second time. A voice still
    // talking when the request was heard was finishing what it said before (live, 2026-12-06: then nothing was read).
    if (voiceBefore?.quiet && kind === 'all' && voice.activity().spokeAt > voiceBefore.spokeAt) return false;
    if (kind === 'all') this.#readBack(delegation, 'all');
    else if (left) this.#readBack(delegation, 'rest');
    // "Keep going" with nothing left of the answer is about the work: the main agent's.
    else if (kind === 'more') return false;
    else this.#readBack(delegation, 'all');
    return done();
  }
}
