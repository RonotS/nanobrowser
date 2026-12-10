// How loud Bash AI's voice plays on a call, decided in the panel (Aaron 2026-12-10, after a call he could not
// interrupt: "I could not interrupt it").
//
// GPT-Live is full duplex: it goes on talking while the person talks, and yields only once it has made out that it was
// talked over. In live calls on 2026-12-10 that took 1.4 to 2.7 s, its transcript of the person's words came about 2 s
// after they started, and one plain "Stop." over a long answer was not heard at all. GPT-Live has no event that stops
// its speech ("If your application needs to block model audio, control playback at the client",
// developers.openai.com/api/docs/guides/voice-server-controls), and an instruction sent to cut it stopped it in only
// about half of the live tries. So the panel controls what the person hears:
// - the person talks over the voice: it is turned down at once (duck), and back up once they stop, as after "uh huh";
// - the panel decides that what the voice was saying is over (a stop, a new question, the Stop talking button): it is
//   turned off (hold), so nothing more of it is heard, until the voice has gone quiet or the panel gives it something
//   new to say.
//
// Pure: the call feeds it what the microphone and the voice's sound do, every 100 ms.

export type PlaybackLevel = 'full' | 'duck' | 'off';

/**
 * What ends a hold: the voice going quiet (the person talked over it, and what it says after the silence is its answer
 * to them), or something new for it to say or the person talking again (they asked it to stop: what it says by itself
 * after that is not heard).
 */
export type HoldUntil = 'quiet' | 'told';

/** The voice's volume while the person talks over it: still there, but out of their way. */
export const DUCK_VOLUME = 0.2;
/** Talking over the voice this long turns it down; longer after turn-downs that came to nothing (echo or noise). */
export const DUCK_AFTER_MS = 300;
const DUCK_STEP_MS = 300;
/** After this many turn-downs that came to nothing within FALSE_DUCK_MEMORY_MS, the voice is not turned down. */
const MAX_FALSE_DUCKS = 3;
const FALSE_DUCK_MEMORY_MS = 60_000;
/** A turn-down ends once the person has been quiet this long, and their last words came in WORDS_SETTLE_MS ago. */
export const RESTORE_AFTER_MS = 1_200;
/**
 * By then the panel has decided what they said: a finished sentence is passed on 1 s after its last word
 * (`UTTERANCE_PAUSE_MS`), and the transcript comes in pieces up to about 1.5 s apart ("Alright" … ", stop", live Dec 10).
 */
export const WORDS_SETTLE_MS = 2_000;
/** With no words heard for it (GPT-Live's transcript comes about 2 s late), a turn-down ends after this long quiet. */
export const UNHEARD_RESTORE_MS = 3_000;
/**
 * Held until quiet: once the voice has been quiet this long, what it says next is new. Pauses between its sentences
 * reach about 0.7 s (live, 2026-12-10).
 */
export const HOLD_QUIET_MS = 900;
/** Something new to say releases a hold at once when the voice has been quiet this long. */
const NEW_SPEECH_QUIET_MS = 300;
/** A hold waiting to be told ends like a hold until quiet after this long. */
export const MAX_TOLD_HOLD_MS = 30_000;
/** Talking with gaps shorter than this is one stretch. */
const TALK_GAP_MS = 500;
/**
 * Talking that starts this soon after the voice's last sound is talking over it: a pause between two of its sentences
 * lasts up to about 0.7 s (live, Dec 10: a "Stop." said in one was not taken for talking over it).
 */
const OVER_VOICE_MS = 700;
/** Words that come in this long after a stretch of talking ended still belong to it (the transcript lags). */
const WORDS_LAG_MS = 3_000;

export class Playback {
  #level: PlaybackLevel = 'full';
  /** The person's newest stretch of talking: whether it started over the voice, and whether words came in for it. */
  #talk: { from: number; to: number; voiced: number; over: boolean; words: boolean } | null = null;
  #wordsAt = 0;
  /** Whether the voice sounds now, and when it last did. */
  #sounding = false;
  #lastSound = 0;
  #heldAt = 0;
  #holdUntil: HoldUntil = 'quiet';
  #falseDucks: number[] = [];

  get level(): PlaybackLevel {
    return this.#level;
  }

  /** Whether the person's newest stretch of talking started while the voice could be heard: they talked over it. */
  get talkStartedOver(): boolean {
    return this.#talk?.over ?? false;
  }

  /** How long the voice has been quiet (0 while it sounds). */
  quietFor(now: number): number {
    return this.#sounding ? 0 : now - this.#lastSound;
  }

  /**
   * One step of the call: whether the microphone picked up the person talking, and whether the voice's sound can be
   * heard (measured before the volume). Answers the level to play at.
   */
  sample(now: number, talking: boolean, sounding: boolean, stepMs = 100): PlaybackLevel {
    this.#sounding = sounding;
    if (sounding) this.#lastSound = now;

    if (talking) {
      const t = this.#talk;
      if (t && now - t.to <= TALK_GAP_MS) {
        t.to = now;
        t.voiced += stepMs;
      } else {
        // Talking while the voice is turned off is not talking over it: the person does not hear it.
        const over =
          sounding || (this.#lastSound > 0 && now - this.#lastSound <= OVER_VOICE_MS) || this.#level === 'duck';
        this.#talk = { from: now, to: now, voiced: stepMs, over, words: false };
      }
    }

    const t = this.#talk;
    if (this.#level === 'off') {
      // The person talks again after they stopped the voice: what it says once it is quiet is its answer to them.
      if (this.#holdUntil === 'told' && t && t.from > this.#heldAt && t.voiced >= DUCK_AFTER_MS)
        this.#holdUntil = 'quiet';
      if (this.#holdUntil === 'told' && now - this.#heldAt >= MAX_TOLD_HOLD_MS) this.#holdUntil = 'quiet';
      if (this.#holdUntil === 'quiet' && this.quietFor(now) >= HOLD_QUIET_MS) this.#level = 'full';
    } else if (this.#level === 'full') {
      if (talking && sounding && t?.over && t.voiced >= this.#duckAfter(now)) this.#level = 'duck';
    } else if (t && !talking) {
      const quiet = now - t.to;
      const settled = t.words
        ? quiet >= RESTORE_AFTER_MS && now - this.#wordsAt >= WORDS_SETTLE_MS
        : quiet >= UNHEARD_RESTORE_MS;
      if (settled) {
        if (!t.words) this.#falseDucks.push(now);
        this.#level = 'full';
      }
    }
    return this.#level;
  }

  /** The person's words came in (GPT-Live's transcript of what they said). */
  words(now: number): void {
    const t = this.#talk;
    if (!t || now - t.to > WORDS_LAG_MS) return;
    t.words = true;
    this.#wordsAt = now;
  }

  /** What the voice was saying is over: nothing more of it is heard until the hold ends (`HoldUntil`). */
  hold(now: number, until: HoldUntil): void {
    this.#level = 'off';
    this.#heldAt = now;
    this.#holdUntil = until;
  }

  /** The panel gives the voice something new to say: a hold ends once the voice is quiet, so the new words are heard. */
  sayingNew(now: number): void {
    if (this.#level !== 'off') return;
    if (this.quietFor(now) >= NEW_SPEECH_QUIET_MS) this.#level = 'full';
    else this.#holdUntil = 'quiet';
  }

  #duckAfter(now: number): number {
    this.#falseDucks = this.#falseDucks.filter(at => now - at < FALSE_DUCK_MEMORY_MS);
    // Turned down for nothing again and again: the microphone hears the voice itself (speakers, no echo cancelling).
    if (this.#falseDucks.length >= MAX_FALSE_DUCKS) return Infinity;
    return DUCK_AFTER_MS + DUCK_STEP_MS * this.#falseDucks.length;
  }
}
