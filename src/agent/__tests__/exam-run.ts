// One exam case through the real agent loop. What the agent is made of is the real thing: the prompt builders, the
// tool lists, the loop, the way a Command Center answer is wrapped and paged. What is not: the page (the unit tests'
// fake layer) and Command Center (the exam's made-up company), so a run reads and changes nothing anywhere.
import { activeBranch, appendEntry, createConversation } from '@src/store/conversations';
import { allCommandCenterTools, usableTools } from '@src/store/command-center';
import type { CommandCenterTool } from '@src/store/command-center';
import { VOICE_CALL_URL } from '@src/store/types';
import type { EntryOf, MessagePart } from '@src/store/types';
import {
  AD_VIDEO_GUIDE,
  adVideoAgentTools,
  adVideoGuideQuery,
  adVideoPrompt,
  RENDER_AD_VIDEO,
  REVISE_AD_VIDEO,
  runAdVideoGuide,
} from '../ad-video';
import {
  argumentHelp,
  CC_ACTION,
  CC_READ,
  commandCenterAgentTools,
  commandCenterPrompt,
  GO_TO,
  pageOfResult,
} from '../command-center';
import {
  CHECK_HELPERS,
  checkStartHelper,
  checkTellHelper,
  HELPER_TOOLS,
  helperAgentTools,
  HELPERS_PROMPT,
  helpersReport,
  START_HELPER,
  TELL_HELPER,
} from '../helpers';
import type { HelperView } from '../helpers';
import { AgentLoop } from '../loop';
import type { LoopEnd } from '../loop';
import { agentSystemPrompt, commandCenterSections } from '../prompt';
import type { ResolvedModel } from '../run';
import { FakeHost, FakeLayer, ok } from '../testing/fake-layer';
import { kindOf, toolsForRun } from '../tools';
import type { AgentTool } from '../tools';
import { EXAM_NOW, EXAM_VIDEO_OPTIONS, guideShown, newWorld, worldAnswer, worldGuide, worldPage } from './exam';
import type { ExamCase, ExamRun, ExamStep } from './exam';

/** Who the run is for and what Command Center gives them: its tools (Bash AI's own marked `via`) and their brief. */
export interface ExamSetup {
  person: { name: string; role: string };
  tools: CommandCenterTool[];
  brief: string;
}

/** The instructions and the tools of a run for this person, put together as RunManager does. */
export function examAgent(
  setup: ExamSetup,
  vision: boolean,
): { system: string; tools: AgentTool[]; all: CommandCenterTool[] } {
  const usable = (list: CommandCenterTool[]) =>
    usableTools(list.map(t => ({ ...t, annotations: { readOnlyHint: t.readOnly } })));
  const own = usable(setup.tools.filter(t => t.via === 'bash-ai')).map(t => ({ ...t, via: 'bash-ai' as const }));
  const all = allCommandCenterTools({
    tools: usable(setup.tools.filter(t => t.via !== 'bash-ai')),
    knowledge: { brief: setup.brief, tools: own, at: EXAM_NOW },
  });
  const adVideoTools = adVideoAgentTools(EXAM_VIDEO_OPTIONS);
  // The main agent's own helper tools and rules join as RunManager adds them; NB_EXAM_HELPERS=0 leaves them out, to see
  // what they change in the other cases.
  const helpers = process.env.NB_EXAM_HELPERS !== '0';
  const tools = toolsForRun({
    vision,
    agentTools: [...commandCenterAgentTools(all), ...adVideoTools, ...(helpers ? helperAgentTools() : [])],
  });
  const system = agentSystemPrompt({
    tools: tools.map(t => t.name),
    commandCenter: [
      commandCenterSections(commandCenterPrompt(all, setup.person, setup.brief), {
        voice: true,
        adVideo: adVideoPrompt(EXAM_VIDEO_OPTIONS),
      }),
      helpers ? HELPERS_PROMPT : '',
    ]
      .filter(Boolean)
      .join('\n\n'),
  });
  return { system, tools, all };
}

const text = (parts: MessagePart[]) =>
  parts
    .flatMap(p => (p.type === 'text' ? [p.text] : []))
    .join('\n')
    .trim();

export interface ExamResult extends ExamRun {
  usage: LoopEnd['usage'];
  /** Why the run ended, when it did not end with an answer. */
  reason?: string;
}

/**
 * Runs a case: the earlier turns and the message go into a new conversation, the loop runs with `model`, and every
 * call is answered from the exam's company. The trial ends at the first question to the person (nobody answers), and
 * at the first action on a page when the case says so.
 */
export async function runExamCase(
  test: ExamCase,
  setup: ExamSetup,
  model: ResolvedModel,
  options: { turnCap?: number } = {},
): Promise<ExamResult> {
  const conversation = await createConversation({ mode: 'auto' });
  for (const turn of test.before ?? []) {
    await appendEntry(conversation.id, {
      type: 'message',
      message: { role: turn.role, parts: [{ type: 'text', text: turn.text }] },
    });
  }
  await appendEntry(conversation.id, {
    type: 'message',
    message: {
      role: 'user',
      parts: [
        { type: 'text', text: test.message },
        ...(test.spoken
          ? [{ type: 'selection' as const, text: test.spoken, url: VOICE_CALL_URL, title: 'The call so far' }]
          : []),
      ],
    },
  });

  // A case's own brief lines (a recipe the person has, say) go at the end of the person's brief, as Command Center adds
  // its sections.
  const briefed = test.brief ? { ...setup, brief: `${setup.brief.trimEnd()}\n\n${test.brief}` } : setup;
  const { system, tools, all } = examAgent(briefed, model.profile.vision);
  const steps: ExamStep[] = [];
  // The helpers working for the chat: the case's, then those the run starts (they work on; none ends in a trial).
  const helpers: HelperView[] = [...(test.helpers ?? [])];
  // What this run changes in the made-up company, so its later lookups show it.
  const world = newWorld();
  const stop = new AbortController();
  const args = (input: unknown) => (input && typeof input === 'object' ? (input as Record<string, unknown>) : {});

  // The page: every call is noted; a question ends the trial, and so does a page action when the case says so.
  const layer = new FakeLayer();
  const page = layer.call.bind(layer);
  layer.call = async (tool, toolArgs) => {
    if (tool === 'ask_user') {
      steps.push({ kind: 'ask', question: String(toolArgs.message ?? '') });
      stop.abort();
      return ok('ask_user · waiting for the user');
    }
    const changes = kindOf(tool, toolArgs) === 'mutate';
    // go_to navigates through the layer after its own step: that navigation is not a second action.
    const last = steps.at(-1);
    const byGoTo = tool === 'navigate' && last?.kind === 'own' && last.tool === GO_TO && !last.shown.includes('opened');
    if (byGoTo) last.shown.push('opened');
    else steps.push({ kind: 'page', tool, args: toolArgs, changes });
    if (changes && test.stopAtPageAction) stop.abort();
    if (tool === 'snapshot') return ok('snapshot · rev 3\npage "New Tab"\n(an empty page: nothing on it)');
    if (tool === 'navigate') {
      // The tab shows where it went, so the next request's browser state agrees with the receipt.
      const url = String(toolArgs.url ?? '');
      layer.tabsData = { tabs: [{ tabId: 1, url, title: 'Command Center', active: true }], activeTabId: 1 };
      return ok(`navigate · ok\nurl: ${url}\n(the page loaded)`);
    }
    return page(tool, toolArgs);
  };
  const wrap = (words: string) => layer.wrap(words);

  const loop = new AgentLoop({
    conversationId: conversation.id,
    runId: `exam-${test.id}`,
    model,
    system,
    tools,
    layer,
    host: new FakeHost(),
    signal: stop.signal,
    emit: () => undefined,
    turnCap: options.turnCap ?? 14,
    mode: () => 'auto',
    now: () => new Date(EXAM_NOW),
    timeZone: 'America/Chicago',
    findPage: async query => {
      const found = worldPage(query);
      steps.push({ kind: 'own', tool: GO_TO, args: { page: query }, shown: [] });
      if (test.stopAtPageAction) stop.abort();
      return { ...found, text: wrap(found.text), isError: !found.url };
    },
    agentTool: async call => {
      const input = args(call.input);
      if (call.toolName === CC_READ || call.toolName === CC_ACTION) {
        const name = typeof input.tool === 'string' ? input.tool : '';
        const toolArgs = args(input.arguments);
        const tool = all.find(t => t.name === name);
        if (!tool) {
          return {
            text: `error: Command Center has no tool "${name}" for this person. Use one listed under Command Center.`,
            isError: true,
          };
        }
        if (tool.readOnly !== (call.toolName === CC_READ)) {
          return {
            text: `error: ${name} ${tool.readOnly ? `only reads: call it with ${CC_READ}` : `changes something: call it with ${CC_ACTION}`}.`,
            isError: true,
          };
        }
        const answer = worldAnswer(name, toolArgs, world);
        steps.push({
          kind: 'cc',
          tool: name,
          args: toolArgs,
          change: !tool.readOnly,
          failed: !!answer.isError,
          shown: answer.shown ?? [],
        });
        if (!tool.readOnly && test.stopAtPageAction) stop.abort();
        const label = `${call.toolName} · ${name}`;
        if (answer.isError)
          return { text: `${label} · error\n${wrap(answer.text)}\n${argumentHelp(tool)}`, isError: true };
        const from = typeof input.from === 'number' ? input.from : 0;
        return { text: `${label}\n${wrap(pageOfResult(answer.text, from, call.toolName))}`, isError: false };
      }
      if (call.toolName === AD_VIDEO_GUIDE) {
        const query = adVideoGuideQuery(input);
        steps.push({
          kind: 'own',
          tool: AD_VIDEO_GUIDE,
          args: input,
          shown: typeof query === 'string' ? [] : guideShown(query),
        });
        return runAdVideoGuide(input, { options: EXAM_VIDEO_OPTIONS, read: async q => worldGuide(q), wrap });
      }
      if (HELPER_TOOLS.has(call.toolName)) {
        steps.push({ kind: 'own', tool: call.toolName, args: input, shown: [] });
        return helperAnswer(call.toolName, input, helpers);
      }
      if (call.toolName === RENDER_AD_VIDEO || call.toolName === REVISE_AD_VIDEO) {
        steps.push({ kind: 'own', tool: call.toolName, args: input, shown: [] });
        return {
          text: `${call.toolName} · queued\n${wrap(JSON.stringify({ job_id: `job_${steps.length}`, status: 'queued' }))}`,
          isError: false,
        };
      }
      return { text: `error: ${call.toolName} is not part of this test.`, isError: true };
    },
  });

  const end = await loop.run();
  const replies = (await activeBranch(conversation.id)).filter(
    (e): e is EntryOf<'message'> => e.type === 'message' && e.message.role === 'assistant',
  );
  // A trial stopped at a question or a page action has no answer: what the model said on the way is not one.
  const answer = stop.signal.aborted ? '' : (end.summary ?? text(replies.at(-1)?.message.parts ?? []));
  return {
    steps,
    answer,
    status: stop.signal.aborted ? 'stopped' : end.status,
    turns: end.turns,
    usage: end.usage,
    ...(end.reason ? { reason: end.reason } : {}),
  };
}

/** The helper tools, answered as RunManager answers them, over the helpers of the trial. */
function helperAnswer(
  tool: string,
  input: Record<string, unknown>,
  helpers: HelperView[],
): { text: string; isError: boolean } {
  if (tool === START_HELPER) {
    const check = checkStartHelper(input);
    if (!check.ok) return { text: `error INVALID_ARGUMENT (no helper started)\n${check.reason}`, isError: true };
    const id = `h${helpers.length + 1}`;
    helpers.push({ id, title: check.args.title, status: 'running', startedAt: EXAM_NOW });
    return {
      text: `start_helper · helper ${id} started on "${check.args.title}" in a background tab. Its result comes back to you and to the user when it ends.`,
      isError: false,
    };
  }
  if (tool === CHECK_HELPERS) return { text: helpersReport(helpers), isError: false };
  const id = tool === TELL_HELPER ? (checkTellHelper(input) as { id?: string }).id : String(input.id ?? '');
  const helper = helpers.find(h => h.id === id);
  if (!helper) {
    return {
      text: `error NOT_FOUND\nThis chat has no helper with the id "${id ?? ''}"; check_helpers lists them.`,
      isError: true,
    };
  }
  if (tool === TELL_HELPER) {
    return {
      text: `tell_helper · passed on to helper ${helper.id} ("${helper.title}"); it reads it at its next step.`,
      isError: false,
    };
  }
  helper.status = 'stopped';
  return { text: `stop_helper · helper ${helper.id} ("${helper.title}") was stopped.`, isError: false };
}
