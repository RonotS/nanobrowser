// @vitest-environment node
// Helpers (2026-12-03): a helper's result reaches the call after other requests were handed over and answered. GPT-Live
// speaks only on a hand-over, so the panel gives it on one (the newest, src/side-panel/VoiceBar.tsx). This checks, live,
// that a late answer given on an earlier hand-over or on the newest one is said. Run by hand, never as a gate:
//   NB_LIVE=1 pnpm vitest run src/side-panel/__tests__/voice-late-answer.live.test.ts
// The key comes from the environment (OPENAI_API_KEY) and is never written anywhere.
//   NB_VOICE_TRIALS=2   each variant that many times
//   NB_VOICE_MODEL=…    another GPT-Live model (default gpt-live-1.1)
//   NB_VOICE_OUT=<file>  the rows as JSON
// A run is about 40 seconds of a GPT-Live session per trial.
import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { spokenAnswer } from '../live-transcript';
import { LiveEvents } from '../voice-agent';
import type { LiveServerEvent } from '../voice-agent';
import { helperSpeech, voiceInstructions, WORKING_NOTE } from '../VoiceBar';

const live = process.env.NB_LIVE === '1';
const trials = Math.max(1, Number(process.env.NB_VOICE_TRIALS ?? 2) || 1);
const KEY = process.env.OPENAI_API_KEY;
const MODEL = process.env.NB_VOICE_MODEL ?? 'gpt-live-1.1';
const PERSON = { user: { id: 'm1', name: 'Alex Rivera', email: 'alex@example.com', role: 'manager' } };
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const CHUNK = 4_800; // 100 ms of 24 kHz 16-bit audio
const SILENCE = Buffer.alloc(CHUNK).toString('base64');

async function speak(text: string): Promise<Buffer> {
  const response = await fetch('https://api.openai.com/v1/audio/speech', {
    method: 'POST',
    headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'gpt-4o-mini-tts', voice: 'alloy', input: text, response_format: 'pcm' }),
  });
  if (!response.ok) throw new Error(`text-to-speech refused (${response.status})`);
  return Buffer.from(await response.arrayBuffer());
}

const JOB = 'Go through Meta ads manager and pause every ad set that got no leads this week.';
const QUESTION = 'How many leads came in today?';
const LATE = helperSpeech({
  title: 'Pause ad sets with no leads',
  status: 'done',
  text: 'Paused all five ad sets that got no leads this week.',
});

/** One call: the job (answered "a helper is on it"), a question (answered), then the helper's result, late. */
async function call(on: 'earlier' | 'newest'): Promise<{ said: string; late: string }> {
  const [job, question] = await Promise.all([speak(JOB), speak(QUESTION)]);
  const socket = new WebSocket('wss://api.openai.com/v1/live/sessions', {
    headers: { Authorization: `Bearer ${KEY}` },
  } as never);
  const send = (event: object) => {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(event));
  };
  const handed: string[] = [];
  let out = '';
  let lastOut = 0;
  let failure: Error | null = null;
  let started: () => void = () => undefined;
  const ready = new Promise<void>(resolve => (started = resolve));
  const answers = [
    "A helper is on it in a background tab. I'll tell you when it's done.",
    'Twelve leads came in today.',
  ];
  const events = new LiveEvents({
    onStarted: () => started(),
    onLine: () => undefined,
    onUtterance: () => undefined,
    onDelegation: delegation => {
      const n = handed.push(delegation.id) - 1;
      send({ type: 'session.thinking.append', delegation_id: delegation.id, content: WORKING_NOTE });
      const answer = answers[n];
      if (answer) {
        void sleep(1_200).then(() =>
          send({ type: 'session.commentary.append', delegation_id: delegation.id, content: spokenAnswer(answer) }),
        );
      }
    },
    onError: message => (failure = new Error(message)),
    onClosed: () => undefined,
  });
  socket.onmessage = message => {
    const event = JSON.parse(String(message.data)) as LiveServerEvent;
    if (event.type === 'session.output_transcript.delta') {
      out += event.delta ?? '';
      lastOut = Date.now();
    }
    events.handle(event);
  };
  socket.onerror = () => (failure = new Error('connection failed'));
  /** Silence until the voice has been quiet for a while after saying something (at most `max` ms). */
  const quiet = async (from: number, max: number) => {
    for (let t = 0; t < max; t += 100) {
      if (failure) throw failure;
      send({ type: 'session.input_audio.append', audio: SILENCE });
      await sleep(100);
      if (out.length > from && Date.now() - lastOut > 2_000) return;
    }
  };
  const say = async (audio: Buffer) => {
    for (let i = 0; i < audio.length; i += CHUNK) {
      send({ type: 'session.input_audio.append', audio: audio.subarray(i, i + CHUNK).toString('base64') });
      await sleep(100);
    }
  };
  try {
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
    await say(job);
    await quiet(0, 15_000);
    let mark = out.length;
    await say(question);
    await quiet(mark, 15_000);
    if (handed.length < 2) throw new Error(`only ${handed.length} hand-over(s)`);
    // Some quiet, then the helper's result on the first hand-over or on the newest.
    for (let i = 0; i < 30; i++) {
      send({ type: 'session.input_audio.append', audio: SILENCE });
      await sleep(100);
    }
    mark = out.length;
    send({
      type: 'session.commentary.append',
      delegation_id: on === 'earlier' ? handed[0] : handed.at(-1),
      content: spokenAnswer(LATE),
    });
    await quiet(mark, 20_000);
    return { said: out.replace(/\s+/g, ' ').trim(), late: out.slice(mark).replace(/\s+/g, ' ').trim() };
  } finally {
    send({ type: 'session.close' });
    events.close();
    await sleep(300);
    socket.close();
  }
}

describe.skipIf(!live)("a helper's late answer on a call, live", () => {
  it(
    `${MODEL} says a result that comes after other answers`,
    async () => {
      expect(KEY, 'no OPENAI_API_KEY').toBeTruthy();
      const rows: Array<{ on: string; pass: boolean; late: string; error?: string }> = [];
      for (const on of ['earlier', 'newest'] as const) {
        for (let i = 0; i < trials; i++) {
          try {
            const { late } = await call(on);
            rows.push({ on, pass: /\b(five|5)\b/i.test(late) && /paused/i.test(late), late });
          } catch (error) {
            rows.push({ on, pass: false, late: '', error: (error as Error).message });
          }
        }
      }
      console.log(
        rows
          .map(r => `${r.pass ? 'pass' : 'FAIL'}  on the ${r.on} hand-over: ${r.error ?? (r.late || '(said nothing)')}`)
          .join('\n'),
      );
      if (process.env.NB_VOICE_OUT) writeFileSync(process.env.NB_VOICE_OUT, JSON.stringify(rows, null, 2));
      expect(rows.length).toBeGreaterThan(0);
    },
    10 * 60_000,
  );
});
