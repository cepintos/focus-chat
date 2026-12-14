// Focus Chat: a local chat UI bridged to agent CLIs that read a prompt on stdin and print the answer.
// AGENT_CMD (optional): an extra "Custom" agent, any shell command with that same contract.
import http from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { readFile, mkdir } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(ROOT, 'data');
const STATE_FILE = path.join(DATA_DIR, 'conversations.json');
const PORT = Number(process.env.PORT || 4317);
const TIMEOUT_MS = Number(process.env.AGENT_TIMEOUT_MS || 10 * 60 * 1000);

// The ChatGPT app ships a newer Codex CLI than the npm one; the server only offers recent models to recent clients.
const CODEX_APP_BIN = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex';
const CODEX_BIN = process.env.CODEX_BIN || (existsSync(CODEX_APP_BIN) ? CODEX_APP_BIN : 'codex');

// The ChatGPT app keeps this catalog current: models the account can use and their reasoning levels.
function codexModels() {
  try {
    const cache = JSON.parse(readFileSync(path.join(os.homedir(), '.codex', 'models_cache.json'), 'utf8'));
    return cache.models
      .filter((m) => m.visibility === 'list')
      .map((m) => ({ id: m.slug, label: m.display_name, efforts: m.supported_reasoning_levels.map((l) => l.effort) }));
  } catch {
    return [{ id: '', label: 'Default from ~/.codex/config.toml', efforts: [] }];
  }
}

const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const AGENTS = {
  claude: {
    label: 'Claude Code',
    models: () => ['', 'fable', 'opus', 'sonnet'].map((id) => ({ id, label: id || 'Default', efforts: CLAUDE_EFFORTS })),
    command: (model, effort) => ['claude', ['-p', '--safe-mode', '--setting-sources', 'project', '--tools', '', '--strict-mcp-config',
      '--system-prompt', 'You are a helpful, precise assistant in a chat app.',
      ...(model ? ['--model', model] : []), ...(effort ? ['--effort', effort] : [])]],
  },
  codex: {
    label: 'Codex',
    models: codexModels,
    command: (model, effort) => [CODEX_BIN, ['exec', ...(model ? ['-m', model] : []), ...(effort ? ['-c', `model_reasoning_effort="${effort}"`] : []),
      '-s', 'read-only', '--skip-git-repo-check', '--ephemeral', '--ignore-user-config', '--color', 'never', '-']],
  },
};
if (process.env.AGENT_CMD) {
  AGENTS.custom = { label: 'Custom (AGENT_CMD)', models: () => [{ id: '', label: 'Default', efforts: [] }], command: () => ['/bin/sh', ['-c', process.env.AGENT_CMD]] };
}

// Only ids from the lists above reach the command line, so a request cannot inject arguments.
function resolveCommand(sel = {}) {
  const agent = AGENTS[sel.id] || AGENTS.claude;
  const model = agent.models().find((m) => m.id === (sel.model || '')) || agent.models()[0];
  const effort = model.efforts.includes(sel.effort) ? sel.effort : '';
  return agent.command(model.id, effort);
}

await mkdir(DATA_DIR, { recursive: true });

function runAgent(prompt, sel, signal) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const [bin, args] = resolveCommand(sel);
    const child = spawn(bin, args, { cwd: DATA_DIR, env: process.env, detached: true });
    let out = '';
    let err = '';
    function terminate(code) {
      if (!child.pid) return;
      try { process.kill(-child.pid, code); }
      catch (error) { if (error.code !== 'ESRCH') child.kill(code); }
    }
    function stop() {
      terminate('SIGTERM');
      setTimeout(() => terminate('SIGKILL'), 1500).unref();
      reject(new Error(signal?.aborted ? 'Stopped' : 'Agent timed out'));
    }
    const timer = setTimeout(stop, TIMEOUT_MS);
    signal?.addEventListener('abort', stop, { once: true });
    child.stdin.on('error', (error) => { if (error.code !== 'EPIPE') reject(error); });
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      if (code === 0 && out.trim()) resolve(out.trim());
      else reject(new Error(`Agent exited with ${code}: ${err.trim().slice(-800) || 'no output'}`));
    });
    child.stdin.end(prompt);
  });
}

const transcript = (messages) =>
  messages.map((m) => `### ${m.role === 'user' ? 'User' : 'Assistant'}\n${m.content.replace(WIDGET_BLOCK, '[interactive widget]')}`).join('\n\n');

const WIDGET_BLOCK = /```widget\n[\s\S]*?\n```/g;
const WIDGET_RULES = [
  'When a diagram, chart or small interactive model would make the explanation clearer, include one as a fenced block:',
  'a line with ```widget, then one self-contained HTML fragment (inline <style>, inline <svg>, vanilla <script>), then a',
  'line with ```. No external files, libraries, fonts or network. Light background, dark text, at most 720px wide.',
  'Label it in the user\'s language. Use sliders or inputs when exploring a value helps. Keep the prose outside the block.',
].join('\n');

const threadText = (thread) =>
  thread.length ? thread.map((t) => `${t.role === 'user' ? 'User' : 'Assistant'}: ${t.content}`).join('\n\n') : '(empty)';

function focusContext({ message, selection, thread, questionContext, notes, start }) {
  return [
    'Original user request:', questionContext || '(unavailable)',
    'FOCUSED MESSAGE (an earlier answer of yours in the main conversation):',
    '<<<', message, '>>>',
    'Existing footnotes:', notes || '(none)',
    selection ? 'Location in the source: character ' + start : '',
    selection ? `\nTHE USER IS ASKING ABOUT THIS PASSAGE:\n<<<\n${selection}\n>>>` : '\nThe user is asking about the message as a whole.',
    '\nSIDE THREAD SO FAR:', threadText(thread),
  ].join('\n');
}

const prompts = {
  chat: ({ messages }) => [
    'You are the assistant in a chat. Below is the conversation so far. Earlier assistant messages may have been',
    'revised by the user after a clarification session; treat their current text as what you said.',
    'Reply to the last user message only. Do not prefix your answer with a role label. Answer in the user\'s language.',
    WIDGET_RULES, '', transcript(messages),
  ].join('\n'),

  ask: (b) => [
    'You are in a side clarification thread about one message of a longer conversation.',
    'Explain clearly and concisely; stay on the focused message. Answer in the user\'s language.',
    WIDGET_RULES, '', focusContext(b), '', `USER QUESTION:\n${b.question}`,
  ].join('\n'),

  propose: (b) => [
    'You are closing a side clarification thread. Rewrite the focused passage (or, with no passage, the smallest part',
    'of the message that needs it) so that a future reader understands it without the thread. Keep the original tone,',
    'language and formatting; change only what the thread showed was unclear or wrong.',
    b.selection ? 'Copy the entire selected passage exactly as find.' : 'Choose a unique excerpt for find.',
    b.mode === 'expand' ? 'Return ONLY the additional explanation in replace. The app keeps the passage and inserts a new paragraph below its block.' : '',
    b.mode === 'footnote' ? 'Return ONLY a short, standalone explanatory footnote in replace. The app will attach it.' : '',
    b.feedback ? `\nThe user rejected your last proposal with this feedback:\n${b.feedback}\nPrevious proposal:\n${b.previous}` : '',
    '', focusContext(b), '',
    'Return ONLY a JSON object, no code fences: {"find": "<exact text copied from the focused message to replace>",',
    '"replace": "<new text>", "why": "<one sentence>"}. "find" must appear verbatim in the focused message.',
    'A passage may be widget code; then "replace" is the corrected code.',
  ].join('\n'),

  convertWidget: ({ source }) => [
    'Translate this widget, written in ChatGPT\'s declarative widget language, into one self-contained HTML fragment.',
    'The language is JSX-like: {@body ...} lines declare state (DIL.useState works like React useState) and derived',
    'values; {#each list as item,i}...{/each} loops; {expr} interpolates; SVG attributes are camelCase; layout',
    'components include card, box, row, grid, caption, title, text, divider, slider, math and badge.',
    'The exporter damaged the source: `*` inside expressions may appear as <em>...</em> and template literals as',
    '<code>...</code>; repair them. Keep the same drawing, labels, numbers and interactive behavior.',
    'Output: inline <style>, inline <svg>, vanilla <script> that re-renders on input. No external files, libraries or',
    'network. Light background, dark text (#1f1e1c), at most 720px wide. Render math as plain text or Unicode.',
    'Return ONLY the HTML fragment, no code fences, no explanation.',
    '', 'SOURCE:', source,
  ].join('\n'),
};

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', middot: '·', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', hellip: '…', mdash: '—', ndash: '–' };
const decode = (s) => s.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (m, e) =>
  e[0] !== '#' ? ENTITIES[e] ?? m : String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)));

const inline = (h) => decode(h
  .replace(/<br\s*\/?>/gi, '\n')
  .replace(/<(strong|b)>([\s\S]*?)<\/\1>/gi, '**$2**')
  .replace(/<(em|i)>([\s\S]*?)<\/\1>/gi, '*$2*')
  .replace(/<code>([\s\S]*?)<\/code>/gi, '`$1`')
  .replace(/<[^>]+>/g, ''));

// Restores what the exporter turned into markup inside widget source.
const widgetSource = (h) => decode(h.replace(/<em>([\s\S]*?)<\/em>/gi, '*$1*').replace(/<code>([\s\S]*?)<\/code>/gi, '`$1`').replace(/<[^>]+>/g, ''));

function tableToMarkdown(h) {
  const rows = [...h.matchAll(/<tr>([\s\S]*?)<\/tr>/gi)].map((r) => [...r[1].matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((c) => inline(c[1]).replace(/\|/g, '\\|')));
  if (!rows.length) return '';
  return [rows[0], rows[0].map(() => '---'), ...rows.slice(1)].map((r) => `| ${r.join(' | ')} |`).join('\n');
}

// Parses a ChatGPT HTML export into messages; widget sources become { widget } parts for the agent to translate.
function parseExport(html) {
  const title = decode((html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i) || [, 'Imported chat'])[1].replace(/<[^>]+>/g, '')).trim();
  const turns = [...html.matchAll(/<article class="turn (user|assistant)">([\s\S]*?)<\/article>/gi)].map(([, role, inner]) => {
    const body = (inner.match(/<div class="body"[^>]*>([\s\S]*)<\/div>\s*$/i) || [, inner])[1];
    const parts = [];
    const unclosed = (s) => ['card', 'svg'].some((t) => (s.match(new RegExp(`<${t}\\b`, 'g')) || []).length > (s.match(new RegExp(`</${t}>`, 'g')) || []).length);
    let open = null; // a widget that spans several paragraphs
    for (const [, tag, , content] of body.matchAll(/<(p|h[1-6]|table|ul|ol|pre|blockquote)(\s[^>]*)?>([\s\S]*?)<\/\1>|<hr\s*\/?>/gi)) {
      if (open) {
        open.widget += '\n' + widgetSource(content || '');
        if (!unclosed(open.widget)) open = null;
        continue;
      }
      if (!tag) { parts.push('---'); continue; }
      const t = tag.toLowerCase();
      if (t === 'p') {
        const src = widgetSource(content).trim();
        const images = src.match(/^<AsyncImageGroup\b[^]*?query=\{(\[[^]*?\])\}/);
        if (images) {
          let queries;
          try { queries = JSON.parse(images[1]); } catch { queries = [images[1]]; }
          parts.push(`*[ChatGPT showed web images here: ${queries.map((q) => `"${q}"`).join('; ')}]*`);
          continue;
        }
        if (/^(\{@body|<card|<svg)/.test(src)) {
          parts.push({ widget: src });
          if (unclosed(src)) open = parts[parts.length - 1];
          continue;
        }
        parts.push(inline(content));
      } else if (t[0] === 'h') parts.push('#'.repeat(Number(t[1])) + ' ' + inline(content));
      else if (t === 'table') parts.push(tableToMarkdown(content));
      else if (t === 'ul' || t === 'ol') parts.push([...content.matchAll(/<li>([\s\S]*?)<\/li>/gi)].map((li, i) => `${t === 'ol' ? i + 1 + '.' : '-'} ${inline(li[1])}`).join('\n'));
      else if (t === 'pre') parts.push('```\n' + widgetSource(content) + '\n```');
      else parts.push(inline(content).split('\n').map((l) => '> ' + l).join('\n'));
    }
    return { role, parts };
  });
  return { title, turns };
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  }));
  return out;
}

async function importExport(html, sel) {
  const { title, turns } = parseExport(html);
  const widgets = turns.flatMap((t) => t.parts.filter((p) => typeof p === 'object'));
  console.log(`Import "${title}": ${turns.length} turns, ${widgets.length} widgets to convert`);
  await mapLimit(widgets, 4, async (w, i) => {
    try {
      w.html = (await runAgent(prompts.convertWidget({ source: w.widget }), sel)).replace(/^```\w*\n?|\n?```\s*$/g, '').trim();
    } catch (e) {
      w.error = e.message;
    }
    console.log(`  widget ${i + 1}/${widgets.length} ${w.error ? 'failed: ' + w.error : 'done'}`);
  });
  const messages = turns.map(({ role, parts }) => {
    const content = parts.map((p) => typeof p === 'string' ? p
      : p.html ? '```widget\n' + p.html + '\n```'
      : '```\n[widget could not be converted: ' + p.error + ']\n' + p.widget + '\n```').join('\n\n');
    return role === 'assistant' ? { role, content, original: content, revisions: [] } : { role, content };
  });
  return { title, messages, converted: widgets.filter((w) => w.html).length, total: widgets.length };
}

function parseProposal(raw, { message, selection }) {
  let p;
  try { p = JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/gi, '')); } catch {}
  if (typeof p?.find !== 'string' || !p.find.trim() || typeof p.replace !== 'string' || !p.replace.trim()
      || !message.includes(p.find) || (selection ? p.find !== selection : message.indexOf(p.find) !== message.lastIndexOf(p.find))) {
    throw new Error('Invalid or ambiguous edit. Select a specific passage and try again.');
  }
  return { find: p.find, replace: p.replace, why: String(p.why ?? '') };
}

async function body(req) {
  req.setEncoding('utf8');
  let s = '';
  for await (const c of req) s += c;
  return s ? JSON.parse(s) : {};
}

function send(res, status, data, type = 'application/json') {
  res.writeHead(status, { 'Content-Type': type });
  res.end(type === 'application/json' ? JSON.stringify(data) : data);
}

function readState() {
  const json = existsSync(STATE_FILE) ? readFileSync(STATE_FILE, 'utf8') : '{"conversations":[]}';
  return { json, tag: createHash('sha256').update(json).digest('hex') };
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.headers.origin && req.headers.origin !== 'http://' + req.headers.host) return send(res, 403, { error: 'Invalid origin' });
    if (['/app.js', '/render.js', '/style.css'].includes(req.url)) {
      return send(res, 200, await readFile(path.join(ROOT, req.url)), req.url.endsWith('.js') ? 'text/javascript' : 'text/css');
    }
    if (req.method === 'GET' && req.url === '/') {
      let page = await readFile(path.join(ROOT, 'index.html'), 'utf8');
      if (!existsSync(path.join(ROOT, 'vendor/katex/katex.min.js'))) {
        page = page.replace(/^.*\/vendor\/katex\/.*$/gm, '');
      }
      return send(res, 200, page, 'text/html; charset=utf-8');
    }
    if (req.method === 'GET' && req.url.startsWith('/vendor/')) {
      const file = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]));
      if (!file.startsWith(path.join(ROOT, 'vendor') + path.sep)) return send(res, 403, { error: 'Forbidden' });
      const type = { '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' }[path.extname(file)];
      if (!type || !existsSync(file)) return send(res, 404, { error: 'Not found' });
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'max-age=86400' });
      return res.end(await readFile(file));
    }
    if (req.method === 'GET' && req.url === '/api/config') {
      return send(res, 200, { agents: Object.entries(AGENTS).map(([id, a]) => ({ id, label: a.label, models: a.models() })) });
    }
    if (req.url === '/api/state') {
      res.setHeader('Cache-Control', 'no-store');
      if (req.method === 'GET') {
        const { json, tag } = readState();
        res.setHeader('ETag', '"' + tag + '"');
        return send(res, 200, JSON.parse(json));
      }
      if (req.method === 'PUT') {
        const next = await body(req);
        if (!Array.isArray(next.conversations)) return send(res, 400, { error: 'Invalid state' });
        const { tag } = readState();
        if (req.headers['if-match'] !== '"' + tag + '"') return send(res, 412, { error: 'Another tab saved changes.' });
        const temp = STATE_FILE + '.' + randomUUID();
        const json = JSON.stringify(next);
        writeFileSync(temp, json, { mode: 0o600, flag: 'wx' });
        renameSync(temp, STATE_FILE);
        res.setHeader('ETag', '"' + createHash('sha256').update(json).digest('hex') + '"');
        return send(res, 200, { ok: true });
      }
    }
    if (req.method === 'POST' && req.url === '/api/import') { const b = await body(req); return send(res, 200, await importExport(b.html, b.agent)); }
    const kind = req.method === 'POST' && req.url.startsWith('/api/') && req.url.slice(5);
    if (Object.hasOwn(prompts, kind)) {
      const b = await body(req);
      const controller = new AbortController();
      res.on('close', () => { if (!res.writableEnded) controller.abort(); });
      const raw = await runAgent(prompts[kind](b), b.agent, controller.signal);
      return send(res, 200, kind === 'propose' ? parseProposal(raw, b) : { content: raw });
    }
    send(res, 404, { error: 'Not found' });
  } catch (e) {
    send(res, 500, { error: e.message });
  }
});
server.requestTimeout = 0; // imports and long answers can exceed the 5-minute default
server.listen(PORT, '127.0.0.1', () => console.log(`Focus Chat on http://127.0.0.1:${PORT}  (codex: ${CODEX_BIN})`));
