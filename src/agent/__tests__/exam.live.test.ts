// @vitest-environment node
// The main agent's exam against a real model, with the instructions and tools a real run has. Run by hand, never as a
// gate, before and after a change to the agent's instructions or to how Command Center's tools answer:
//   NB_LIVE=1 NB_EXAM_SETUP=<file> corepack pnpm vitest run src/agent/__tests__/exam.live.test.ts
// The key comes from the environment (ANTHROPIC_API_KEY) and is never written anywhere.
//   NB_EXAM_SETUP=<file>   { person, tools, brief }: the real tool list and one person's brief, written by Command
//                          Center's scripts/bash-ai-exam-setup.ts. It holds company data: keep it outside this (public)
//                          repository. Without it the exam does not run.
//   NB_EXAM_MODEL=claude-opus-5-5   NB_EXAM_EFFORT=xhigh   the company's model and effort, by default
//   NB_EXAM_ONLY=id,id     some cases
//   NB_EXAM_TRIALS=1       each case that many times (default 2, Aaron 2026-12-02); a case passes only when every run does
//   NB_EXAM_PARALLEL=3     cases at once, after the first (which fills the prompt cache for the rest)
//   NB_EXAM_HELPERS=0      without the helper tools and rules, to see what they change
//   NB_EXAM_OUT=<file>     every run as JSON: steps, answer, grade, tokens. Answers can quote the brief: keep it out too.
// Nothing real is read or changed: the page is the tests' fake one and Command Center is the exam's made-up company.
// Each run costs model tokens: about fifteen cases of three to eight requests, most of them read from the prompt cache.
import 'fake-indexeddb/auto';
import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createModel, REASONING_EFFORTS, resolveProfile } from '@src/llm';
import type { ReasoningEffort } from '@src/llm';
import type { ResolvedModel } from '../run';
import { EXAM_CASES, grade } from './exam';
import type { ExamCase } from './exam';
import { examAgent, runExamCase } from './exam-run';
import type { ExamResult, ExamSetup } from './exam-run';

const live = process.env.NB_LIVE === '1' && !!process.env.NB_EXAM_SETUP;
const modelName = process.env.NB_EXAM_MODEL ?? 'claude-opus-5-5';
const effort = (process.env.NB_EXAM_EFFORT ?? 'xhigh') as ReasoningEffort;
const trials = Math.max(1, Number(process.env.NB_EXAM_TRIALS ?? 2) || 2);
const parallel = Math.max(1, Number(process.env.NB_EXAM_PARALLEL ?? 3) || 1);
const only = (process.env.NB_EXAM_ONLY ?? '').split(',').filter(Boolean);
const cases = EXAM_CASES.filter(c => !only.length || only.includes(c.id));

interface Graded {
  id: string;
  trial: number;
  pass: boolean;
  why: string[];
  seconds: number;
  result: ExamResult;
}

function modelFor(): ResolvedModel {
  const profile = resolveProfile({ kind: 'anthropic', modelName });
  const chat = createModel({
    kind: 'anthropic',
    modelName,
    apiKey: process.env.ANTHROPIC_API_KEY,
    maxOutputTokens: profile.maxOutput,
  });
  return { ref: { providerId: 'anthropic', model: modelName }, chat, profile, reasoning: effort };
}

/** A step as one short line, for the report. */
function line(step: ExamResult['steps'][number]): string {
  if (step.kind === 'ask') return `ask: ${step.question.replace(/\s+/g, ' ').slice(0, 160)}`;
  const args = JSON.stringify(step.args).slice(0, 140);
  return `${step.kind === 'cc' && step.failed ? 'FAILED ' : ''}${step.tool} ${args}`;
}

describe.skipIf(!live)('the main agent’s exam', () => {
  it(
    `${modelName} at ${effort} effort, ${cases.length} cases`,
    async () => {
      expect(process.env.ANTHROPIC_API_KEY, 'no ANTHROPIC_API_KEY').toBeTruthy();
      expect(REASONING_EFFORTS, `NB_EXAM_EFFORT ${effort}`).toContain(effort);
      const setup = JSON.parse(readFileSync(process.env.NB_EXAM_SETUP as string, 'utf8')) as ExamSetup;
      const model = modelFor();
      const { system, tools, all } = examAgent(setup, model.profile.vision);
      console.info(
        `instructions ${system.length} characters, ${tools.length} tools, ${all.length} Command Center tools, for the ${setup.person.role} role`,
      );

      const graded: Graded[] = [];
      const one = async (test: ExamCase, trial: number) => {
        const started = Date.now();
        const result = await runExamCase(test, setup, model);
        const { pass, why } = grade(test, result);
        graded.push({ id: test.id, trial, pass, why, seconds: Math.round((Date.now() - started) / 1000), result });
        console.info(
          [
            `${pass ? 'PASS' : 'FAIL'} ${test.id}${trials > 1 ? ` #${trial}` : ''} (${result.status}, ${result.turns} turns, ${Math.round((Date.now() - started) / 1000)} s)`,
            ...why.map(w => `   ✗ ${w}`),
            ...result.steps.map(s => `   · ${line(s)}`),
            ...(result.reason ? [`   ended: ${result.reason}`] : []),
            ...(result.answer ? [`   → ${result.answer.replace(/\s+/g, ' ').slice(0, 300)}`] : []),
          ].join('\n'),
        );
      };
      const queue = cases.flatMap(test => Array.from({ length: trials }, (_, i) => ({ test, trial: i + 1 })));
      // The first run alone: it writes the instructions to the prompt cache, and the others read them from it.
      const head = queue.shift();
      if (head) await one(head.test, head.trial);
      await Promise.all(
        Array.from({ length: parallel }, async () => {
          for (let next = queue.shift(); next; next = queue.shift()) await one(next.test, next.trial);
        }),
      );

      const passed = cases.filter(c => graded.filter(g => g.id === c.id).every(g => g.pass));
      const sum = (key: 'input' | 'output' | 'cacheRead' | 'cacheWrite') =>
        graded.reduce((total, g) => total + (g.result.usage[key] ?? 0), 0);
      const tokens = {
        input: sum('input'),
        output: sum('output'),
        cacheRead: sum('cacheRead'),
        cacheWrite: sum('cacheWrite'),
      };
      console.info(
        `\n${passed.length} of ${cases.length} cases pass (${modelName}, ${effort}${trials > 1 ? `, ${trials} runs each` : ''}).` +
          `\nFailed: ${
            cases
              .filter(c => !passed.includes(c))
              .map(c => c.id)
              .join(', ') || 'none'
          }` +
          `\nTokens: ${JSON.stringify(tokens)}`,
      );
      if (process.env.NB_EXAM_OUT) {
        writeFileSync(
          process.env.NB_EXAM_OUT,
          JSON.stringify(
            { model: modelName, effort, trials, passed: passed.map(c => c.id), tokens, runs: graded },
            null,
            1,
          ),
        );
      }
      // A measurement, not a gate: the score is in the report. Only a run that did not happen fails here.
      expect(graded.length).toBe(cases.length * trials);
      expect(graded.filter(g => g.result.status === 'failed').map(g => `${g.id}: ${g.result.reason}`)).toEqual([]);
    },
    45 * 60_000,
  );
});
