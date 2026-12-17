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
//
// The person can stop the voice (Aaron 2026-12-10: "I could not interrupt it"): "stop" over what it reads stops it at
// once and gets "Okay.", talking over it stops it so GPT-Live hears them out, and so does the Stop talking button. The
// panel turns the voice off itself (`stopSpeaking`, voice-playback.ts): GPT-Live alone yielded late or not at all.
import type { RunStatus } from '@src/store/types';
import { isStopRequest, plainSpoken } from './live-transcript';
import { isActive } from './state';
import { UTTERANCE_PAUSE_MS } from './voice-agent';
import type { Delegation, StopWhy, Timers } from './voice-agent';
import {
  answerEnd,
  isBackchannel,
  isNo,
  isPlainStop,
  isPlainYes,
  isStatusRequest,
  isTalkOver,
  MAX_READ_CHUNKS,
  NOT_HEARD_SPEECH,
  notHeard,
  OFFER_MORE,
  outcomeEnd,
  progressDue,
  progressSpeech,
  READ_IN_FULL_NOTE,
  isGoOn,
  readBackRequest,
  readStep,
  sameWords,
  spokenOpening,
  splitSpoken,
} from './voice-progress';
import type { RunProgress } from './voice-progress';

const ENDED: ReadonlySet<RunStatus> = new Set(['done', 'failed', 'stopped', 'capped', 'interrupted']);

function wordCount(text: string): number {
  return (text.toLowerCase().match(/[a-z0-9']+/g) ?? []).length;
}

function looseText(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]/g, '');
}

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
/** Said when the run paused because the person used the page it works in. */
export const PAUSED_SPEECH = "I've paused while you use the page. Say continue when you want me to go on.";
/** Told to the voice (not said) when work starts, so it does not make up the answer meanwhile. */
export const WORKING_NOTE =
  'The main agent is working on what the person just asked. Its answer is not in yet: do not guess it, and do not say it is done.';
/** Told to the voice (not said) when an instant command was done: the person sees it on the page. */
export const INSTANT_NOTE =
  'That is done already, in the page the person is looking at. It needs no answer: say nothing more about it.';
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
/** The reply to a stop ("Okay.") is said once the voice has been quiet this long, so it is not lost behind the rest. */
const REPLY_QUIET_MS = 900;
/** A reply to a stop not said by then is dropped: it would answer nothing any more. */
const REPLY_GIVE_UP_MS = 20_000;
/** The person's words come about 2 s after they speak: "stop" this soon after a piece ended is about that piece. */
const READ_TAIL_MS = 3_000;
/** Talking over a piece this long holds the next piece back until what was said is known (or TALK_SETTLE_MS passed). */
const TALK_OVER_MS = 300;
const TALK_SETTLE_MS = 2_500;
/** The person's talking over the voice's sound counts for this long (their words come about 2 to 3 s late). */
const OVER_VOICE_MS = 5_000;
/**
 * A piece whose last words the voice has not said is finished after this long quiet anyway. GPT-Live often says "Sure."
 * first, then pauses up to about 5 s before reading what it was given (live, Dec 10): a pause of 0.9 s is not the end.
 */
const UNFINISHED_QUIET_MS = 6_000;
/** Words that ask the voice to give way at once, though they do not stop work: the person wants to say something. */
const WAIT_CUE =
  /^(?:(?:um|uh|oh|okay|ok|so|hey)\s)*(wait|hang on|hold on|one sec(?:ond)?|pause|quiet|shush|shut up|be quiet|excuse me|sorry|actually)\b/;
/** A sentence that is still being heard is talking over the voice from this many words on (a word or two may be "uh huh"). */
const TALK_OVER_WORDS = 3;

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
  activity(): {
    spokeAt: number;
    heardAt: number;
    talk?: { from: number; to: number; voiced: number; over?: boolean } | null;
  };
  /**
   * What the voice said since `at` (its transcript): a piece is finished once its last words are in it. Optional: without
   * it, a piece is finished once the voice has been quiet a moment after speaking.
   */
  spokenSince?(at: number): string;
  /** Words up to `endMs` (the call's time) the panel dealt with itself: they are not handed over with the next request. */
  dropHeard(endMs: number): void;
  /**
   * Stops what the voice is saying: from now on it is not heard, and GPT-Live is told to stop (`LiveCall.stopSpeaking`).
   * Optional: the live tests' harnesses have no sound to turn off.
   */
  stopSpeaking?(why: StopWhy): void;
}

/** What the panel shows now, read fresh at every step. */
export interface FlowView {
  status: RunStatus;
  /** A question the main agent asked the person and still waits on. */
  question: { id: string; text: string } | null;
  /** The run paused because the person used the page it works in. */
  paused?: boolean;
  /** The main agent's latest answer. */
  lastReply: string | null;
  helpersWorking: number;
  /** What the work going on shows; null when nothing runs. */
  progress: RunProgress | null;
  /** The run's answer while it is written. */
  answerStream: { id: string; text: string } | null;
}

/** What came of an instant command: `handled: false` leaves it to the main agent; `say` when there was nothing to do. */
export interface InstantAnswer {
  handled: boolean;
  say?: string;
}

export interface FlowActions {
  /** Puts the person's request in the chat. */
  send(text: string): void;
  /**
   * Does "scroll down", "go back", "next tab" and the like at once, with no model (src/store/instant-command.ts).
   * Null when the words are anything else. While the main agent works it does nothing and leaves them to it
   * (`handled: false`). Optional: without it every request goes to the main agent.
   */
  instant?(text: string): Promise<InstantAnswer> | null;
  stopTask(): void;
  /** Answers the main agent's open question; false when it cannot be answered from here. */
  answerQuestion(id: string, text: string): boolean;
  /** Lets a run go on that paused because the person used the page. */
  goOn?(): void;
  /** Notes a line in the saved call. */
  remember(text: string): void;
}

/** Work passed to the main agent whose end the voice has not been given yet. */
interface CallTask {
  /** The hand-over its answer goes to (the newest, when the person added to it); null when there was none. */
  delegation: string | null;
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
  /** The last instant command, and whether it was done as it was heard or as it was handed over. */
  #instantDone: { text: string; how: 'heard' | 'handed'; at: number } | null = null;
  /** The main agent's open question the person already answered, so it is not answered twice. */
  #answered: string | null = null;
  /** The newest hand-over of the call: a helper's result is said on it, since the voice speaks only on a hand-over. */
  #lastDelegation: string | null = null;
  /** The panel's last stop of the voice: when, why, and the reply still to say once it is quiet, on which hand-over. */
  #stopped: { at: number; why: StopWhy; reply: string | null; delegation: string | null } | null = null;
  /** The person's line (as it grows) the voice was stopped for, and why, so it is not stopped again for it. */
  #stoppedLine: { id: string; why: StopWhy } | null = null;
  /** When the voice last finished a piece the panel gave it, and when that piece was given. */
  #pieceDoneAt = 0;
  #pieceSentAt = 0;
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
    if (this.#instantTwin(text, 'handed', now)) {
      // Left to the main agent meanwhile: its answer goes to this hand-over.
      if (this.#task) this.#task.delegation = delegation.id;
      else voice.note(delegation.id, INSTANT_NOTE);
      return;
    }
    this.#lastPassOn = { text, at: now };
    // "Stop" while the voice read something out, or just after the person's first word cut it off: about the
    // reading, not work.
    const wasReading = Boolean(this.#current || this.#queue.length || now - this.#cutAt < HANDLED_MS);
    // Something new from the person: what was still to be said of the last thing is not said after it.
    this.#cut(text);
    // With only helpers working, "stop" goes to the main agent, which knows which one is meant.
    if (isStopRequest(text) && (this.#task || !this.view().helpersWorking)) {
      this.#offer = null;
      const recent = this.#stopped;
      const plain = isPlainStop(text);
      if (plain && recent?.why === 'stop' && now - recent.at < HANDLED_MS) {
        // Stopped already as it was heard: its "Okay." (not said yet) goes on this hand-over.
        if (recent.reply) recent.delegation = delegation.id;
        return;
      }
      if (this.#task || plain || !wasReading) {
        if (wasReading) this.#stopAsked(delegation.id);
        else if (this.#task) {
          this.#stopWork();
          this.#say(delegation.id, 'Stopped.');
        } else this.#say(delegation.id, 'Nothing is running right now.');
        return;
      }
      // "Hold on, what about Harbor Tile?" over a reading, with no work going: a question, not a stop.
    }
    this.timers.clear(this.#ownTimer);
    this.#ownTimer = null;
    if (this.#goOn(delegation.id, text)) return;
    if (this.#instant(delegation.id, text, 'handed')) return;
    this.#forAgent(delegation.id, text);
  }

  /**
   * "Scroll down", "go back", "next tab": done at once, with no model (FlowActions.instant). True when it is one. It is
   * done when the person has said it (`heard`): GPT-Live says "On it." and does not hand it over (live, 2026-12-15: 0 of
   * 5). When it does hand it over too, the second of the two does nothing.
   */
  #instant(delegation: string | null, text: string, how: 'heard' | 'handed'): boolean {
    const now = this.timers.now();
    if (this.#instantTwin(text, how, now)) return true;
    // An answer to the main agent's question, or to the voice's own offer ("Want the details?"), is not a command.
    const { question } = this.view();
    if (question && this.#answered !== question.id) return false;
    if (this.#offer !== null && (isPlainYes(text) || isNo(text) || readBackRequest(text) !== null)) return false;
    const answer = this.act.instant?.(text);
    if (!answer) return false;
    this.#instantDone = { text, how, at: now };
    void answer.then(ended => this.#instantEnded(delegation, text, ended));
    return true;
  }

  /** Whether the same words were just done the other way: handed over after they were heard, or before. */
  #instantTwin(text: string, how: 'heard' | 'handed', now: number): boolean {
    const done = this.#instantDone;
    if (!done || done.how === how || now - done.at > HANDLED_MS || looseText(done.text) !== looseText(text))
      return false;
    this.#instantDone = null;
    return true;
  }

  /**
   * "Continue" to a run that paused because the person used the page: it goes on, with no message in the chat. GPT-Live
   * may answer it by itself, as it does "stop", so it is done when it is heard or handed over, whichever is first.
   */
  #goOn(delegation: string | null, text: string): boolean {
    if (!this.view().paused || !this.act.goOn || !isGoOn(text)) return false;
    this.#handled = { text, at: this.timers.now() };
    if (delegation && this.#task) this.#task.delegation = delegation;
    this.act.goOn();
    this.act.remember(`Told to go on: ${text}`);
    this.voice()?.note(delegation ?? this.#task?.delegation ?? this.#lastDelegation, WORKING_NOTE);
    return true;
  }

  /** An instant command was done, had nothing to do, or is the main agent's after all. */
  #instantEnded(delegation: string | null, text: string, answer: InstantAnswer): void {
    const voice = this.voice();
    if (!voice) return;
    if (!answer.handled) {
      this.#forAgent(delegation, text);
      return;
    }
    this.act.remember(`Done at once: ${text}`);
    if (answer.say) this.#say(delegation, answer.say);
    else voice.note(delegation, INSTANT_NOTE);
  }

  /** What the panel does not answer itself goes to the main agent: as its question's answer, or as a request. */
  #forAgent(delegation: string | null, text: string): void {
    const voice = this.voice();
    if (!voice) return;
    if (this.#answerOwn(delegation, text, null)) return;
    this.#offer = null;
    // The main agent is waiting on a question it asked: what the person said is its answer.
    if (this.#answerOpen(text)) {
      if (this.#task) this.#task.delegation = delegation;
      else this.#begin(delegation, text);
      voice.note(delegation, WORKING_NOTE);
      voice.setBusy(true);
      return;
    }
    // Something more while work goes on reaches the running conversation like typed words; the answer then goes to
    // this newest hand-over.
    this.#begin(delegation, text);
    // Not "Asked the browser: ", as calls wrote before 2026-12-02: Command Center's learning takes a chat line with
    // that note for Bash AI's own words, and these are the person's.
    this.act.remember(`Passed on: ${text}`);
    this.act.send(text);
    voice.note(delegation, WORKING_NOTE);
    voice.setBusy(true);
  }

  /**
   * The person's words as they are heard, before they finish: the line grows as GPT-Live writes it down, about 2 s
   * behind them. While the voice reads what the panel gave it, "stop" stops it at once, and the work if it runs, with
   * "Okay." (or "Stopped.") once it is quiet; and talking over it (more than "uh huh") stops it with no reply, for
   * GPT-Live to hear the person out. Before (Dec 10), nothing here stopped the voice: "All right, stop" over an answer
   * was taken for "uh huh", and the voice read on. GPT-Live's own few words ("Let me check.") are left to it.
   */
  hearing(text: string, lineId = ''): void {
    if (!this.voice() || !text.trim()) return;
    const decided = lineId && this.#stoppedLine?.id === lineId ? this.#stoppedLine.why : null;
    const plain = isPlainStop(text);
    if (decided === 'stop') {
      // The sentence went on past the stop ("Stop. What about Harbor Tile?"): no "Okay.", the voice waits for them.
      const stopped = this.#stopped;
      if (!plain && stopped?.why === 'stop') {
        this.#stoppedLine = { id: lineId, why: 'over' };
        stopped.why = 'over';
        stopped.reply = null;
        this.voice()?.stopSpeaking?.('over');
      }
      return;
    }
    const current = this.#current;
    // An answer to the offer at its end ("yes", "the details"), while it is said or after: heard() deals with it.
    const offerOpen = Boolean(current?.offers || this.#offer !== null);
    if (offerOpen && (isPlainYes(text) || isNo(text) || readBackRequest(text) !== null)) return;
    if (plain) {
      if (!this.#busyReading() && !this.#overVoice()) return;
      this.#stoppedLine = { id: lineId, why: 'stop' };
      this.#stopAsked(null);
      return;
    }
    const readingNow = this.#busyReading() && this.#talkedSince(current?.sentAt ?? this.#pieceSentAt);
    if (decided || !(readingNow || this.#overVoice())) return;
    // The voice's own words coming back through the microphone, if they were heard as the person's.
    if (current && wordCount(text) >= 4 && looseText(current.text).includes(looseText(text))) return;
    const said = text
      .toLowerCase()
      .replace(/[’‘]/g, "'")
      .replace(/[^a-z0-9'\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (WAIT_CUE.test(said) || (wordCount(text) >= TALK_OVER_WORDS && isTalkOver(text))) {
      this.#stoppedLine = { id: lineId, why: 'over' };
      this.#talkedOver();
    }
  }

  /** The Stop talking button: the voice stops now, with no reply. Work going on goes on, and its answer is said. */
  stopTalking(): void {
    if (!this.voice()) return;
    this.#stopReading('stop', null, null);
    this.act.remember('Stop talking pressed: the voice stopped.');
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
    // Talking over what the voice was given stops it (GPT-Live stops when talked over, late; the panel turns it off at
    // once): the rest of it is not said after, but "okay", "yes" or "uh huh" while listening do not stop it.
    const current = this.#current;
    const plainStop = isPlainStop(text);
    const overReading = Boolean(current && saidAt > current.sentAt + 300 && this.#talkedSince(current.sentAt));
    // Stopped for it already while it was heard (hearing): stopping again now would cut off GPT-Live's answer to it
    // (live, Dec 10: "None of the scripts are approved yet." was cut half a second in).
    const lastStop = this.#stopped;
    const stoppedForIt = Boolean(
      lastStop && this.timers.now() - lastStop.at < HANDLED_MS && (!current || current.sentAt <= lastStop.at),
    );
    if (!plainStop && !stoppedForIt && (overReading || this.#overVoice())) {
      const offerOpen = Boolean(current?.offers || this.#offer !== null);
      if (offerOpen && (isPlainYes(text) || isNo(text) || readBackRequest(text) !== null)) {
        if (current && !isBackchannel(text)) {
          this.#cut(text);
          this.#cutAt = this.timers.now();
        }
      } else if (isTalkOver(text)) this.#talkedOver();
    }
    if (isStopRequest(text)) this.#offer = null;
    if (plainStop) {
      const recent = this.#stopped;
      const now = this.timers.now();
      // Stopped already while it was heard (hearing): only its words are dropped, so they are not handed over later.
      if (recent?.why === 'stop' && now - recent.at < HANDLED_MS) {
        this.voice()?.dropHeard(endMs);
        return;
      }
      // "Stop" while the voice read something, or had just been talked over: about the voice.
      if (this.#busyReading() || this.#overVoice() || (recent && now - recent.at < HANDLED_MS)) {
        this.#stopAsked(null);
        this.voice()?.dropHeard(endMs);
        return;
      }
    }
    if (this.#task && !this.#task.stopped && isStopRequest(text)) {
      this.#stopWork();
      this.voice()?.dropHeard(endMs);
      return;
    }
    if (this.#goOn(null, text) || this.#instant(this.#lastDelegation, text, 'heard')) {
      this.voice()?.dropHeard(endMs);
      return;
    }
    const { question: open, status } = this.view();
    const openUnanswered = Boolean(open && this.#answered !== open.id);
    // GPT-Live does not hand "what's the status?" over while work goes on: answered with no wait (a late hand-over of
    // it is known by its words and dropped).
    const progress =
      isActive(status) && !this.#task?.stopped && isStatusRequest(text, this.#task?.asks.join(' ') ?? '');
    const mine =
      progress || readBackRequest(text) !== null || (this.#offer !== null && (isPlainYes(text) || isNo(text)));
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
          this.#say(pending.delegation, this.view().paused ? PAUSED_SPEECH : APPROVAL_SPEECH);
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
      // The person talked over it just now, and GPT-Live may have gone quiet for them: what they said decides what
      // comes next (hearing, heard), not the queue.
      const talkedOver =
        talk && talk.to > current.sentAt && talk.voiced >= TALK_OVER_MS && now - talk.to < TALK_SETTLE_MS;
      if (step === 'next' && talkedOver) return;
      if (step === 'next' && !this.#saidToEnd(current, now - spokeAt)) return;
      this.#current = null;
      this.#pieceDoneAt = now;
      this.#pieceSentAt = current.sentAt;
      if (step === 'next') this.#said(current);
      // Not said at all: the rest of a read-back is dropped, anything else still said.
      else this.#queue = current.read ? this.#queue.filter(p => !p.read) : this.#queue;
      this.#pump();
      if (this.#current) return;
    }
    // The reply to a stop, once the voice is quiet; not when the person went on talking (they say what comes next).
    const stopped = this.#stopped;
    if (stopped?.reply) {
      if ((talk && talk.from > stopped.at) || now - stopped.at > REPLY_GIVE_UP_MS) stopped.reply = null;
      else if (now - spokeAt >= REPLY_QUIET_MS && !(talk && now - talk.to < TALK_OVER_MS * 2)) {
        this.#say(stopped.delegation, stopped.reply);
        return;
      }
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
    this.#instantDone = null;
    this.#stopped = null;
    this.#stoppedLine = null;
    this.#pieceDoneAt = 0;
    this.#pieceSentAt = 0;
  }

  /**
   * The person said stop while the voice was saying something: it stops at once (voice-playback.ts), and so does the
   * work if it runs. "Stopped." or "Okay." is said once the voice is quiet (`tick`): given while it still talks, it
   * waits behind the rest (an exact-read "Okay." stopped a reading 0 of 2 times, live 2026-12-10).
   */
  #stopAsked(delegation: string | null): void {
    const working = Boolean(this.#task && !this.#task.stopped);
    if (working) this.#stopWork();
    else this.act.remember('Stopped talking: the person said stop.');
    this.#stopReading('stop', this.#task ? 'Stopped.' : 'Okay.', delegation);
  }

  /** The person talked over what the voice read: it stops, with no reply, and GPT-Live hears them out. */
  #talkedOver(): void {
    const reading = Boolean(this.#current || this.#queue.length);
    this.#stopReading('over', null, null);
    if (reading) this.act.remember('Talked over: the voice stopped to listen.');
  }

  /** Nothing more of what the voice was given is said, nor heard: the voice is turned off until it is quiet. */
  #stopReading(why: StopWhy, reply: string | null, delegation: string | null): void {
    const voice = this.voice();
    if (!voice) return;
    const now = this.timers.now();
    const on =
      delegation ??
      this.#current?.delegation ??
      this.#queue[0]?.delegation ??
      this.#task?.delegation ??
      this.#lastDelegation;
    this.#hush();
    this.#offer = null;
    this.#cutAt = now;
    voice.stopSpeaking?.(why);
    this.#stopped = { at: now, why, reply, delegation: on };
  }

  /**
   * Whether the microphone heard the person talking after `at` (true when it is not measured). Their words come about
   * 2 s late: the end of a request said before the answer was given is not talking over the answer (live, Dec 10).
   */
  #talkedSince(at: number): boolean {
    const talk = this.voice()?.activity().talk;
    return talk === undefined || Boolean(talk && talk.to >= at);
  }

  /**
   * The person started talking while the voice could be heard, a moment ago: whatever it was saying (a piece of the
   * panel's, or GPT-Live's own words), it was talked over.
   */
  #overVoice(): boolean {
    const talk = this.voice()?.activity().talk;
    return Boolean(talk?.over && this.timers.now() - talk.to < OVER_VOICE_MS);
  }

  /** Whether the voice has said a piece to its last words, or has been quiet long enough that it will not. */
  #saidToEnd(piece: Piece & { sentAt: number }, quietFor: number): boolean {
    const spoken = this.voice()?.spokenSince?.(piece.sentAt);
    if (spoken === undefined || quietFor >= UNFINISHED_QUIET_MS) return true;
    const tail = (piece.text.toLowerCase().match(/[a-z0-9']+/g) ?? []).slice(-3).join(' ');
    return looseText(spoken).includes(looseText(tail));
  }

  /** The voice reads what the panel gave it, or just finished (the person's words come about 2 s after they speak). */
  #busyReading(): boolean {
    return Boolean(this.#current || this.#queue.length || this.timers.now() - this.#pieceDoneAt < READ_TAIL_MS);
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
  #begin(delegation: string | null, text: string): void {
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
      waitingText: view.paused ? PAUSED_SPEECH : APPROVAL_SPEECH,
      helpers: view.helpersWorking,
    });
  }

  /**
   * Has an answer said (the main agent's or a helper's), kept for a read-back, with an offer of the rest when it is
   * longer than one voice turn.
   */
  #sayAnswer(delegation: string | null, text: string, saidEarly = ''): void {
    const voice = this.voice();
    if (!voice) return;
    const full = plainSpoken(text);
    // The outcome (the answer's first paragraph), then "Want the details?" when there is more.
    const end = answerEnd(full, saidEarly, outcomeEnd(text, full));
    // How far it was said moves on once the voice has said it, so a read-back of the rest starts where the voice was
    // cut off, if it was.
    this.#lastAnswer = { full, saidUpTo: end.speech ? end.from : end.saidUpTo };
    this.#offer = null;
    if (!end.speech) return;
    if (saidEarly && end.saidUpTo > end.from) voice.note(delegation, REST_NOTE);
    // The offer stays at the end of the answer. Given on its own (tried live 2026-12-06), GPT-Live asked it early, then
    // said from memory what it had skipped of the answer and dropped the rest it was given.
    this.#say(delegation, end.speech, { end: end.saidUpTo, offers: end.more });
  }

  /** A line the panel makes itself (how the work is going), said as written. */
  #sayLine(delegation: string | null, text: string): void {
    this.voice()?.note(delegation, PROGRESS_NOTE);
    this.#say(delegation, text);
  }

  /** Has the voice say a piece as written: now, or once it has finished what it was given before. */
  #say(delegation: string | null, text: string, more: Omit<Piece, 'delegation' | 'text'> = {}): void {
    if (!text.trim()) return;
    // Anything said after a stop answers it, or comes instead of its "Okay.".
    if (this.#stopped) this.#stopped.reply = null;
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
    if (current?.offers && (isPlainYes(text) || isNo(text) || readBackRequest(text) !== null)) this.#said(current);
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
    if (this.#reading() && (kind === 'rest' || kind === 'more' || isPlainYes(text))) return done();
    if (!this.#lastAnswer && kind && lastReply?.trim())
      this.#lastAnswer = { full: plainSpoken(lastReply), saidUpTo: 0 };
    const answer = this.#lastAnswer;
    const left = Boolean(answer && answer.saidUpTo < answer.full.length);
    const offered = this.#offer !== null && now - this.#offer < OFFER_MS && left && !open;
    if (offered && (isPlainYes(text) || kind === 'rest' || kind === 'more')) {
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
