// Fixture server for the browser control layer. node:http only.
//
// It listens on every loopback address, so the same pages answer on three sites:
//   http://localhost:8787   the main site
//   http://127.0.0.1:8787   a second site: frames from it are cross-site, and it plays the denied site
//   http://[::1]:8787       a third site, for frames nested two deep across sites
//
// Endpoints
//   GET  /<file>                  static pages from fixtures/pages
//   GET  /redirect?to=<url>       302 to <url>; every hop is counted
//   POST /submit                  accepts a form post and records its body
//   GET  /api/slow?ms=<n>         answers after n ms (max 30 s)
//   GET  /__requests              request counters per host, method and path, and recorded posts
//   POST /__reset                 clears the counters
//   GET  /__autorun/job           the next queued autorun job, once (204 when none)
//   POST /__autorun/progress      one check report from an autorun build
//   POST /__autorun/report        the final reports of an autorun build
//   POST /__llm/v1/chat/completions  a fake OpenAI-compatible model: streams the next scripted reply, or echoes
//   GET  /__llm/v1/models         lists the fake model, and one whose entry states its facts
//                                 (refused with a 401, as a wrong key is, for the key `wrong-key`)
//   POST /__llm/v1/audio/transcriptions  a fake OpenAI voice model: answers a fixed sentence for any WAV recording
//   GET  /__llm/transcriptions    what the fake voice model received (model, language, file type, size), newest last
//   POST /__llm/script            replaces the queue of scripted replies ({ replies: [...], rejectReasoning? }); with
//                                 rejectReasoning, a request that carries reasoning_effort is refused with a 400 that
//                                 names the field and takes no reply; with maxTokens, a request whose max_tokens is
//                                 above it is refused with a 400 that names max_tokens and takes no reply; with
//                                 contextLimit, a request whose messages, tools and max_tokens come to more tokens
//                                 (characters / 4) is refused as vLLM does, stating the limit. A reply's
//                                 reasoningTokens go in its usage
//   GET  /__llm/requests          the requests the fake model received (newest last)
//   POST /__llm/reset             clears the queue and the recorded requests
//   GET  /download?name=<file>    a small text file sent as an attachment (GET or POST), for the download report
//   GET  /__llm/api/ps            Ollama's list of loaded models: the fake model with a 12,288-token context
//   /__cc/api/ai-browser/comments…   a stand-in for Command Center's page comments (the `page-comments` check): the
//                                 same paths and answers as kinetic-command-center's /api/ai-browser/comments, kept in
//                                 memory, for the person whose token is "fixture-token"
//   POST|GET /__cc/api/ai-browser/comments/<id>/picture   a comment's own picture (a JPEG)
//   GET  /__cc/page-review/<id>   the page a share link opens
//   POST /__cc/reset              forgets every comment and link;  GET /__cc/state  what it holds
//   POST /__cc/slow { ms }        a new comment takes that long to be kept, as on a real connection (0: at once)
//   POST /__cc/from-teammate { pageUrl, pageTitle?, body, anchorOf? }   the teammate makes a comment and sends it to
//                                 the person signed in (on the element of comment `anchorOf`, when named)
//   /__cc/api/ai-browser/automations…   a stand-in for Command Center's automations (the `automations` check), with its
//                                 paths and answers, kept in memory. Nothing runs by itself:
//   POST /__cc/automation-run { id, result, waiting? }   a run of that one ends with this result; each of `waiting`
//                                 ({ what, lines }) is a change that waits for the person's OK
//   POST /__posthog/i/v0/e/       a fake PostHog capture endpoint for analytics: records each event; answers 503 while
//                                 failures are queued
//   GET  /__posthog/events        the events it received, oldest first
//   POST /__posthog/reset         clears them; { fail: n } makes the next n events fail
//   GET  /__live/keys             provider keys from this process's environment, only when NB_LIVE=1 (for the
//                                 live provider check; keys are never written to a file)
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { EventEmitter } from 'node:events';

export const PORT = Number(process.env.FIXTURE_PORT ?? 8787);
const PAGES = resolve(import.meta.dirname, 'pages');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

/** Counters keyed by "host method path". Internal /__ endpoints are not counted. */
const counters = new Map();
const posts = [];
const autorunJobs = [];
/** The fake model: replies to give, in order, and the requests it received. */
const llm = { replies: [], requests: [], transcriptions: [], rejectReasoning: false, maxTokens: 0, contextLimit: 0 };
/** The fake PostHog: the events it received, and how many more to refuse. */
const posthog = { events: [], fail: 0 };
export const autorunEvents = new EventEmitter();

export function queueAutorunJob(job) {
  autorunJobs.push(job);
}

function count(req, path) {
  const key = `${req.headers.host} ${req.method} ${path}`;
  counters.set(key, (counters.get(key) ?? 0) + 1);
}

function readBody(req) {
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function send(res, status, body, headers = {}) {
  const payload = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body, null, 2);
  res.writeHead(status, {
    'content-type': typeof body === 'object' && !Buffer.isBuffer(body) ? TYPES['.json'] : TYPES['.html'],
    'cache-control': 'no-store',
    'access-control-allow-origin': '*',
    ...headers,
  });
  res.end(payload);
}

async function serveStatic(res, path) {
  const relative = normalize(decodeURIComponent(path)).replace(/^([/\\])+/, '');
  let file = join(PAGES, relative || 'index.html');
  if (!file.startsWith(PAGES)) return send(res, 403, 'forbidden');
  try {
    if ((await stat(file)).isDirectory()) file = join(file, 'index.html');
    const body = await readFile(file);
    send(res, 200, body, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
  } catch {
    send(res, 404, `<h1>Not found</h1><p>${path}</p>`);
  }
}

async function handle(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const path = url.pathname;

  if (req.method === 'OPTIONS') return send(res, 204, '');

  if (path.startsWith('/__')) {
    if (path === '/__requests') {
      const requests = [...counters].map(([key, n]) => {
        const [host, method, p] = key.split(' ');
        return { host, method, path: p, count: n };
      });
      return send(res, 200, { requests, posts });
    }
    if (path === '/__reset' && req.method === 'POST') {
      counters.clear();
      posts.length = 0;
      return send(res, 200, { ok: true });
    }
    if (path === '/__autorun/job') {
      const job = autorunJobs.shift();
      return job ? send(res, 200, job) : send(res, 204, '');
    }
    if (path.startsWith('/__autorun/') && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)) || '{}');
      autorunEvents.emit(path.slice('/__autorun/'.length), body);
      return send(res, 200, { ok: true });
    }
    if (path.startsWith('/__llm/')) return handleLlm(req, res, path);
    if (path.startsWith('/__cc/')) return handleCommandCenter(req, res, url);
    if (path === '/__posthog/i/v0/e/' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)) || '{}');
      if (posthog.fail > 0) {
        posthog.fail--;
        return send(res, 503, { error: 'failing on purpose' });
      }
      posthog.events.push(body);
      return send(res, 200, { status: 1 });
    }
    if (path === '/__posthog/events') return send(res, 200, posthog.events);
    if (path === '/__posthog/reset' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)) || '{}');
      posthog.events.length = 0;
      posthog.fail = Number(body.fail ?? 0);
      return send(res, 200, { ok: true });
    }
    if (path === '/__live/keys') {
      if (process.env.NB_LIVE !== '1') return send(res, 403, { error: 'set NB_LIVE=1' });
      const env = process.env;
      return send(res, 200, {
        anthropic: env.ANTHROPIC_API_KEY,
        openai: env.OPENAI_API_KEY,
        gemini: env.GEMINI_API_KEY ?? env.GOOGLE_GENERATIVE_AI_API_KEY,
        openrouter: env.OPENROUTER_API_KEY,
      });
    }
    return send(res, 404, { error: 'unknown endpoint' });
  }

  count(req, path);

  if (path === '/redirect') {
    const to = url.searchParams.get('to');
    if (!to) return send(res, 400, 'missing ?to=');
    return send(res, 302, '', { location: to });
  }
  if (path === '/submit') {
    if (req.method !== 'POST') return send(res, 405, 'POST only');
    const body = await readBody(req);
    posts.push({ host: req.headers.host, body, at: new Date().toISOString() });
    return send(res, 200, `<!doctype html><title>Submitted</title><h1>Submitted</h1><pre>${escapeHtml(body)}</pre>`);
  }
  // A file the page downloads: sent as an attachment, by GET or by a form's POST.
  if (path === '/download') {
    const name = (url.searchParams.get('name') ?? 'nb-dl-report.txt').replace(/[^\w.-]/g, '_');
    if (req.method === 'POST') await readBody(req);
    res.writeHead(200, {
      'content-type': 'text/plain; charset=utf-8',
      'content-disposition': `attachment; filename="${name}"`,
      'cache-control': 'no-store',
    });
    return res.end(`A file the fixture server sent: ${name}\n`);
  }
  if (path === '/api/slow') {
    const ms = Math.min(Number(url.searchParams.get('ms') ?? 1000), 30_000);
    await new Promise(r => setTimeout(r, ms));
    return send(res, 200, { ok: true, ms });
  }
  return serveStatic(res, path);
}

// A fake OpenAI-compatible model, so the extension's provider path can be checked with no network and no key.
// A scripted reply is { text?, toolCalls?: [{ name, input, cutAt?, writeMs? }], finish?, status?, error?, delayMs?,
// quietMs?, reasoning?, drop?, when? }. `reasoning` is streamed before the text; `quietMs` is a silence after the reply
// has begun, as a long thought is; `cutAt` ends a tool call's input after that many characters and `writeMs` is how long
// writing it takes; `drop` closes the connection where the reply would have ended, without an end. A reply with `when`
// goes only to a request whose messages contain that text, so two runs at once (a main agent and its helper) each get
// their own replies; the others go in order, to any request.
async function handleLlm(req, res, path) {
  if (path === '/__llm/script' && req.method === 'POST') {
    const script = JSON.parse((await readBody(req)) || '{}');
    llm.replies = script.replies ?? [];
    llm.rejectReasoning = !!script.rejectReasoning;
    llm.maxTokens = Number(script.maxTokens) || 0;
    llm.contextLimit = Number(script.contextLimit) || 0;
    return send(res, 200, { ok: true, queued: llm.replies.length });
  }
  if (path === '/__llm/reset' && req.method === 'POST') {
    llm.replies = [];
    llm.requests = [];
    llm.transcriptions = [];
    llm.rejectReasoning = false;
    llm.maxTokens = 0;
    llm.contextLimit = 0;
    return send(res, 200, { ok: true });
  }
  if (path === '/__llm/transcriptions') return send(res, 200, llm.transcriptions);
  if (path === '/__llm/v1/audio/transcriptions' && req.method === 'POST') {
    // Multipart form data, read as bytes and split at its boundary; the file must be 16 kHz mono 16-bit PCM WAV.
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const boundary = /boundary=(?:"([^"]+)"|([^;]+))/.exec(req.headers['content-type'] ?? '');
    const parts = boundary
      ? body
          .toString('latin1')
          .split(`--${boundary[1] ?? boundary[2]}`)
          .slice(1, -1)
          .map(part => {
            const end = part.indexOf('\r\n\r\n');
            return { headers: part.slice(2, end), value: part.slice(end + 4, -2) };
          })
      : [];
    const part = name => parts.find(p => new RegExp(`name="${name}"`).test(p.headers));
    const file = part('file');
    const wav = Buffer.from(file?.value ?? '', 'latin1');
    const header =
      wav.length >= 44
        ? {
            riff: wav.toString('ascii', 0, 4) === 'RIFF' && wav.readUInt32LE(4) === wav.length - 8,
            wave: wav.toString('ascii', 8, 16) === 'WAVEfmt ' && wav.readUInt32LE(16) === 16,
            pcm: wav.readUInt16LE(20) === 1 && wav.readUInt32LE(28) === 32000 && wav.readUInt16LE(32) === 2,
            channels: wav.readUInt16LE(22),
            sampleRate: wav.readUInt32LE(24),
            bits: wav.readUInt16LE(34),
            data: wav.toString('ascii', 36, 40) === 'data' && wav.readUInt32LE(40) === wav.length - 44,
          }
        : null;
    const valid =
      !!header &&
      header.riff &&
      header.wave &&
      header.pcm &&
      header.data &&
      (wav.length - 44) % 2 === 0 &&
      /audio\/wav/.test(file?.headers ?? '') &&
      header.channels === 1 &&
      header.sampleRate === 16000 &&
      header.bits === 16;
    llm.transcriptions.push({
      model: part('model')?.value ?? null,
      language: part('language')?.value ?? null,
      responseFormat: part('response_format')?.value ?? null,
      timestamps: parts.some(p => /name="timestamp_granularities/.test(p.headers)),
      fileType: /Content-Type: ([^\r]+)/i.exec(file?.headers ?? '')?.[1] ?? null,
      wav: valid,
      seconds: valid ? (wav.length - 44) / 32000 : 0,
    });
    if (!valid) return send(res, 400, { error: { message: 'not a 16 kHz mono 16-bit WAV recording' } });
    return send(res, 200, { text: 'Book a table for two at seven.' });
  }
  if (path === '/__llm/requests') return send(res, 200, llm.requests);
  if (path === '/__llm/api/ps') return send(res, 200, { models: [{ name: 'fixture-model', context_length: 12288 }] });
  if (path === '/__llm/v1/models' && req.headers.authorization === 'Bearer wrong-key')
    return send(res, 401, { error: { message: 'Incorrect API key provided' } });
  if (path === '/__llm/v1/models')
    return send(res, 200, {
      object: 'list',
      data: [
        { id: 'fixture-model', object: 'model' },
        // A model whose entry states facts, as Kimi's list does.
        {
          id: 'fixture-model-info',
          object: 'model',
          context_length: 65536,
          supports_image_in: true,
          supports_reasoning: true,
        },
      ],
    });
  if (path !== '/__llm/v1/chat/completions' || req.method !== 'POST')
    return send(res, 404, { error: 'unknown endpoint' });
  const body = JSON.parse((await readBody(req)) || '{}');
  llm.requests.push(body);
  const lastUser = [...(body.messages ?? [])].reverse().find(m => m.role === 'user');
  const userText = Array.isArray(lastUser?.content)
    ? lastUser.content.map(p => p.text ?? '').join(' ')
    : String(lastUser?.content ?? '');
  if (llm.rejectReasoning && body.reasoning_effort !== undefined) {
    return send(res, 400, {
      error: { message: 'Unrecognized request argument supplied: reasoning_effort', type: 'invalid_request_error' },
    });
  }
  const asked = body.max_tokens ?? body.max_completion_tokens;
  if (llm.maxTokens && asked > llm.maxTokens) {
    return send(res, 400, {
      error: {
        message: `max_tokens is too large: ${asked}. This model supports at most ${llm.maxTokens} completion tokens, whereas you provided ${asked}.`,
        type: 'invalid_request_error',
      },
    });
  }
  if (llm.contextLimit) {
    const input = Math.ceil((JSON.stringify(body.messages ?? []).length + JSON.stringify(body.tools ?? []).length) / 4);
    if (input + (asked ?? 0) > llm.contextLimit) {
      return send(res, 400, {
        error: {
          message: `This model's maximum context length is ${llm.contextLimit} tokens. However, you requested ${input + (asked ?? 0)} tokens (${input} in the messages, ${asked ?? 0} in the completion). Please reduce the length of the messages or completion.`,
          type: 'invalid_request_error',
        },
      });
    }
  }
  const sent = JSON.stringify(body.messages ?? []);
  const at = llm.replies.findIndex(r => !r.when || sent.includes(r.when));
  const reply = (at >= 0 ? llm.replies.splice(at, 1)[0] : undefined) ?? { text: `You said: ${userText}` };
  if (reply.delayMs) await new Promise(r => setTimeout(r, reply.delayMs));
  if (reply.status) return send(res, reply.status, { error: { message: reply.error ?? `HTTP ${reply.status}` } });
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-store',
    'access-control-allow-origin': '*',
  });
  const chunk = (delta, finish = null, usage) =>
    `data: ${JSON.stringify({
      id: 'fx',
      object: 'chat.completion.chunk',
      created: 0,
      model: body.model,
      choices: [{ index: 0, delta, finish_reason: finish }],
      ...(usage ? { usage } : {}),
    })}\n\n`;
  res.write(chunk({ role: 'assistant' }));
  const text = reply.text ?? '';
  for (const piece of (reply.reasoning ?? '').match(/[\s\S]{1,24}/g) ?? []) {
    res.write(chunk({ reasoning_content: piece }));
    await new Promise(r => setTimeout(r, 15));
  }
  if (reply.quietMs) await new Promise(r => setTimeout(r, reply.quietMs));
  // A few deltas, so streaming is exercised.
  for (const piece of text.match(/[\s\S]{1,12}/g) ?? []) {
    res.write(chunk({ content: piece }));
    await new Promise(r => setTimeout(r, 15));
  }
  for (const [index, call] of (reply.toolCalls ?? []).entries()) {
    const input = JSON.stringify(call.input ?? {}).slice(0, call.cutAt);
    // In pieces when it is cut or written slowly, as a model writes it; whole otherwise.
    const slow = call.cutAt || call.writeMs;
    const pieces = slow ? (input.match(/[\s\S]{1,24}/g) ?? ['']) : [input];
    for (const [i, piece] of pieces.entries()) {
      const head = i ? {} : { id: call.id ?? `call_${index + 1}`, type: 'function' };
      const fn = { ...(i ? {} : { name: call.name }), arguments: piece };
      res.write(chunk({ tool_calls: [{ index, ...head, function: fn }] }));
      if (slow) await new Promise(r => setTimeout(r, call.writeMs ? call.writeMs / pieces.length : 15));
    }
  }
  if (reply.drop) return void res.destroy();
  const finish = reply.finish ?? (reply.toolCalls?.length ? 'tool_calls' : 'stop');
  const promptChars = JSON.stringify(body.messages ?? []).length;
  res.write(
    chunk({}, finish, {
      prompt_tokens: Math.ceil(promptChars / 4),
      completion_tokens: Math.ceil(text.length / 4) + 1 + (reply.reasoningTokens ?? 0),
      ...(reply.reasoningTokens ? { completion_tokens_details: { reasoning_tokens: reply.reasoningTokens } } : {}),
    }),
  );
  res.write('data: [DONE]\n\n');
  res.end();
}

// A stand-in for Command Center's page comments, with its paths and answers (kinetic-command-center
// src/lib/page-comments.ts and src/app/api/ai-browser/comments/**). One person is signed in; the other is a teammate
// to send to. Made-up people.
const ME = { id: 'm-self', name: 'Casey Check' };
const TEAM = [ME, { id: 'm-dev', name: 'Devon Builder' }];
/** `notices`: who Command Center would have told on Discord, and of which comments. */
const cc = { comments: [], shares: [], notices: [], made: 0 };
/** Each comment's own picture, by the comment's id (kept out of `cc`, which /__cc/state answers whole). */
const ccPictures = new Map();
/** How long a new comment takes to be kept (POST /__cc/slow): a real Command Center is a second away, not a millisecond. */
let ccSlowMs = 0;

function ccPageKey(raw) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  const path = u.pathname.replace(/\/+$/, '') || '/';
  const route = /^#!?\//.test(u.hash) ? u.hash.replace(/\?.*$/, '').replace(/\/+$/, '') : '';
  // Meta's Ads Manager has one path for every ad account: the account in the query is part of the page.
  let whose = '';
  if (/(^|\.)facebook\.com$/.test(u.hostname.toLowerCase())) {
    for (const key of ['act', 'business_id']) {
      const value = u.searchParams.get(key);
      if (value && /^[\w.-]{1,80}$/.test(value)) {
        whose = `?${key}=${value}`;
        break;
      }
    }
  }
  return `${u.host.toLowerCase()}${path}${whose}${route}`;
}

function ccView(c) {
  const a = c.anchor ?? {};
  const label = a.name || a.text;
  const kind = a.role && a.role !== 'generic' ? a.role : a.tag || 'element';
  return {
    ...c,
    on: `${a.shape ? 'an area of ' : ''}${kind}${label ? ` "${label}"` : ''}${a.heading ? ` under "${a.heading}"` : ''}`,
    picture: c.picture
      ? { path: `/api/ai-browser/comments/${c.id}/picture`, width: c.picture.width, height: c.picture.height }
      : null,
    mine: c.author.id === ME.id,
    forMe: c.assignee?.id === ME.id,
    sentByMe: c.sentById === ME.id,
    replies: c.replies.map(r => ({ ...r, mine: r.author.id === ME.id })),
    canEdit: c.author.id === ME.id,
    canRemove: c.author.id === ME.id,
  };
}

function ccShare(share) {
  const state = share.revokedAt ? 'off' : Date.parse(share.expiresAt) < Date.now() ? 'expired' : 'open';
  return {
    id: share.id,
    title: share.title,
    path: `/page-review/${share.id}`,
    state,
    comments: share.ids.length,
    pictures: state === 'open' ? share.pictures.length : 0,
    views: share.views,
    createdAt: share.createdAt,
    expiresAt: share.expiresAt,
    by: ME.name,
  };
}

// A stand-in for Command Center's automations (kinetic-command-center src/lib/automations-store.ts and
// src/app/api/ai-browser/automations/**): one it saves keeps what the person chose, and a run is one the check ends
// with /__cc/automation-run.
const jobs = { list: [], runs: [], made: 0 };

const jobNews = run => run.status !== 'running' && (run.unread || run.actions.some(a => a.status === 'waiting'));
const jobRow = ({ actions, title: _title, automationId: _of, result, pages: _pages, error: _error, ...run }) => ({
  ...run,
  waiting: actions.filter(a => a.status === 'waiting').length,
  peek: (result ?? '').split('\n')[0],
});
const jobView = job => {
  const runs = jobs.runs.filter(r => r.automationId === job.id);
  return {
    ...job,
    running: runs.some(r => r.status === 'running'),
    news: runs.filter(jobNews).length,
    runs: runs.map(jobRow),
  };
};
const jobCount = () => ({
  count: jobs.runs.filter(jobNews).length,
  running: jobs.runs.filter(r => r.status === 'running').length,
});

/** What the card shows for a request: Command Center checks more than this; the check only needs its shape. */
function jobDraft(args) {
  return {
    id: args.id ?? null,
    title: args.title,
    instructions: args.instructions,
    when: 'Every weekday at 8:00 AM Central',
    firstRun: 'Fri, Dec 18, 8:00 AM Central',
    alsoClickup: false,
    actions: (args.actions ?? []).map(a => ({
      tool: a.tool,
      label: a.tool === 'send_discord_message' ? 'Send a Discord message' : 'Create a ClickUp task',
      what: a.what,
      settled: Object.values(a.fixed ?? {}),
      choice: a.do === 'on_its_own' ? 'auto' : 'ask',
      askOnly: null,
    })),
  };
}

async function handleAutomations(req, res, rest) {
  const method = req.method;
  const data = value => send(res, 200, { data: value });
  const body = method === 'GET' || method === 'DELETE' ? {} : JSON.parse((await readBody(req)) || '{}');
  const all = text => data({ ...(text ? { text } : {}), automations: jobs.list.map(jobView) });
  const [first, id] = rest;
  if (!first && method === 'GET') return all();
  if (first === 'preview') return data({ draft: jobDraft(body.arguments) });
  if (!first && method === 'POST') {
    const draft = jobDraft(body.arguments);
    const job = { ...draft, id: `job${++jobs.made}`, status: 'active', nextRun: draft.firstRun };
    job.actions = draft.actions.map((a, i) => ({ ...a, choice: body.choices?.[i] === 'auto' ? 'auto' : 'ask' }));
    delete job.firstRun;
    jobs.list.push(job);
    return data({ id: job.id, text: `Saved "${job.title}". ${job.when}.` });
  }
  if (first === 'news') {
    if (method === 'POST') for (const run of jobs.runs) run.unread = false;
    return data(jobCount());
  }
  if (first === 'runs') {
    const run = jobs.runs.find(r => r.id === id);
    if (!run) return send(res, 404, { error: 'That result does not exist.' });
    if (method === 'GET') return data({ run: { ...jobRow(run), ...run } });
    run.unread = false;
    return data(jobCount());
  }
  if (first === 'actions') {
    const action = jobs.runs.flatMap(r => r.actions).find(a => a.id === id);
    if (!action) return send(res, 404, { error: 'That does not exist.' });
    if (action.status !== 'waiting') return send(res, 400, { error: 'That was already answered.' });
    Object.assign(action, body.approve ? { status: 'done', result: 'Made.' } : { status: 'skipped' });
    return data({ action });
  }
  const job = jobs.list.find(j => j.id === first);
  if (!job) return send(res, 404, { error: 'That automation does not exist.' });
  if (method === 'DELETE') {
    jobs.list.splice(jobs.list.indexOf(job), 1);
    jobs.runs = jobs.runs.filter(r => r.automationId !== job.id);
    return all(`Deleted "${job.title}".`);
  }
  if (method === 'PATCH') job.actions = job.actions.map((a, i) => ({ ...a, choice: body.choices[i] }));
  else if (body.do === 'run') jobs.runs.unshift(jobRun(job, { status: 'running', unread: false }));
  else {
    job.status = body.do === 'pause' ? 'paused' : 'active';
    job.nextRun = job.status === 'paused' ? '' : 'Fri, Dec 18, 8:00 AM Central';
  }
  return all('Done.');
}

function jobRun(job, more) {
  return {
    id: `run${++jobs.made}`,
    automationId: job.id,
    title: job.title,
    at: new Date().toISOString(),
    when: 'Thu, Dec 17, 8:00 AM Central',
    status: 'done',
    byHand: false,
    unread: true,
    result: null,
    error: null,
    pages: [],
    actions: [],
    ...more,
  };
}

function endJobRun(input) {
  const job = jobs.list.find(j => j.id === input.id);
  const going = jobs.runs.find(r => r.automationId === input.id && r.status === 'running');
  const run = going ?? jobRun(job, {});
  if (!going) jobs.runs.unshift(run);
  Object.assign(run, {
    status: 'done',
    unread: true,
    result: input.result,
    actions: (input.waiting ?? []).map((a, i) => ({
      id: `${run.id}a${i}`,
      label: 'Create a ClickUp task',
      what: a.what,
      lines: a.lines,
      auto: false,
      status: 'waiting',
      result: null,
    })),
  });
  return run;
}

function readBytes(req) {
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => resolveBody(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function handleCommandCenter(req, res, url) {
  const path = url.pathname.slice('/__cc'.length);
  const method = req.method;
  if (path === '/reset' && method === 'POST') {
    cc.comments.length = 0;
    cc.shares.length = 0;
    cc.notices.length = 0;
    jobs.list.length = 0;
    jobs.runs.length = 0;
    ccPictures.clear();
    ccSlowMs = 0;
    return send(res, 200, { ok: true });
  }
  if (path === '/slow' && method === 'POST') {
    const ms = Number(JSON.parse((await readBody(req)) || '{}').ms);
    ccSlowMs = ms > 0 && ms <= 10_000 ? ms : 0;
    return send(res, 200, { ok: true, ms: ccSlowMs });
  }
  if (path === '/state') return send(res, 200, cc);
  if (path === '/from-teammate' && method === 'POST') {
    const input = JSON.parse((await readBody(req)) || '{}');
    const pageKey = ccPageKey(input.pageUrl);
    if (!pageKey) return send(res, 400, { error: 'Name the page.' });
    const teammate = TEAM[1];
    const comment = ccComment(input, pageKey, teammate);
    comment.anchor = cc.comments.find(c => c.id === input.anchorOf)?.anchor ?? null;
    Object.assign(comment, {
      assignee: ME,
      sentById: teammate.id,
      sentBy: teammate.name,
      sentAt: new Date().toISOString(),
    });
    cc.comments.push(comment);
    return send(res, 200, { ok: true, id: comment.id });
  }
  if (path.startsWith('/page-review/')) {
    const share = cc.shares.find(s => s.id === path.split('/')[2]);
    if (!share) return send(res, 404, "<h1>This link doesn't open anything.</h1>");
    if (share.revokedAt) return send(res, 200, '<h1>This link was switched off.</h1>');
    share.views++;
    const rows = cc.comments.filter(c => share.ids.includes(c.id));
    return send(
      res,
      200,
      `<!doctype html><title>${escapeHtml(share.title)}</title><h1>${escapeHtml(share.title)}</h1>` +
        `<p>${share.pictures.length} pictures</p><ol>${rows
          .map(c => `<li>#${c.number} ${escapeHtml(c.body)}</li>`)
          .join('')}</ol>`,
    );
  }
  if (path === '/automation-run' && method === 'POST') {
    return send(res, 200, endJobRun(JSON.parse(await readBody(req))));
  }
  // The side views the person's role opens: the one this stand-in has.
  if (path === '/api/ai-browser/panel' && method === 'GET') return send(res, 200, { data: { views: ['automations'] } });
  const automations = '/api/ai-browser/automations';
  if (path.startsWith(automations)) {
    if (req.headers.authorization !== 'Bearer fixture-token') return send(res, 401, { error: 'Sign in again.' });
    return handleAutomations(req, res, path.slice(automations.length).split('/').filter(Boolean));
  }
  const base = '/api/ai-browser/comments';
  if (!path.startsWith(base)) return send(res, 404, { error: 'unknown endpoint' });
  if (req.headers.authorization !== 'Bearer fixture-token') return send(res, 401, { error: 'Sign in again.' });
  const rest = path.slice(base.length).split('/').filter(Boolean);
  const data = (value, status = 200) => send(res, status, { data: value });
  const json = async () => JSON.parse((await readBody(req)) || '{}');
  const find = id => cc.comments.find(c => c.id === id);
  const now = () => new Date().toISOString();

  if (rest.length === 0 && method === 'GET') {
    const page = url.searchParams.get('page');
    if (page) {
      const key = ccPageKey(page);
      return data({ comments: cc.comments.filter(c => c.pageKey === key).map(ccView), seesAll: false });
    }
    const status = url.searchParams.get('status');
    const mine = cc.comments.filter(c => c.author.id === ME.id || c.assignee?.id === ME.id || c.sentById === ME.id);
    return data({ comments: mine.filter(c => !status || c.status === status).map(ccView), seesAll: false });
  }
  if (rest.length === 0 && method === 'POST') {
    const input = await json();
    if (ccSlowMs) await new Promise(r => setTimeout(r, ccSlowMs));
    const pageKey = ccPageKey(input.pageUrl);
    if (!pageKey || !String(input.body ?? '').trim()) return send(res, 400, { error: 'Write the comment first.' });
    // Who it is for, picked in its box: checked before anything is kept, as Command Center does.
    const to = input.to ? TEAM.find(m => m.id === input.to) : null;
    if (input.to && !to) return send(res, 404, { error: 'That teammate is not on the active team.' });
    const comment = ccComment(input, pageKey, ME);
    if (to) ccAssign([comment], to);
    cc.comments.push(comment);
    return data({ comment: ccView(comment) }, 201);
  }
  if (rest[0] === 'pages') {
    const open = new Map();
    for (const c of cc.comments) if (c.status === 'open') open.set(c.pageKey, (open.get(c.pageKey) ?? 0) + 1);
    // What was sent to the person: how many are open, and when the newest came from someone else.
    const forMe = cc.comments.filter(c => c.status === 'open' && c.assignee?.id === ME.id);
    const latest = forMe
      .filter(c => c.sentAt && c.sentById !== ME.id)
      .map(c => c.sentAt)
      .sort()
      .pop();
    return data({
      pages: [...open].map(([key, n]) => ({ key, open: n })),
      forMe: { open: forMe.length, latest: latest ?? null },
    });
  }
  if (rest[0] === 'people') return data({ people: TEAM.map(m => ({ ...m, me: m.id === ME.id })) });
  if (rest[0] === 'send' && method === 'POST') {
    const input = await json();
    const to = TEAM.find(m => m.id === input.to);
    if (!to) return send(res, 400, { error: 'Pick a teammate.' });
    const rows = cc.comments.filter(c => (input.ids ?? []).includes(c.id));
    ccAssign(rows, to);
    return data({ comments: rows.map(ccView), to: to.name, discord: { posted: true, channel: '1-1-devon-b' } });
  }
  if (rest[0] === 'shares') {
    if (rest.length === 1 && method === 'GET') return data({ shares: cc.shares.map(ccShare) });
    if (rest.length === 1 && method === 'POST') {
      const input = await json();
      const share = {
        id: `s${++cc.made}`,
        title: String(input.title ?? '').trim() || 'Page comments',
        ids: (input.ids ?? []).filter(id => find(id)),
        pictures: [],
        views: 0,
        createdAt: now(),
        expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
        revokedAt: null,
      };
      if (!share.ids.length) return send(res, 400, { error: 'Pick the comments to share.' });
      cc.shares.unshift(share);
      return data({ share: ccShare(share) }, 201);
    }
    const share = cc.shares.find(s => s.id === rest[1]);
    if (!share) return send(res, 404, { error: 'That link is gone.' });
    if (rest[2] === 'images' && method === 'POST') {
      const bytes = await readBytes(req);
      // A JPEG starts FF D8 FF.
      if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return send(res, 400, { error: 'That is not a picture.' });
      share.pictures.push({
        page: url.searchParams.get('page'),
        numbers: (url.searchParams.get('numbers') ?? '').split(',').filter(Boolean).map(Number),
        width: Number(url.searchParams.get('w')),
        height: Number(url.searchParams.get('h')),
        bytes: bytes.length,
      });
      return data({ pictures: share.pictures.length }, 201);
    }
    if (rest.length === 2 && method === 'DELETE') {
      share.revokedAt = now();
      share.pictures = [];
      return data({ share: ccShare(share) });
    }
  }
  const comment = find(rest[0]);
  if (!comment) return send(res, 404, { error: 'That comment is gone.' });
  // A comment's own picture: the part of the page it is on, taken when it was made.
  if (rest[1] === 'picture' && method === 'POST') {
    const bytes = await readBytes(req);
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return send(res, 400, { error: 'That is not a picture.' });
    ccPictures.set(comment.id, bytes);
    comment.picture = {
      width: Number(url.searchParams.get('w')) || null,
      height: Number(url.searchParams.get('h')) || null,
      bytes: bytes.length,
    };
    return data({ comment: ccView(comment) }, 201);
  }
  if (rest[1] === 'picture' && method === 'GET') {
    const bytes = ccPictures.get(comment.id);
    if (!bytes) return send(res, 404, { error: 'This comment has no picture.' });
    return send(res, 200, bytes, { 'content-type': 'image/jpeg' });
  }
  if (rest[1] === 'replies' && method === 'POST') {
    const input = await json();
    comment.replies.push({ id: `r${++cc.made}`, author: ME, body: String(input.body ?? '').trim(), createdAt: now() });
    comment.updatedAt = now();
    return data({ comment: ccView(comment) }, 201);
  }
  if (rest.length === 1 && method === 'PATCH') {
    const input = await json();
    if (input.status === 'open' || input.status === 'done') {
      comment.status = input.status;
      comment.doneBy = input.status === 'done' ? ME.name : null;
      comment.doneAt = input.status === 'done' ? now() : null;
    }
    if (typeof input.body === 'string') comment.body = input.body.trim();
    if (input.anchor) comment.anchor = input.anchor;
    if (typeof input.excerpt === 'string') comment.excerpt = input.excerpt;
    // Who it is for now: anyone may change it; null or '' is no one.
    if (input.to === null || input.to === '') {
      Object.assign(comment, { assignee: null, sentById: null, sentBy: null, sentAt: null });
    } else if (typeof input.to === 'string') {
      const to = TEAM.find(m => m.id === input.to);
      if (!to) return send(res, 404, { error: 'That teammate is not on the active team.' });
      if (comment.assignee?.id !== to.id) ccAssign([comment], to);
    } else if (input.to !== undefined) {
      return send(res, 400, { error: "Say who the comment is for: a teammate's id, or nobody." });
    }
    comment.updatedAt = now();
    return data({ comment: ccView(comment) });
  }
  if (rest.length === 1 && method === 'DELETE') {
    cc.comments.splice(cc.comments.indexOf(comment), 1);
    ccPictures.delete(comment.id);
    return data({ removed: true });
  }
  return send(res, 404, { error: 'unknown endpoint' });
}

/** A new comment by `author`, for no one yet. */
function ccComment(input, pageKey, author) {
  const at = new Date().toISOString();
  return {
    id: `c${++cc.made}`,
    pageKey,
    pageUrl: input.pageUrl,
    pageTitle: input.pageTitle ?? '',
    number: Math.max(0, ...cc.comments.filter(c => c.pageKey === pageKey).map(c => c.number)) + 1,
    anchor: input.anchor ?? null,
    excerpt: input.excerpt ?? '',
    body: String(input.body ?? '').trim(),
    status: 'open',
    author,
    assignee: null,
    sentById: null,
    sentBy: null,
    sentAt: null,
    doneBy: null,
    doneAt: null,
    createdAt: at,
    updatedAt: at,
    replies: [],
    picture: null,
  };
}

/** Comments sent to a teammate by the person signed in; the teammate is told (on Discord, in Command Center). */
function ccAssign(rows, to) {
  const at = new Date().toISOString();
  for (const c of rows) Object.assign(c, { assignee: to, sentById: ME.id, sentBy: ME.name, sentAt: at, updatedAt: at });
  if (rows.length && to.id !== ME.id) cc.notices.push({ to: to.id, ids: rows.map(c => c.id) });
}

function escapeHtml(s) {
  return s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
}

export function startServer(port = PORT) {
  const server = createServer((req, res) => {
    handle(req, res).catch(error => {
      console.error(error);
      if (!res.headersSent) send(res, 500, String(error));
    });
  });
  return new Promise((resolveServer, reject) => {
    server.once('error', reject);
    // '::' with dual-stack answers on localhost, 127.0.0.1 and [::1].
    server.listen({ port, host: '::', ipv6Only: false }, () => resolveServer(server));
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await startServer();
  console.log(`Fixture server on http://localhost:${PORT} (also http://127.0.0.1:${PORT} and http://[::1]:${PORT})`);
}
