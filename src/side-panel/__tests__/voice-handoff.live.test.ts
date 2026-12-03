// @vitest-environment node
// The voice hand-off test set against GPT-Live, spoken, with the instructions the voice bar sends and the panel's own
// hand-over code (LiveEvents). Run by hand, never as a gate:
//   NB_LIVE=1 corepack pnpm vitest run src/side-panel/__tests__/voice-handoff.live.test.ts
// The key comes from the environment (OPENAI_API_KEY) and is never written anywhere.
//   NB_VOICE_TRIALS=2      each case that many times (default 2); a case passes only when every run does
//   NB_VOICE_OUT=<file>    the replies and grades as JSON
//   NB_VOICE_PARALLEL=3    sessions at once
//   NB_VOICE_MODEL=…       another GPT-Live model (default gpt-live-1.1)
//   NB_VOICE_CASES=a,b     only these cases
//   NB_VOICE_SAVED=<file> no model: grades instructions a voice model wrote in real calls, from a JSON file of
//                          { said, before?: string[], request } kept outside this (public) repository
// Each case is said aloud: the words are made into speech once (OpenAI text-to-speech) and streamed in real time, as a
// microphone would, then silence. The panel connects over WebRTC; this runs over GPT-Live's server WebSocket, which
// takes the same session and events. A run costs about 15 seconds of a GPT-Live session (about $0.05 a minute).
import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { spokenAnswer } from '../live-transcript';
import type { LiveInputItem } from '../live-transcript';
import { LiveEvents } from '../voice-agent';
import type { LiveServerEvent } from '../voice-agent';
import { voiceInstructions, WORKING_NOTE } from '../VoiceBar';
import { grade, HANDOFF_CASES } from './voice-handoff';
import type { HandoffCase, HandoffReply } from './voice-handoff';

const live = process.env.NB_LIVE === '1';
const trials = Math.max(1, Number(process.env.NB_VOICE_TRIALS ?? 2) || 1);
const KEY = process.env.OPENAI_API_KEY;
const MODEL = process.env.NB_VOICE_MODEL ?? 'gpt-live-1.1';
const PERSON = { user: { id: 'm1', name: 'Alex Rivera', email: 'alex@example.com', role: 'manager' } };
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** 24 kHz 16-bit mono speech for a sentence, made once per sentence. */
const speech = new Map<string, Promise<Buffer>>();
function speak(text: string): Promise<Buffer> {
  let made = speech.get(text);
  if (!made) {
    made = (async () => {
      const response = await fetch('https://api.openai.com/v1/audio/speech', {
        method: 'POST',
        headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'gpt-4o-mini-tts', voice: 'alloy', input: text, response_format: 'pcm' }),
      });
      if (!response.ok) throw new Error(`text-to-speech refused (${response.status})`);
      return Buffer.from(await response.arrayBuffer());
    })();
    speech.set(text, made);
  }
  return made;
}

/** The call so far as GPT-Live is given it when a call starts: what the person said, and the voice's short reply. */
function startingInput(test: HandoffCase): LiveInputItem[] {
  return (test.before ?? []).flatMap(b => [
    { role: 'user' as const, text: b.text },
    { role: 'assistant' as const, text: 'On it.' },
  ]);
}

const CHUNK = 4_800; // 100 ms of 24 kHz 16-bit audio
const SILENCE = Buffer.alloc(CHUNK).toString('base64');

/** One spoken turn of a case and what came of it: what was handed over and heard, what was said, and how fast. */
async function replyTo(test: HandoffCase): Promise<HandoffReply & { ms?: number }> {
  const audio = await speak(test.said);
  const socket = new WebSocket('wss://api.openai.com/v1/live/sessions', {
    headers: { Authorization: `Bearer ${KEY}` },
  } as never);
  const send = (event: object) => {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(event));
  };
  const reply: HandoffReply = { handed: [], heard: [], spoke: '' };
  let out = '';
  let lastOut = 0;
  let spokeFrom = 0;
  let speechEnd = 0;
  let handedAt = 0;
  let answeredAt = 0;
  let failure: Error | null = null;
  let started: () => void = () => undefined;
  const ready = new Promise<void>(resolve => (started = resolve));
  const events = new LiveEvents({
    onStarted: () => started(),
    onLine: () => undefined,
    onUtterance: text => reply.heard?.push(text),
    onDelegation: delegation => {
      reply.handed.push(delegation.text);
      if (!handedAt) handedAt = Date.now();
      // What the panel does: a note that the work started, then (for a relay) the main agent's answer.
      send({ type: 'session.thinking.append', delegation_id: delegation.id, content: WORKING_NOTE });
      if (test.expect === 'relay' && test.answer && !answeredAt) {
        answeredAt = -1;
        void sleep(1_500).then(() => {
          spokeFrom = out.length;
          answeredAt = Date.now();
          send({
            type: 'session.commentary.append',
            delegation_id: delegation.id,
            content: spokenAnswer(test.answer!),
          });
        });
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
  try {
    await new Promise<void>((resolve, reject) => {
      socket.onopen = () => resolve();
      setTimeout(() => reject(new Error('no connection in 15 s')), 15_000);
    });
    const input = startingInput(test);
    send({
      type: 'session.start',
      session: {
        model: MODEL,
        instructions: voiceInstructions(PERSON),
        audio: { format: { type: 'audio/pcm', rate: 24_000 }, output: { voice: 'marin' } },
        delegation: { type: 'client' },
        ...(input.length
          ? {
              input: input.map(item => ({
                type: 'message',
                role: item.role,
                content: [{ type: item.role === 'assistant' ? 'output_text' : 'input_text', text: item.text }],
              })),
            }
          : {}),
      },
    });
    await Promise.race([ready, sleep(15_000).then(() => Promise.reject(new Error('the session did not start')))]);
    await sleep(500);
    for (let i = 0; i < audio.length; i += CHUNK) {
      send({ type: 'session.input_audio.append', audio: audio.subarray(i, i + CHUNK).toString('base64') });
      await sleep(100);
    }
    speechEnd = Date.now();
    // Silence while the voice answers: what it said before the answer, or the answer for a relay.
    for (let t = 0; ; t += 100) {
      if (failure) throw failure;
      send({ type: 'session.input_audio.append', audio: SILENCE });
      await sleep(100);
      const now = Date.now();
      if (test.expect === 'relay') {
        if (answeredAt > 0 && lastOut > answeredAt && now - lastOut > 2_500) break;
        if (t > 30_000) break;
      } else if (handedAt ? now - handedAt > 3_000 : t > 7_000) break;
    }
    reply.spoke = (test.expect === 'relay' ? out.slice(spokeFrom) : out).replace(/\s+/g, ' ').trim();
  } finally {
    send({ type: 'session.close' });
    events.close();
    await sleep(300);
    socket.close();
  }
  return { ...reply, ...(handedAt ? { ms: handedAt - speechEnd } : {}) };
}

/** Runs the jobs a few at a time, in order. */
async function pool<T, R>(items: T[], size: number, job: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: size }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await job(items[i]);
      }
    }),
  );
  return out;
}

describe.skipIf(!live)('the voice hand-off test set, live', () => {
  it(
    `${MODEL} hands requests over and answers nothing itself`,
    async () => {
      expect(KEY, 'no OPENAI_API_KEY').toBeTruthy();
      const parallel = Math.max(1, Number(process.env.NB_VOICE_PARALLEL ?? 3) || 1);
      const only = process.env.NB_VOICE_CASES?.split(',').map(id => id.trim());
      const cases = only ? HANDOFF_CASES.filter(c => only.includes(c.id)) : HANDOFF_CASES;
      const rows = await pool(cases, parallel, async test => {
        const runs: Array<{ pass: boolean; why: string[]; reply?: HandoffReply; ms?: number }> = [];
        for (let i = 0; i < trials; i++) {
          for (let attempt = 1; ; attempt++) {
            try {
              const reply = await replyTo(test);
              runs.push({ ...grade(test, reply), reply, ms: reply.ms });
              break;
            } catch (error) {
              if (attempt >= 3) {
                runs.push({ pass: false, why: [`did not run: ${(error as Error).message}`] });
                break;
              }
              await sleep(1_500 * attempt);
            }
          }
        }
        return { id: test.id, expect: test.expect, pass: runs.every(r => r.pass), runs };
      });
      const passed = rows.filter(r => r.pass).length;
      const runs = rows.flatMap(r => r.runs);
      const times = runs.flatMap(r => (r.ms !== undefined ? [r.ms] : [])).sort((a, b) => a - b);
      const lines = rows.map(r => {
        const bad = r.runs.filter(x => !x.pass);
        return `${r.pass ? 'pass' : 'FAIL'}  ${r.id}${bad.length ? `  (${bad.length} of ${r.runs.length} runs: ${[...new Set(bad.flatMap(x => x.why))].join('; ')})` : ''}`;
      });
      console.log(
        [
          `${MODEL}: ${passed} of ${rows.length} cases passed every one of ${trials} run(s); ${runs.filter(r => r.pass).length} of ${runs.length} runs passed; median hand-over ${times[Math.floor(times.length / 2)] ?? '?'} ms after the person stopped talking`,
          ...lines,
        ].join('\n'),
      );
      if (process.env.NB_VOICE_OUT) {
        writeFileSync(process.env.NB_VOICE_OUT.replace(/(\.json)?$/, '.gpt-live.json'), JSON.stringify(rows, null, 2));
      }
      expect(passed / rows.length).toBeGreaterThanOrEqual(Number(process.env.NB_VOICE_MIN ?? 0));
    },
    30 * 60_000,
  );
});

/**
 * The same rules over what a voice model wrote in real calls: the number the hand-off is measured against. The file is
 * made from saved calls and holds real names, so it stays outside this repository.
 */
describe.skipIf(!process.env.NB_VOICE_SAVED)('instructions a voice model wrote in real calls', () => {
  it('are graded as hand-offs', () => {
    const saved = JSON.parse(readFileSync(process.env.NB_VOICE_SAVED ?? '', 'utf8')) as Array<{
      said: string;
      before?: string[];
      request: string;
    }>;
    const rows = saved.map((pair, i) => {
      const test: HandoffCase = {
        id: `saved-${i + 1}`,
        said: pair.said,
        before: (pair.before ?? []).map(text => ({ who: 'you' as const, text })),
        expect: 'pass-on',
      };
      return { ...pair, ...grade(test, { handed: [pair.request], spoke: '' }) };
    });
    const passed = rows.filter(r => r.pass).length;
    const count = (reason: string) => rows.filter(r => r.why.some(w => w.startsWith(reason))).length;
    console.log(
      `${passed} of ${rows.length} saved instructions pass; ${count('added words')} added words nobody said, ${count('added an address')} added an address, ${count('left out')} left out what was just said`,
    );
    if (process.env.NB_VOICE_OUT) {
      writeFileSync(process.env.NB_VOICE_OUT.replace(/(\.json)?$/, '.saved.json'), JSON.stringify(rows, null, 2));
    }
    expect(rows.length).toBeGreaterThan(0);
  });
});
