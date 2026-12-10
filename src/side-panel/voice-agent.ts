// The voice agent: a live spoken call with OpenAI's GPT-Live in the side panel (Aaron 2026-12-02: "for the voice
// agent, let's use GPT-Live throughout. get rid of grok").
//
// GPT-Live only talks and listens. When the person asks for something it hands the request to the panel ("client
// delegation", session.delegation.created); the panel gives the person's words to Bash AI's main agent, and when the
// main agent answers, gives the answer back to be said word for word (`sayEvent`). GPT-Live says "Let me check" and
// the like by itself meanwhile, and stops talking when it is talked over, on its own but late (1.4 to 2.7 s, live
// 2026-12-10): so the panel turns its sound down the moment the person talks over it, and off once it knows they
// want it to stop (voice-playback.ts).
//
// The connection is WebRTC (the only way a browser connects to GPT-Live): the panel makes an offer, Command Center
// starts the session with the company's key and returns OpenAI's answer (/api/ai-browser/live), so the key never
// reaches the browser. Audio goes on the media tracks; events on the "oai-events" data channel. Nothing is recorded.
// developers.openai.com/api/docs/guides/live, read and checked live 2026-12-02.
import { meter, openMicrophone } from '@src/ui/realtime-audio';
import type { MicError } from '@src/ui/realtime-audio';
import { spokenAnswer, TranscriptBuffer } from './live-transcript';
import type { LiveInputItem, TranscriptPiece } from './live-transcript';
import { DUCK_VOLUME, Playback } from './voice-playback';
import type { HoldUntil } from './voice-playback';
import { TalkMeter } from './voice-progress';

export type VoiceState = 'connecting' | 'listening' | 'thinking' | 'speaking' | 'closed';

/**
 * OpenAI's documented request for exact wording (developers.openai.com/api/docs/guides/live-prompting, read
 * 2026-12-06). Given as commentary (session.commentary.append, which GPT-Live is "trained to paraphrase"), a long answer
 * came out cut to about half in all 3 live runs; asked this way it was said word for word in all 12 checks. One voice
 * on the call (Aaron 2026-12-06), so no second text-to-speech voice reads anything.
 */
export const EXACT_READ = 'Read the following exactly, without an introduction or explanation: ';

/**
 * The event that has GPT-Live say `text` as written, for a hand-over (`delegationId`) or for the call (null). It cuts
 * off what GPT-Live is saying, so the panel gives one piece at a time (voice-call-flow.ts). Null for no words.
 */
export function sayEvent(delegationId: string | null, text: string): Record<string, unknown> | null {
  const content = spokenAnswer(text);
  return content
    ? {
        type: 'session.instructions.append',
        delegation_id: delegationId,
        content: `${EXACT_READ}<say>${content}</say>`,
      }
    : null;
}

export interface VoiceLine {
  who: 'you' | 'ai';
  text: string;
  /** One id per sentence: the line grows as it is heard, and the newest copy replaces the one before. */
  id?: string;
}

/**
 * Sent to GPT-Live (as a call instruction, not to be said) when the panel stops its speech: the person asked it to
 * stop, or pressed Stop talking. Live 2026-12-10, over a long answer being read: this stopped the voice 2 of 2 times,
 * its sound ending 1.25 to 1.56 s after it was sent; an exact-read "Okay." sent instead stopped it 0 of 2 times.
 */
export const STOP_TALKING_CUT = 'Stop talking now, mid-sentence. Say nothing at all until the person speaks again.';
/** Sent when the person talked over the voice and it still talks after CUT_AGAIN_MS (GPT-Live usually yields by itself). */
export const TALKED_OVER_CUT =
  'The person is talking to you: stop talking now, mid-sentence, and listen to what they say.';
/** Why the panel stops the voice: the person said stop (or pressed Stop talking), or talked over it. */
export type StopWhy = 'stop' | 'over';
/** A stopped voice still sounding this long after a cut (or after the hold, for a talk-over) is sent the cut again. */
const CUT_AGAIN_MS = 2_500;
/** At most this many cuts per stop. */
const MAX_CUTS = 2;

/** A request GPT-Live handed over: its id (to answer it) and what the person said for it. */
export interface Delegation {
  id: string;
  text: string;
}

/** The events of a GPT-Live session the panel reads; the rest are ignored. */
export interface LiveServerEvent {
  type: string;
  delta?: string;
  start_ms?: number;
  end_ms?: number;
  offset_ms?: number;
  delegation?: { id?: string };
  reason?: string;
  error?: { message?: string; code?: string };
}

export interface LiveCallbacks {
  onStarted(): void;
  /** A line of the call as it grows (the same id), the person's or the voice's. */
  onLine(line: VoiceLine): void;
  /**
   * The person paused after saying this: for "stop", status questions, read-backs and answers to the main agent's
   * questions. `endMs` is where it ends in the call's transcript, to drop it once the panel has dealt with it.
   */
  onUtterance(text: string, endMs: number): void;
  onDelegation(delegation: Delegation): void;
  onError(message: string): void;
  onClosed(reason: string): void;
}

export interface Timers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
  now(): number;
}

const realTimers: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
};

/** The person has finished a sentence after this long without a new word. */
export const UTTERANCE_PAUSE_MS = 1_000;
/** The voice has finished a sentence after this long without a new word. */
const SPOKEN_PAUSE_MS = 1_500;
/** How long a hand-over waits for the last words to arrive in the transcript. */
const HANDOVER_WAIT_MS = 700;

/**
 * A GPT-Live session's events, read as the panel needs them: lines as they grow, the person's pauses, and hand-overs
 * with the words that go with them. No network: the call feeds it the data channel's events.
 */
export class LiveEvents {
  readonly heard = new TranscriptBuffer();
  #you = { n: 0, text: '', timer: null as unknown, end: 0 };
  #ai = { n: 0, text: '', timer: null as unknown };
  /** The person's last finished sentence, for a hand-over whose words have not come in yet. */
  #lastSaid = '';
  /** When the voice last said a word. */
  lastSpokeAt = 0;
  /** When the person last said a word. */
  lastHeardAt = 0;

  constructor(
    private readonly on: LiveCallbacks,
    private readonly timers: Timers = realTimers,
  ) {}

  handle(event: LiveServerEvent): void {
    switch (event.type) {
      case 'session.started':
        this.on.onStarted();
        return;
      case 'session.input_transcript.delta':
        return this.#heard(event);
      case 'session.output_transcript.delta':
        return this.#spoke(event.delta ?? '');
      case 'session.delegation.created':
        if (event.delegation?.id) this.#handOver(event.delegation.id, event.offset_ms ?? Number.MAX_SAFE_INTEGER);
        return;
      case 'error':
        this.on.onError(event.error?.message ?? 'The voice service reported an error.');
        return;
      case 'session.closed':
        this.on.onClosed(event.reason ?? 'closed');
        return;
      default:
        return;
    }
  }

  #heard(event: LiveServerEvent): void {
    const piece: TranscriptPiece = {
      delta: event.delta ?? '',
      start_ms: event.start_ms ?? 0,
      end_ms: event.end_ms ?? 0,
    };
    if (!piece.delta) return;
    this.heard.add(piece);
    this.lastHeardAt = this.timers.now();
    const you = this.#you;
    you.text = `${you.text}${piece.delta}`.replace(/\s+/g, ' ');
    you.end = Math.max(you.end, piece.end_ms);
    this.on.onLine({ who: 'you', text: you.text.trim(), id: `you-${you.n}` });
    this.timers.clear(you.timer);
    you.timer = this.timers.set(() => {
      const said = you.text.trim();
      you.n += 1;
      you.text = '';
      if (!said) return;
      this.#lastSaid = said;
      this.on.onUtterance(said, you.end);
    }, UTTERANCE_PAUSE_MS);
  }

  #spoke(delta: string): void {
    if (!delta) return;
    const ai = this.#ai;
    ai.text = `${ai.text}${delta}`.replace(/\s+/g, ' ');
    this.lastSpokeAt = this.timers.now();
    this.on.onLine({ who: 'ai', text: ai.text.trim(), id: `ai-${ai.n}` });
    this.timers.clear(ai.timer);
    ai.timer = this.timers.set(() => {
      ai.n += 1;
      ai.text = '';
    }, SPOKEN_PAUSE_MS);
  }

  /** Hands a request over once the words up to its time are in (or after a short wait). */
  #handOver(id: string, offset: number): void {
    const started = this.timers.now();
    const attempt = () => {
      if (this.heard.latestEnd < offset && this.timers.now() - started < HANDOVER_WAIT_MS) {
        this.timers.set(attempt, 100);
        return;
      }
      const text = this.heard.takeUntil(offset) || this.#you.text.trim() || this.#lastSaid;
      this.on.onDelegation({ id, text });
    };
    attempt();
  }

  /** Stops the pending timers (the call ended). */
  close(): void {
    this.timers.clear(this.#you.timer);
    this.timers.clear(this.#ai.timer);
  }
}

export interface LiveCallOptions {
  instructions: string;
  /** Lines to start with: the call so far when a call starts over, and a note such as a meeting's brief. */
  input?: LiveInputItem[];
  voice?: string;
  /** Sends the offer to Command Center, which starts the session and returns OpenAI's answer. */
  connect(request: { sdp: string; instructions: string; input?: LiveInputItem[]; voice?: string }): Promise<{
    sdp: string;
  }>;
  onState(state: VoiceState): void;
  onLine(line: VoiceLine): void;
  onUtterance(text: string, endMs: number): void;
  onDelegation(delegation: Delegation): void;
  onError(message: string): void;
}

/** Waits for the offer's network candidates (at most `ms`), so the offer carries them. */
function gathered(pc: RTCPeerConnection, ms: number): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise(resolve => {
    const done = () => {
      pc.removeEventListener('icegatheringstatechange', check);
      resolve();
    };
    const check = () => {
      if (pc.iceGatheringState === 'complete') done();
    };
    pc.addEventListener('icegatheringstatechange', check);
    setTimeout(done, ms);
  });
}

/** One GPT-Live call over WebRTC. */
export class LiveCall {
  #pc: RTCPeerConnection | null = null;
  #channel: RTCDataChannel | null = null;
  #mic: MediaStream | null = null;
  #audio: HTMLAudioElement | null = null;
  #context: AudioContext | null = null;
  #input: (() => number) | null = null;
  #output: (() => number) | null = null;
  /** Stretches of the person talking, from the microphone's level: words or not. */
  #talk = new TalkMeter();
  /** How loud the voice plays: turned down while the person talks over it, off once the panel stopped it. */
  #playback = new Playback();
  /** The panel's last stop of the voice: when, why, and how many cuts were sent to GPT-Live for it. */
  #cut: { at: number; why: StopWhy; sent: number } | null = null;
  /** When GPT-Live's sound was last loud enough to hear (its transcript can end before its sound does). */
  #heardOutputAt = 0;
  /** What the voice said, as GPT-Live's transcript of it came in, and when: to know when it has said a piece to its end. */
  #spoken: Array<{ at: number; text: string }> = [];
  #aiLine = { id: '', text: '' };
  #sampleTimer: ReturnType<typeof setInterval> | null = null;
  #events: LiveEvents;
  #closed = false;
  #muted = false;
  #busy = false;
  #stateTimer: ReturnType<typeof setInterval> | null = null;
  #started: (() => void) | null = null;
  #sent = 0;

  constructor(readonly options: LiveCallOptions) {
    this.#events = new LiveEvents({
      onStarted: () => this.#started?.(),
      onLine: line => {
        if (line.who === 'you') this.#playback.words(Date.now());
        else this.#spokeLine(line);
        options.onLine(line);
      },
      onUtterance: (text, endMs) => options.onUtterance(text, endMs),
      onDelegation: delegation => options.onDelegation(delegation),
      onError: message => options.onError(message),
      onClosed: () => this.stop(),
    });
  }

  /**
   * Opens the microphone, connects and waits for the session to start (fifteen seconds at most). Resolves with the
   * microphone's error, if any (no call then); throws when the call cannot start.
   */
  async start(): Promise<MicError | null> {
    this.options.onState('connecting');
    const mic = await openMicrophone();
    if (typeof mic === 'string') {
      this.stop();
      return mic;
    }
    this.#mic = mic;
    const pc = new RTCPeerConnection();
    this.#pc = pc;
    for (const track of mic.getAudioTracks()) pc.addTrack(track, mic);
    this.#context = new AudioContext();
    const input = meter(this.#context);
    this.#context.createMediaStreamSource(mic).connect(input.node);
    this.#input = input.level;

    // The voice: played by an audio element (Chrome plays a WebRTC stream only through one) and measured for the wave.
    const audio = new Audio();
    audio.autoplay = true;
    this.#audio = audio;
    pc.ontrack = event => {
      const stream = event.streams[0] ?? new MediaStream([event.track]);
      audio.srcObject = stream;
      void audio.play().catch(() => undefined);
      if (this.#context) {
        const output = meter(this.#context);
        this.#context.createMediaStreamSource(stream).connect(output.node);
        this.#output = output.level;
      }
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed') {
        this.options.onError('The voice connection was lost.');
        this.stop();
      }
    };

    // The channel has to exist before the offer is made, or the offer has no place for it.
    const channel = pc.createDataChannel('oai-events');
    this.#channel = channel;
    const started = new Promise<void>(resolve => (this.#started = resolve));
    channel.onmessage = message => {
      try {
        this.#events.handle(JSON.parse(String(message.data)) as LiveServerEvent);
      } catch {
        // Not an event: ignored.
      }
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await gathered(pc, 2_000);
    const answer = await this.options.connect({
      sdp: pc.localDescription?.sdp ?? offer.sdp ?? '',
      instructions: this.options.instructions,
      ...(this.options.input?.length ? { input: this.options.input } : {}),
      ...(this.options.voice ? { voice: this.options.voice } : {}),
    });
    if (this.#closed) return null;
    await pc.setRemoteDescription({ type: 'answer', sdp: answer.sdp });
    const late = new Promise<'late'>(resolve => setTimeout(() => resolve('late'), 15_000));
    if ((await Promise.race([started, late])) === 'late') {
      this.stop();
      throw new Error('The voice call did not start.');
    }
    this.options.onState('listening');
    this.#stateTimer = setInterval(() => this.#tick(), 300);
    this.#sampleTimer = setInterval(() => this.#sample(), 100);
    return null;
  }

  /** Whether the main agent is working, so the state reads "thinking" while nobody talks. */
  setBusy(busy: boolean): void {
    this.#busy = busy;
  }

  /**
   * When the voice and the person last said a word (0: not yet), for the panel's progress lines and read-backs, and
   * the person's last stretch of talking the microphone picked up, words or not.
   */
  activity(): {
    spokeAt: number;
    heardAt: number;
    talk: { from: number; to: number; voiced: number; over: boolean } | null;
  } {
    const talk = this.#talk.last();
    return {
      spokeAt: Math.max(this.#events.lastSpokeAt, this.#heardOutputAt),
      heardAt: this.#events.lastHeardAt,
      talk: talk && { ...talk, over: this.#playback.talkStartedOver },
    };
  }

  /** What the voice said since `at` (GPT-Live's transcript of its own words). */
  spokenSince(at: number): string {
    return this.#spoken
      .filter(s => s.at >= at)
      .map(s => s.text)
      .join('');
  }

  /** Keeps the new words of a line of the voice's, with the time they came in. */
  #spokeLine(line: VoiceLine): void {
    const before = this.#aiLine.id === line.id ? this.#aiLine.text : '';
    const added = line.text.startsWith(before) ? line.text.slice(before.length) : ` ${line.text}`;
    this.#aiLine = { id: line.id ?? '', text: line.text };
    if (!added) return;
    this.#spoken.push({ at: Date.now(), text: added });
    if (this.#spoken.length > 2_000) this.#spoken.splice(0, 1_000);
  }

  /**
   * Every 100 ms: the microphone for talking, whether GPT-Live's sound can be heard (measured before the volume, so
   * also while it is turned down or off), and how loud it plays.
   */
  #sample(): void {
    if (this.#closed) return;
    const now = Date.now();
    const talking = !this.#muted && this.#talk.sample(this.#input?.() ?? 0, now);
    const sounding = (this.#output?.() ?? 0) > 0.03;
    if (sounding) this.#heardOutputAt = now;
    const level = this.#playback.sample(now, talking, sounding);
    const audio = this.#audio;
    if (audio) {
      audio.muted = level === 'off';
      audio.volume = level === 'duck' ? DUCK_VOLUME : 1;
    }
    // GPT-Live has not stopped: told again (it yields to the instruction about half the time, live 2026-12-10).
    const cut = this.#cut;
    if (cut && level !== 'off') this.#cut = null;
    else if (cut && sounding && cut.sent < MAX_CUTS && now - cut.at >= (cut.sent + 1) * CUT_AGAIN_MS)
      this.#sendCut(cut);
  }

  /**
   * The panel stops the voice: nothing more of what it is saying is heard (it is turned off at once), and GPT-Live is
   * told to stop. After "stop" it stays off until the panel gives it something to say or the person talks again; after
   * a talk-over, until it goes quiet, so its answer to the person is heard.
   */
  stopSpeaking(why: StopWhy): void {
    if (this.#closed) return;
    const now = Date.now();
    const until: HoldUntil = why === 'stop' ? 'told' : 'quiet';
    this.#playback.hold(now, until);
    if (this.#audio) this.#audio.muted = true;
    this.#cut = { at: now, why, sent: 0 };
    // A talk-over is cut only if GPT-Live goes on regardless: it stops by itself when talked over (its instructions'
    // interruption policy), and an instruction then could cut off its answer to the person.
    if (why === 'stop') this.#sendCut(this.#cut);
  }

  #sendCut(cut: { why: StopWhy; sent: number }): void {
    cut.sent += 1;
    this.#send({
      type: 'session.instructions.append',
      delegation_id: null,
      content: cut.why === 'stop' ? STOP_TALKING_CUT : TALKED_OVER_CUT,
    });
  }

  /** Words up to `endMs` the panel dealt with itself: they are not handed over with the next request. */
  dropHeard(endMs: number): void {
    this.#events.heard.dropUntil(endMs);
  }

  #tick(): void {
    if (this.#closed) return;
    // Turned off, the voice is not heard: the call shows it listening.
    const speaking =
      this.#playback.level !== 'off' && ((this.#output?.() ?? 0) > 0.03 || Date.now() - this.#events.lastSpokeAt < 700);
    this.options.onState(speaking ? 'speaking' : this.#busy ? 'thinking' : 'listening');
  }

  /** How loud each side is right now, 0 to 1, for the wave: the person (microphone) and the voice (speaker). */
  levels(): { input: number; output: number } {
    return {
      input: this.#muted ? 0 : (this.#input?.() ?? 0),
      output: this.#playback.level === 'off' ? 0 : (this.#output?.() ?? 0),
    };
  }

  #send(event: Record<string, unknown>): void {
    if (this.#channel?.readyState !== 'open') return;
    this.#sent += 1;
    this.#channel.send(JSON.stringify({ event_id: `panel_${this.#sent}`, ...event }));
  }

  /** Has the voice say this now, as written: an answer, a question, or the panel's own line (`sayEvent`). */
  say(delegationId: string | null, text: string): void {
    const event = sayEvent(delegationId, text);
    if (!event) return;
    // Something new to say: a voice the panel stopped is heard again once it is quiet.
    this.#playback.sayingNew(Date.now());
    this.#send(event);
  }

  /** Tells the voice something it should know but not say (the work started, or was stopped). */
  note(delegationId: string | null, text: string): void {
    const content = spokenAnswer(text, 1_000);
    if (!content) return;
    if (delegationId) this.#send({ type: 'session.thinking.append', delegation_id: delegationId, content });
    else this.#send({ type: 'session.instructions.append', delegation_id: null, content });
  }

  /**
   * Mutes or unmutes the microphone (Aaron 2026-11-25: it keeps listening while the browser works). The track is
   * switched off, so only silence goes out, and GPT-Live is told. Answers still play while muted.
   */
  setMuted(muted: boolean): void {
    this.#muted = muted;
    this.#mic?.getAudioTracks().forEach(track => (track.enabled = !muted));
    this.#send({ type: muted ? 'session.input_audio.mute' : 'session.input_audio.unmute' });
  }

  get muted(): boolean {
    return this.#muted;
  }

  stop(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#send({ type: 'session.close' });
    this.#events.close();
    if (this.#stateTimer) clearInterval(this.#stateTimer);
    if (this.#sampleTimer) clearInterval(this.#sampleTimer);
    const pc = this.#pc;
    // A moment for the close to reach OpenAI, so the session ends there now rather than when it times out.
    setTimeout(() => pc?.close(), 500);
    this.#mic?.getTracks().forEach(track => track.stop());
    if (this.#audio) {
      this.#audio.pause();
      this.#audio.srcObject = null;
    }
    void this.#context?.close().catch(() => undefined);
    this.options.onState('closed');
  }
}
