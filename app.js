const uid = () => crypto.randomUUID();
const icons = {
  plus: 'M12 5v14M5 12h14', close: 'M6 6l12 12M18 6L6 18',
  panel: 'M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2M9 4v16',
  chat: 'M5 4h14q2 0 2 2v10q0 2-2 2H9l-6 3V6q0-2 2-2M8 9h8M8 13h5',
  ask: 'M8 9a4 4 0 1 1 6 3.5Q12 14 12 15M12 19h.01M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0',
  send: 'M12 20V4M5 11l7-7 7 7', stop: 'M6 6h12v12H6z',
  down: 'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4', up: 'M12 16V4m-5 5 5-5 5 5M4 16v4h16v-4',
  pause: 'M8 5v14M16 5v14', check: 'M4 13l5 5L20 6',
  pen: 'M4 16L16 4q2-2 4 0t0 4L8 20l-5 1zM14 6l4 4',
  bookmark: 'M6 4q0-1 1-1h10q1 0 1 1v17l-6-4-6 4z',
  history: 'M3 5v5h5M3 10a9 9 0 1 1 1 7M12 7v6l4 2',
  heading: 'M6 5v14M18 5v14M6 12h12',
};
const icon = name => `<svg aria-hidden="true" class="icon" viewBox="0 0 24 24"><path d="${icons[name]}"/></svg>`;
for (const el of document.querySelectorAll('[data-icon]')) el.insertAdjacentHTML('afterbegin', icon(el.dataset.icon));

let state, agents, etag, focus, historyMessage;
let outline = false;
const jobs = new Map();
const originals = new Set();
const conv = () => state.conversations.find(c => c.id === state.currentId);
const assistantMessages = () => conv().messages.filter(m => m.role === 'assistant');
const msgById = id => conv().messages.find(m => m.id === id);
const article = m => document.getElementById('m-' + m.id);
const answer = m => article(m)?.querySelector('.answer');
const now = () => new Date().toISOString();
const date = value => new Date(value).toLocaleString(undefined, { dateStyle:'medium', timeStyle:'short' });
const active = d => ['open', 'paused'].includes(d.status);
const version = m => m.revisions.length + 1;
const questionFor = (c, m) => c.messages.slice(0, c.messages.indexOf(m)).reverse().find(x => x.role === 'user')?.content;
const notesText = m => m.notes.map(n => 'On “' + n.anchor.text + '”: ' + n.text).join('\n');
const withNotes = m => m.notes?.length ? m.content + '\n\nFootnotes:\n' + notesText(m) : m.content;
const narrow = () => matchMedia('(max-width:760px)').matches;

function renderAgentPicker() {
  const opts = (items, value) => items.map((o) => `<option value="${esc(o.id)}" ${o.id === value ? 'selected' : ''}>${esc(o.label)}</option>`).join('');
  const sel = state.agent || (state.agent = { id: agents[0].id, model: agents[0].models[0].id, effort: '' });
  const agent = agents.find((a) => a.id === sel.id) || agents[0];
  const model = agent.models.find((m) => m.id === sel.model) || agent.models[0];
  Object.assign(sel, { id: agent.id, model: model.id, effort: model.efforts.includes(sel.effort) ? sel.effort : '' });
  $('agentSel').innerHTML = opts(agents, sel.id);
  $('modelSel').innerHTML = opts(agent.models, sel.model);
  $('effortSel').innerHTML = opts([{ id: '', label: 'Default' }, ...model.efforts.map((e) => ({ id: e, label: e }))], sel.effort);
}

function download(name, data, type) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([data], {type}));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 5000);
}

let dirty = false, saving = false, timer, conflict = false;
function save(delay = 0) {
  dirty = true;
  clearTimeout(timer);
  timer = setTimeout(flush, delay);
}

async function flush() {
  if (!dirty || saving || conflict) return;
  saving = true;
  try {
    while (dirty) {
      dirty = false;
      const response = await fetch('/api/state', {
        method:'PUT', headers:{'Content-Type':'application/json', 'If-Match':etag}, body:JSON.stringify(state)
      });
      conflict = response.status === 412;
      if (!response.ok) throw new Error(conflict ? 'Another tab saved changes. Download your unsaved copy before reloading.' : 'Could not save changes.');
      etag = response.headers.get('ETag');
      $('saveError').hidden = true;
    }
  } catch (error) {
    dirty = true;
    $('saveError').hidden = false;
    $('saveError').querySelector('span').textContent = error.message;
    $('retry').hidden = conflict;
  } finally { saving = false; }
}
$('retry').onclick = flush;
$('backup').onclick = () => download('focus-chat-backup.json', JSON.stringify(state), 'application/json');
window.onbeforeunload = event => {
  if (dirty || saving || jobs.size) { event.preventDefault(); event.returnValue = ''; }
};
document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });

function prepare(m) {
  if (m.role !== 'assistant') return m;
  m.original ??= m.content;
  m.revisions ??= [];
  m.notes ??= [];
  if (!m.marks) {
    m.marks = [];
    let text = m.original;
    for (const r of m.revisions) {
      const start = text.indexOf(r.find);
      if (start < 0) break;
      const end = start + r.find.length;
      for (const mark of m.marks) moveAnchor(mark,start,end,r.replace.length);
      text = text.slice(0,start) + r.replace + text.slice(end);
      m.marks.push({start,text:r.replace});
    }
    if (text !== m.content) m.marks = [];
  }
  m.bookmarks ??= [];
  m.discussions ??= [];
  for (const d of m.discussions) {
    if (d.status === 'open') d.status = 'paused';
    if (d.pending) {
      d.thread.push({role:'note',content:'Interrupted. Send your question again.'});
      d.pending = false;
    }
  }
  return m;
}

function newConversation() {
  const c = { id:uid(), title:'New chat', created:now(), messages:[] };
  state.conversations.unshift(c);
  switchChat(c);
}

function switchChat(c) {
  if (conv()) leavePanel();
  state.currentId = c.id;
  outline = false;
  if (narrow()) document.body.classList.add('collapsed');
  $('input').value = c.draft || '';
  $('messages').replaceChildren();
  render();
  restorePosition(readPosition(c));
  save();
}

function position() {
  const box = $('messages');
  const bounds = box.getBoundingClientRect();
  for (const el of box.querySelectorAll('.msg.user,.meta,.answer .md > [data-start],.answer iframe')) {
    const rect = el.getBoundingClientRect();
    if (rect.bottom <= bounds.top || !rect.height) continue;
    const parent = el.closest('.msg');
    const point = document.caretRangeFromPoint?.(rect.left + Math.min(15,rect.width / 2), Math.max(bounds.top,rect.top) + 8);
    const anchor = el.hasAttribute('data-start') && point && el.contains(point.startContainer) ? point : null;
    return { id:parent.dataset.id, start:el.dataset.start, top:rect.top - bounds.top,
      range:anchor, line:anchor?.getBoundingClientRect().top - bounds.top };
  }
}
function restorePosition(pos) {
  if (!pos) return;
  const box = $('messages');
  const parent = document.getElementById('m-' + pos.id);
  if (!parent) return;
  const el = blocks(parent).find(b => b.dataset.start === pos.start) || parent;
  const range = pos.range;
  const sameLine = range && el.contains(range.startContainer) && range.getBoundingClientRect().height;
  box.scrollTop += (sameLine ? range.getBoundingClientRect().top - pos.line : el.getBoundingClientRect().top - pos.top)
    - box.getBoundingClientRect().top;
}
function readPosition(c) {
  return JSON.parse(localStorage.getItem('focusChat.read.' + c.id) || 'null');
}
function remember() {
  const pos = position();
  if (!pos) return;
  const { id, start, top } = pos;
  localStorage.setItem('focusChat.read.' + conv().id,JSON.stringify({id,start,top}));
}
let scrollFrame;
$('messages').onscroll = () => {
  cancelAnimationFrame(scrollFrame);
  scrollFrame = requestAnimationFrame(remember);
};
function jump(el) {
  if (!el) return;
  if (narrow()) document.body.classList.add('collapsed');
  $('messages').scrollTop += el.getBoundingClientRect().top - $('messages').getBoundingClientRect().top - 28;
}
function navButton(label, symbol, handler, classes = '') {
  const button = document.createElement('button');
  button.className = classes;
  button.title = label;
  button.innerHTML = icon(symbol) + '<span>' + esc(label) + '</span>';
  button.onclick = handler;
  $('navigation').append(button);
}
function navLabel(text) {
  $('navigation').insertAdjacentHTML('beforeend', '<div class="label">' + esc(text) + '</div>');
}
function renderNav() {
  $('navigation').replaceChildren();
  $('chatsTab').classList.toggle('on', !outline);
  $('outlineTab').classList.toggle('on', outline);
  if (!outline) {
    navLabel('Conversations');
    for (const c of state.conversations) navButton(c.title, 'chat', () => switchChat(c), c === conv() ? 'on' : '');
    return;
  }
  let pending = 0, resolved = 0, edits = 0;
  for (const m of assistantMessages()) {
    const root = answer(m);
    navLabel(questionFor(conv(), m)?.slice(0, 55) || 'Answer');
    const headings = [...root.querySelectorAll('h1,h2,h3,h4,h5,h6')];
    if (!headings.length) navButton('Answer', 'chat', () => jump(article(m)));
    for (const heading of headings) navButton(heading.textContent, 'heading', () => jump(heading), heading.tagName > 'H2' ? 'indent' : '');
    for (const mark of m.bookmarks) {
      navButton(mark.text || 'Bookmarked answer', 'bookmark', () => {
        if (originals.delete(m.id)) { renderMessage(m,true); renderNav(); highlights(); }
        jump(blockAt(root,mark.start) || article(m));
      });
    }
    for (const d of m.discussions) {
      if (active(d)) pending++; else resolved++;
      const count = d.thread.filter(t => t.role === 'user').length;
      navButton(d.status + ' · ' + count + ' · ' + (d.anchor.text || 'Whole answer'), active(d) ? 'pause' : 'check', () => openDiscussion(m,d,true), d.status);
    }
    edits += m.revisions.length;
  }
  navLabel(pending + ' pending · ' + resolved + ' resolved · ' + edits + ' edits');
}

function decorate(m) {
  const root = answer(m);
  root.querySelectorAll(':scope > .marker, .md > .marker').forEach(el => el.remove());
  if (originals.has(m.id)) return;
  for (const d of m.discussions) {
    const button = document.createElement('button');
    button.className = 'marker ' + d.status;
    const count = d.thread.filter(t => t.role === 'user').length;
    button.innerHTML = icon(active(d) ? 'chat' : 'check') + esc(jobs.has(d.id) ? 'Working…' : d.anchor.stale ? 'Review passage' : d.status) + ' · ' + count;
    button.title = d.anchor.text || 'Whole answer';
    button.onclick = () => openDiscussion(m,d);
    const target = !d.anchor.stale && blockAt(root,d.anchor.start);
    if (target) target.after(button); else root.append(button);
  }
  for (const [index,note] of m.notes.entries()) {
    if (root.querySelector('details[data-note="' + index + '"]')) continue;
    const details = document.createElement('details');
    details.dataset.note = index;
    details.innerHTML = '<summary>Footnote ' + (index+1) + ' · ' + esc(note.anchor.text.slice(0,55)) + '</summary>' + renderContent(note.text);
    const target = !note.anchor.stale && blockAt(root,note.anchor.start);
    if (target) target.after(details); else root.append(details);
  }
}
function highlights() {
  if (!window.CSS?.highlights) return;
  const groups = {revised:[], pending:[], passage:[]};
  for (const m of assistantMessages()) {
    if (originals.has(m.id)) continue;
    const root = answer(m);
    for (const mark of m.marks) groups.revised.push(passageRange(root,m.content,mark));
    for (const d of m.discussions) {
      if (active(d) || d === focus) groups[d === focus ? 'passage' : 'pending'].push(passageRange(root,m.content,d.anchor));
    }
  }
  for (const [name,ranges] of Object.entries(groups)) CSS.highlights.set(name,new Highlight(...ranges.filter(Boolean)));
}

function patchAnswer(root, content) {
  const template = document.createElement('template');
  template.innerHTML = renderContent(content,true);
  root.querySelectorAll('.marker,details[data-note]').forEach(el => el.remove());
  const previous = [...root.children];
  const contentBlockCount = template.content.childElementCount;
  for (const [index,next] of [...template.content.children].entries()) {
    const current = previous[index];
    if (!current) root.append(next);
    else if (next.matches('.md') && current.matches('.md')) patchBlocks(current,next);
    else if (!next.isEqualNode(current) && !(next.matches('iframe') && next.srcdoc === current.srcdoc)) current.replaceWith(next);
  }
  for (const unused of previous.slice(contentBlockCount)) unused.remove();
}

function patchBlocks(current,next) {
  const oldBlocks = [...current.children];
  const newBlocks = [...next.children];
  function reuse(old,block) {
    if (!old || !block || old.tagName !== block.tagName || old.innerHTML !== block.innerHTML) return false;
    Object.assign(old.dataset,block.dataset);
    return true;
  }
  let start = 0;
  while (reuse(oldBlocks[start],newBlocks[start])) start++;
  let last = oldBlocks.length, end = newBlocks.length;
  while (last > start && end > start && reuse(oldBlocks[last-1],newBlocks[end-1])) {
    last--;
    end--;
  }
  for (const old of oldBlocks.slice(start,last)) old.remove();
  for (const block of newBlocks.slice(start,end)) current.insertBefore(block,oldBlocks[last] || null);
}

function renderMessage(m, replaceContent = false) {
  let el = article(m);
  if (!el) {
    el = document.createElement('article');
    el.id = 'm-' + m.id;
    el.dataset.id = m.id;
    el.className = 'msg ' + m.role;
    $('messages').append(el);
    el.innerHTML = m.role === 'assistant' ? '<div class="meta"></div><div class="answer"></div>' : renderContent(m.content);
    replaceContent = true;
  }
  if (m.role !== 'assistant') return;
  const original = originals.has(m.id);
  const edited = m.revisions.length > 0;
  const meta = el.querySelector('.meta');
  meta.innerHTML = `<span class="logo"></span><strong>Assistant</strong>
    ${edited ? '<button data-act="original">' + (original ? 'Show current' : 'Show original') + '</button><button data-act="history">' + icon('history') + 'v' + version(m) + '</button>' : ''}
    <button data-act="bookmark" title="${m.bookmarks.some(a => !a.text) ? 'Remove bookmark' : 'Bookmark this answer'}" class="${m.bookmarks.some(a => !a.text) ? 'on' : ''}">${icon('bookmark')}</button>
    <button data-act="focus" class="outline">${icon('ask')}Ask</button>`;
  if (replaceContent) {
    patchAnswer(answer(m),original ? m.original : m.content);
    decorate(m);
  }
}

function render() {
  const c = conv();
  const panel = !!(focus || historyMessage);
  const busy = jobs.has(c.id);
  document.body.classList.toggle('empty', !c.messages.length);
  document.body.classList.toggle('panel', panel);
  $('side').hidden = !panel;
  $('title').textContent = c.title;
  $('modeQuestion').disabled = !assistantMessages().length;
  $('modeQuestion').classList.toggle('on',panel);
  $('modeChat').classList.toggle('on',!panel);
  $('input').disabled = busy || panel;
  $('input').placeholder = panel ? 'Return to chat to send a message' : 'Ask anything…';
  $('send').disabled = panel;
  $('send').title = busy ? 'Stop' : 'Send message';
  $('send').innerHTML = icon(busy ? 'stop' : 'send');
  $('chatStatus').textContent = busy ? 'Thinking…' : c.error || '';
  for (const m of c.messages) renderMessage(m);
  renderNav();
  highlights();
  renderSide();
}

function leavePanel(keep = false) {
  if (focus && focus.status === 'open') {
    const m = msgById(focus.msgId);
    if (!keep && !focus.thread.length && !focus.draft && !focus.proposal && !jobs.has(focus.id)) {
      m.discussions = m.discussions.filter(d => d !== focus);
    } else focus.status = 'paused';
    decorate(m);
    save();
  }
  focus = null;
  historyMessage = null;
}

function closePanel(keep = false) {
  const pos = position();
  leavePanel(keep === true);
  render();
  restorePosition(pos);
  $('input').focus({preventScroll:true});
}

function openDiscussion(m,d,scroll = false) {
  if (focus === d) return;
  const pos = position();
  leavePanel();
  if (originals.delete(m.id)) renderMessage(m,true);
  focus = d;
  if (!m.discussions.includes(d)) m.discussions.push(d);
  if (active(d)) {
    d.status = 'open';
    if (!d.anchor.stale) d.version = version(m);
  }
  $('qInput').value = d.draft || '';
  $('mode').value = d.mode;
  decorate(m);
  render();
  if (scroll) jump(blockAt(answer(m),d.anchor.start) || article(m));
  else restorePosition(pos);
  $('qInput').focus({preventScroll:true});
}

function start(m,anchor = { start:-1, text:'' }) {
  const existing = m.discussions.find(d => active(d) && !d.anchor.stale && d.anchor.start === anchor.start && d.anchor.text === anchor.text);
  openDiscussion(m,existing || { id:uid(), msgId:m.id, anchor, version:version(m), thread:[], status:'open', mode:'rewrite', created:now() });
}

function turns(thread) {
  return thread.map(t => '<div class="turn ' + t.role + '">' + (t.role === 'assistant' ? renderContent(t.content) : esc(t.content)) + '</div>').join('');
}
function renderSide() {
  if (historyMessage) return renderHistory(historyMessage);
  if (!focus) return;
  const d = focus;
  const m = msgById(d.msgId);
  const busy = jobs.has(d.id);
  const thread = $('thread');
  $('sideTitle').textContent = active(d) ? 'Ask · v' + d.version : 'Discussion · ' + d.status;
  $('quote').textContent = d.anchor.text || 'Entire answer';
  $('actions').hidden = !active(d);
  $('ask').textContent = busy ? 'Stop' : 'Ask';
  $('ask').disabled = false;
  $('pause').disabled = false;
  for (const id of ['qInput','mode','propose','resolve','discard']) $(id).disabled = busy;
  $('propose').disabled = busy || !!d.anchor.stale || (!d.thread.length && !d.draft?.trim());
  $('resolve').title = 'Keep this discussion without editing the answer';
  thread.innerHTML = turns(d.thread);
  if (d.anchor.stale) thread.insertAdjacentHTML('beforeend','<p class="note">This passage changed. Select its current wording in the answer to reconnect this discussion.</p>');
  if (!active(d)) {
    thread.insertAdjacentHTML('beforeend','<button id="reopen" class="outline">Reopen discussion</button>');
    $('reopen').onclick = () => { d.status = 'open'; save(); decorate(m); render(); };
  } else if (d.proposal && !d.anchor.stale) {
    const p = d.proposal;
    thread.insertAdjacentHTML('beforeend',`<div class="card"><strong>${esc(p.mode[0].toUpperCase() + p.mode.slice(1))} · proposed edit</strong>
      <p class="note">${esc(p.why)}</p>
      <div class="${p.mode === 'rewrite' ? 'before' : 'excerpt'}">${esc(p.find)}</div>
      <label>${{rewrite:'Replace with',expand:'Add below this block',footnote:'Attach a footnote'}[p.mode]}
      <textarea class="after" id="replacement">${esc(p.replace)}</textarea></label>
      <div class="row"><button class="primary" id="accept">Accept</button><button class="outline" id="revise">Revise with my note</button>
      <button id="reject">Reject edit</button></div></div>`);
    $('replacement').oninput = e => { p.replace = e.target.value; save(180); };
    $('accept').onclick = () => accept(m,d);
    $('revise').onclick = () => requestSide('propose', true);
    $('reject').onclick = () => { d.proposal = null; save(); renderSide(); };
    for (const id of ['replacement','accept','revise','reject']) $(id).disabled = busy;
  }
  if (busy) thread.insertAdjacentHTML('beforeend','<div class="busy" role="status">Thinking…</div>');
  thread.scrollTop = thread.scrollHeight;
}

async function api(kind,payload,signal) {
  const response = await fetch('/api/' + kind, { method:'POST', signal, headers:{'Content-Type':'application/json'}, body:JSON.stringify({...payload,agent:state.agent}) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

async function sendChat() {
  const c = conv();
  if (jobs.has(c.id)) return jobs.get(c.id).abort();
  const text = $('input').value.trim();
  if (!text || focus || historyMessage) return;
  const controller = new AbortController();
  jobs.set(c.id,controller);
  if (!c.retry || text !== c.retry) c.messages.push({ id:uid(), role:'user', content:text });
  if (c.title === 'New chat') c.title = text.slice(0,60);
  $('input').value = c.draft = c.error = c.retry = '';
  save();
  render();
  $('messages').scrollTop = $('messages').scrollHeight;
  try {
    const messages = c.messages.map(m => ({role:m.role, content:withNotes(m)}));
    const {content} = await api('chat',{messages},controller.signal);
    controller.signal.throwIfAborted();
    c.messages.push(prepare({ id:uid(), role:'assistant', content }));
  } catch (error) {
    c.error = controller.signal.aborted ? 'Stopped. Send again to retry.' : error.message;
    c.draft = c.retry = text;
  } finally {
    jobs.delete(c.id);
    save();
    if (c === conv()) {
      const box = $('messages');
      const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 75;
      $('input').value = c.draft;
      render();
      if (atEnd && !focus && !historyMessage) jump(article(c.messages.at(-1)));
    }
  }
}

async function requestSide(kind, revise = false) {
  const d = focus;
  if (!d || !active(d)) return;
  if (jobs.has(d.id)) return jobs.get(d.id).abort();
  const m = msgById(d.msgId);
  const question = $('qInput').value.trim();
  if (kind === 'ask' && !question) return;
  if (kind === 'propose' && d.anchor.stale) return;
  const controller = new AbortController();
  const base = version(m);
  const payload = {
    questionContext:questionFor(conv(),m), message:m.content, selection:d.anchor.text,
    start:d.anchor.start, notes:notesText(m), mode:d.mode,
    thread:d.thread.filter(t => t.role !== 'note'), question
  };
  if (revise) {
    payload.feedback = question || 'Try a different wording.';
    payload.previous = d.proposal.replace;
  }
  if (question) {
    const user = { role:'user', content:question };
    d.thread.push(user);
    if (kind === 'propose' && !revise) payload.thread.push(user);
    $('qInput').value = d.draft = '';
  }
  jobs.set(d.id,controller);
  d.pending = true;
  save();
  renderSide();
  try {
    const result = await api(kind,payload,controller.signal);
    controller.signal.throwIfAborted();
    if (kind === 'ask') d.thread.push({role:'assistant',content:result.content});
    else {
      if (version(m) !== base) throw new Error('The answer changed. Request a new proposal.');
      const start = d.anchor.text ? d.anchor.start : m.content.indexOf(result.find);
      d.proposal = {...result, start, mode:d.mode, base};
    }
  } catch (error) {
    d.thread.push({role:'note',content:controller.signal.aborted ? 'Stopped.' : error.message});
    if (question) d.draft = question;
  } finally {
    jobs.delete(d.id);
    d.pending = false;
    save();
    if (article(m)) {
      decorate(m);
      renderNav();
      highlights();
    }
    if (d === focus) {
      $('qInput').value = d.draft || '';
      renderSide();
      $('qInput').focus({preventScroll:true});
    }
  }
}

function moveAnchor(anchor,start,end,inserted) {
  if (!anchor?.text || anchor.stale) return;
  if (anchor.start >= end) anchor.start += inserted - (end - start);
  else if (anchor.start + anchor.text.length > start) anchor.stale = true;
}
function snapshot(m) {
  return { content:m.content, notes:structuredClone(m.notes), marks:structuredClone(m.marks), bookmarks:structuredClone(m.bookmarks),
    anchors:Object.fromEntries(m.discussions.map(d => [d.id,{...d.anchor}])) };
}
function updateAnswer(m,revision) {
  m.revisions.push({...revision,at:now()});
  for (const d of m.discussions) {
    if (d.proposal) {
      d.proposal = null;
      d.thread.push({role:'note',content:'The answer changed. Request a fresh proposal.'});
    }
  }
  originals.delete(m.id);
  renderMessage(m,true);
  save();
  render();
}

function accept(m,d) {
  const p = d.proposal;
  if (!p || jobs.has(d.id) || !p.replace.trim()) return;
  if (p.base !== version(m) || d.anchor.stale || !m.content.startsWith(p.find,p.start)) return alert('The passage changed. Request a new edit.');
  const before = snapshot(m);
  const pos = position();
  const anchor = {start:p.start,text:p.find};
  if (p.mode === 'footnote') {
    m.notes.push({anchor,text:p.replace});
    d.anchor = {...anchor};
  } else {
    const expand = p.mode === 'expand';
    const block = blockAt(answer(m),p.start + p.find.length - 1);
    if (expand && !block) return alert('Select a text block to expand.');
    const start = expand ? +block.dataset.end : p.start;
    const end = expand ? start : p.start + p.find.length;
    const insert = expand ? '\n\n' + p.replace + '\n' : p.replace;
    const anchors = [...m.discussions.map(other => other.anchor), ...m.notes.map(n => n.anchor), ...m.marks, ...m.bookmarks];
    for (const a of anchors) moveAnchor(a,start,end,insert.length);
    m.content = m.content.slice(0,start) + insert + m.content.slice(end);
    m.marks = m.marks.filter(a => !a.stale);
    const updated = {start:start + (expand ? 2 : 0),text:p.replace};
    m.bookmarks = m.bookmarks.map(mark => mark.stale ? {...updated} : mark);
    m.marks.push(updated);
    d.anchor = expand ? anchor : {...updated};
    if (pos?.id === m.id && +pos.start >= end) pos.start = String(+pos.start + insert.length - (end - start));
  }
  d.status = 'applied';
  d.proposal = null;
  d.version = version(m) + 1;
  focus = null;
  updateAnswer(m,{...p,before,thread:structuredClone(d.thread),discussionId:d.id});
  restorePosition(pos);
}

function past(m,index) {
  if (index === m.revisions.length) return snapshot(m);
  if (index === 0) return m.revisions[0]?.before || {content:m.original,notes:[],marks:[]};
  if (m.revisions[index].before) return m.revisions[index].before;
  let content = m.original;
  for (const r of m.revisions.slice(0,index)) {
    if (!content.includes(r.find)) return null;
    const at = content.indexOf(r.find);
    content = content.slice(0,at) + r.replace + content.slice(at + r.find.length);
  }
  return {content,notes:[],marks:[]};
}

function restore(m,index) {
  const target = past(m,index);
  if (!target || !confirm('Restore version ' + (index+1) + ' as a new version?')) return;
  const before = snapshot(m);
  m.content = target.content;
  m.notes = structuredClone(target.notes);
  m.marks = structuredClone(target.marks);
  for (const d of m.discussions) {
    if (target.anchors?.[d.id]) d.anchor = {...target.anchors[d.id]};
    else if (d.anchor.text) d.anchor.stale = true;
  }
  m.bookmarks = structuredClone(target.bookmarks ?? m.bookmarks.filter(mark => !mark.text));
  updateAnswer(m,{before,mode:'restore',find:before.content,replace:m.content,why:'Restored v' + (index+1),thread:[]});
  jump(article(m));
}

function renderHistory(m) {
  $('actions').hidden = true;
  $('sideTitle').textContent = 'Version history';
  $('quote').textContent = '';
  const thread = $('thread');
  thread.innerHTML = '';
  for (let index = m.revisions.length; index >= 0; index--) {
    const r = m.revisions[index-1];
    const card = document.createElement('section');
    card.className = 'card';
    const current = index === m.revisions.length;
    card.innerHTML = `<strong>v${index+1} · ${esc(r?.mode || (r ? 'rewrite' : 'Original'))}${current ? ' · Current' : ''}</strong>
      ${r ? `<p><time>${esc(date(r.at))}</time></p><p>${esc(r.why)}</p>
      <details><summary>Changes</summary><div class="before">${esc(r.find)}</div><div class="after">${esc(r.replace)}</div></details>
      ${r.thread?.length ? '<details><summary>Discussion</summary>' + turns(r.thread) + '</details>' : ''}` : ''}
      <details class="preview"><summary>Read version</summary><div></div></details>
      ${current ? '' : '<button class="outline">Restore as new version</button>'}`;
    const preview = card.querySelector('.preview');
    preview.ontoggle = () => {
      if (!preview.open) return;
      const data = past(m,index);
      preview.querySelector('div').innerHTML = data ? renderContent(withNotes(data)) : 'This version could not be reconstructed.';
    };
    if (!current) card.querySelector('button.outline').onclick = () => restore(m,index);
    thread.append(card);
  }
  thread.scrollTop = 0;
}

function exportConversation() {
  const c = conv();
  const lines = ['# ' + c.title,''];
  function writeTurns(thread) {
    for (const t of thread) lines.push('**' + t.role + '**', '', t.content, '');
  }
  for (const m of c.messages) {
    lines.push('## ' + (m.role === 'user' ? 'You' : 'Assistant'),'',withNotes(m),'');
    for (const d of m.discussions || []) {
      lines.push('### Discussion · ' + d.status,'',d.anchor.text || 'Whole answer','');
      writeTurns(d.thread);
      if (d.proposal) lines.push('Proposed edit', '', d.proposal.replace, '');
    }
    for (const r of m.revisions || []) {
      lines.push('### ' + (r.mode || 'rewrite') + ' · ' + r.at,'',r.why,'','**Before**', '', r.find,'','**After**','',r.replace,'');
      if (!m.discussions.some(d => d.id === r.discussionId)) writeTurns(r.thread || []);
    }
  }
  download(c.title.replace(/[^\p{L}\p{N}-]+/gu,'-').slice(0,60) + '.md', lines.join('\n'), 'text/markdown');
}

const floating = $('floating');
const menu = $('selectionMenu');
function toggleBookmark(m,anchor) {
  const index = m.bookmarks.findIndex(a => a.start === anchor.start && a.text === anchor.text);
  if (index < 0) m.bookmarks.push(anchor);
  else m.bookmarks.splice(index,1);
  renderMessage(m);
  outline = true;
  renderNav();
  save();
}
document.addEventListener('selectionchange', () => {
  const sel = getSelection();
  if (!sel.rangeCount || sel.isCollapsed) { menu.hidden = true; return; }
  const range = sel.getRangeAt(0);
  const el = sel.anchorNode.parentElement?.closest('.msg.assistant');
  const m = el && msgById(el.dataset.id);
  if (!m || originals.has(m.id)) { menu.hidden = true; return; }
  const anchor = selectionAnchor(answer(m),m.content,range);
  menu.hidden = !anchor;
  if (!anchor) return;
  const rect = range.getBoundingClientRect();
  const reconnect = focus?.anchor.stale && active(focus) && focus.msgId === m.id;
  floating.innerHTML = icon('ask') + (reconnect ? 'Reconnect discussion' : 'Ask about this');
  menu.style.left = Math.max(0, Math.min(rect.left,innerWidth-menu.offsetWidth-10)) + 'px';
  menu.style.top = (rect.bottom + 54 < innerHeight ? rect.bottom + 6 : Math.max(0,rect.top-46)) + 'px';
  const marked = m.bookmarks.some(a => a.start === anchor.start && a.text === anchor.text);
  $('markPassage').classList.toggle('on',marked);
  $('markPassage').title = marked ? 'Remove bookmark' : 'Bookmark passage';
  $('markPassage').onclick = () => {
    sel.removeAllRanges();
    toggleBookmark(m,anchor);
  };
  floating.onclick = () => {
    menu.hidden = true;
    sel.removeAllRanges();
    if (reconnect) {
      focus.anchor = anchor;
      focus.version = version(m);
      decorate(m);
      save();
      render();
    } else start(m,anchor);
  };
});
menu.onmousedown = event => event.preventDefault();
document.addEventListener('scroll', () => { menu.hidden = true; },true);
$('messages').onclick = event => {
  const button = event.target.closest('[data-act]');
  if (!button) return;
  const m = msgById(button.closest('.msg').dataset.id);
  const action = button.dataset.act;
  if (action === 'focus') return start(m);
  if (action === 'history') {
    const pos = position();
    leavePanel();
    historyMessage = m;
    render();
    restorePosition(pos);
  }
  if (action === 'original') {
    if (focus) closePanel();
    if (!originals.delete(m.id)) originals.add(m.id);
    renderMessage(m,true);
    renderNav();
    highlights();
  }
  if (action === 'bookmark') {
    toggleBookmark(m,{start:0,text:''});
  }
};
$('input').oninput = event => { conv().draft = event.target.value; save(200); };
$('qInput').oninput = event => {
  focus.draft = event.target.value;
  $('propose').disabled = !!focus.anchor.stale || (!focus.thread.length && !focus.draft.trim());
  save(200);
};
$('mode').onchange = event => { focus.mode = event.target.value; save(); };
$('send').onclick = sendChat;
$('ask').onclick = () => requestSide('ask');
$('propose').onclick = () => requestSide('propose');
for (const [input,button] of [['input','send'],['qInput','ask']]) {
  $(input).onkeydown = event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      $(button).click();
    }
  };
}
$('pause').onclick = () => closePanel(true);
$('modeChat').onclick = $('closeSide').onclick = closePanel;
$('modeQuestion').onclick = () => {
  const last = assistantMessages().at(-1);
  if (last && !focus) { start(last); jump(article(last)); }
};
$('resolve').onclick = () => {
  const m = msgById(focus.msgId);
  focus.status = 'resolved';
  focus.proposal = null;
  decorate(m);
  save();
  closePanel();
};
$('discard').onclick = () => {
  if (!confirm('Discard this discussion and its draft?')) return;
  const m = msgById(focus.msgId);
  m.discussions = m.discussions.filter(d => d !== focus);
  focus = null;
  decorate(m);
  save();
  closePanel();
};
$('chatsTab').onclick = () => { outline = false; renderNav(); };
$('outlineTab').onclick = () => { outline = true; renderNav(); };
$('newConv').onclick = newConversation;
$('collapse').onclick = $('expand').onclick = () => {
  const pos = position();
  localStorage.setItem('focusChat.collapsed', document.body.classList.toggle('collapsed') ? '1':'0');
  restorePosition(pos);
};
document.body.classList.toggle('collapsed',narrow() || localStorage.getItem('focusChat.collapsed') === '1');
$('export').onclick = exportConversation;
$('agentSel').onchange = e => { state.agent = {id:e.target.value}; renderAgentPicker(); save(); };
$('modelSel').onchange = e => { state.agent.model = e.target.value; renderAgentPicker(); save(); };
$('effortSel').onchange = e => { state.agent.effort = e.target.value; save(); };
$('import').onclick = () => $('importFile').click();
$('importFile').onchange = async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  $('import').disabled = true;
  $('import').textContent = 'Importing…';
  try {
    const result = await api('import',{html:await file.text()});
    if (!result.messages.length) throw new Error('No messages found in this export.');
    const c = {id:uid(),title:result.title,created:now(),messages:result.messages.map(m => prepare({id:uid(),...m}))};
    state.conversations.unshift(c);
    switchChat(c);
    if (result.converted < result.total) alert('Some graphics were preserved as source code.');
  } catch (error) { alert(error.message); }
  finally {
    $('import').disabled = false;
    $('import').innerHTML = icon('up') + 'Import from ChatGPT';
  }
};

async function init() {
  const [config,response] = await Promise.all([fetch('/api/config'),fetch('/api/state')]);
  if (!config.ok || !response.ok || !response.headers.get('ETag')) throw new Error('Restart the Focus Chat server and reload.');
  agents = (await config.json()).agents;
  etag = response.headers.get('ETag');
  state = await response.json();
  for (const c of state.conversations) c.messages.forEach(prepare);
  renderAgentPicker();
  if (!state.conversations.length) return newConversation();
  state.currentId = conv()?.id || state.conversations[0].id;
  $('input').value = conv().draft || '';
  render();
  restorePosition(readPosition(conv()));
}
init().catch(error => { $('chatStatus').textContent = error.message; });
