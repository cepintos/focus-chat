const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;' }[c]));

const WIDGET = /```widget\n([\s\S]*?)\n```/g;
const WIDGET_BASE = '<style>html,body{height:auto!important;min-height:0!important}body{margin:0;padding:12px;font:14px/1.5 system-ui,-apple-system,sans-serif;color:#1f1e1c;background:#fff}svg{max-width:100%;height:auto}</style>';
const WIDGET_SIZER = '<script>(()=>{const s=()=>{let b=0;for(const e of document.body.children)b=Math.max(b,e.getBoundingClientRect().bottom+scrollY);const h=Math.ceil(Math.max(b+12,document.body.scrollHeight));if(h>12)parent.postMessage({widgetHeight:h},"*")};new ResizeObserver(s).observe(document.body);addEventListener("load",s);addEventListener("resize",s);setTimeout(s,300)})();<\/script>';

// Widgets run in a sandbox without same-origin access, so their scripts cannot touch this page or its storage.
const widgetFrame = (html) =>
  `<iframe class="widget" sandbox="allow-scripts" srcdoc="${esc('<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; script-src \'unsafe-inline\'; img-src data:">' + WIDGET_BASE + '</head><body>' + html + WIDGET_SIZER + '</body></html>')}"></iframe>`;

window.addEventListener('message', (e) => {
  if (!e.data || typeof e.data.widgetHeight !== 'number') return;
  for (const f of document.querySelectorAll('iframe.widget')) if (f.contentWindow === e.source) f.style.height = Math.min(e.data.widgetHeight + 4, 2000) + 'px';
});

// Minimal Markdown: headings, tables, lists, quotes, code, rules, bold, italic, inline code, links.
// KaTeX output keeps its LaTeX source in data-src, so selections and highlights can map back to it.
const DISPLAY_MATH = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]/g;
const INLINE_MATH = /\\\((.+?)\\\)|\$(?=\S)([^$\n]+?)(?<=\S)\$(?!\d)/g;
function tex(source, body, display) {
  if (!window.katex) return esc(source);
  const html = katex.renderToString(body.trim(), { displayMode: display, throwOnError: false, output: 'html' });
  return `<span class="math" data-src="${esc(source)}">${html}</span>`;
}

function inlineMd(src) {
  const codes = [], maths = [];
  const s = esc(src.replace(/`([^`\n]+)`/g, (_, c) => `\u0000${codes.push(c) - 1}\u0000`)
    .replace(INLINE_MATH, (all, a, b) => `\u0002${maths.push(tex(all, a ?? b, false)) - 1}\u0002`))
    .replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*\w])\*([^*\n]+?)\*(?![*\w])/g, '$1<em>$2</em>')
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${esc(codes[i])}</code>`)
    .replace(/\u0002(\d+)\u0002/g, (m, i) => maths[i] ?? m);
}

const LIST_ITEM = /^\s*([-*+]|\d+[.)])\s+/;
const isTableSep = (l) => /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(l);
const tableCells = (l) => l.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => inlineMd(c.trim().replace(/\\\|/g, '|')));
const startsTable = (lines, i) => lines[i].includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1]);

function md(src, offset = null) {
  const maths = [];
  const formulas = [];
  src = src.replace(DISPLAY_MATH, (all, a, b) => {
    formulas.push(all);
    return `\u0001${maths.push(tex(all, a ?? b, true)) - 1}\u0001`;
  });
  const positions = [offset];
  const lines = src.split('\n');
  for (const line of lines) {
    const original = line.replace(/\u0001(\d+)\u0001/g, (_, index) => formulas[index]);
    positions.push(positions.at(-1) + original.length + 1);
  }
  let html = '', i = 0, m;
  while (i < lines.length) {
    const l = lines[i];
    const first = i, previous = html.length;
    if (!l.trim()) { i++; continue; }
    if (/^```/.test(l)) {
      const buf = [];
      for (i++; i < lines.length && !/^```\s*$/.test(lines[i]); i++) buf.push(lines[i]);
      i++;
      html += `<pre><code>${esc(buf.join('\n'))}</code></pre>`;
    } else if ((m = l.match(/^(#{1,6})\s+(.*)$/))) {
      html += `<h${m[1].length}>${inlineMd(m[2])}</h${m[1].length}>`; i++;
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(l)) {
      html += '<hr>'; i++;
    } else if (startsTable(lines, i)) {
      const head = tableCells(l), rows = [];
      for (i += 2; i < lines.length && lines[i].includes('|') && lines[i].trim(); i++) rows.push(tableCells(lines[i]));
      html += `<table><thead><tr>${head.map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>` +
        rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('') + '</tbody></table>';
    } else if (/^>/.test(l)) {
      const buf = [];
      while (i < lines.length && /^>/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, ''));
      html += `<blockquote>${md(buf.join('\n'))}</blockquote>`;
    } else if ((m = l.match(LIST_ITEM))) {
      const tag = /\d/.test(m[1]) ? 'ol' : 'ul', items = [];
      while (i < lines.length && LIST_ITEM.test(lines[i])) {
        let item = lines[i++].replace(LIST_ITEM, '');
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !LIST_ITEM.test(lines[i])) item += ' ' + lines[i++].trim();
        items.push(item);
      }
      html += `<${tag}>${items.map((x) => `<li>${inlineMd(x)}</li>`).join('')}</${tag}>`;
    } else {
      const buf = [lines[i++]];
      while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|```|>)/.test(lines[i]) && !LIST_ITEM.test(lines[i]) && !startsTable(lines, i)) buf.push(lines[i++]);
      html += `<p>${buf.map(inlineMd).join('<br>')}</p>`;
    }
    if (offset !== null) {
      const end = positions[Math.min(i, lines.length)] - 1;
      const attrs = ' data-start="' + positions[first] + '" data-end="' + end + '"';
      html = html.slice(0, previous) + html.slice(previous).replace(/^<\w+/, tag => tag + attrs);
    }
  }
  return html.replace(/\u0001(\d+)\u0001/g, (m, i) => maths[i] ?? m);
}

function renderContent(content, indexed = false) {
  let html = '', pos = 0;
  const text = (t) => (t.trim() ? `<div class="md">${md(t, indexed ? pos : null)}</div>` : '');
  for (const w of content.matchAll(WIDGET)) {
    html += text(content.slice(pos, w.index)) + widgetFrame(w[1]);
    pos = w.index + w[0].length;
  }
  return html + text(content.slice(pos));
}

function blocks(root) {
  return [...root.querySelectorAll('.md > [data-start]')];
}

function blockAt(root, offset) {
  return blocks(root).find(el => +el.dataset.start <= offset && +el.dataset.end > offset);
}

function textMap(block, content) {
  const start = +block.dataset.start;
  const source = content.slice(start, +block.dataset.end);
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  const entries = [];
  let cursor = 0;
  for (let node; (node = walker.nextNode());) {
    const math = node.nodeType === Node.ELEMENT_NODE && node.classList.contains('math');
    if (!math && (node.nodeType !== Node.TEXT_NODE || node.parentElement.closest('.math'))) continue;
    const value = math ? node.dataset.src : node.data;
    if (!value) continue;
    const at = source.indexOf(value, cursor);
    if (at < 0) {
      if (!value.trim()) continue;
      return [];
    }
    entries.push({ node, math, start: start + at, end: start + at + value.length });
    cursor = at + value.length;
  }
  return entries;
}

function selectionAnchor(root, content, range) {
  const chosen = blocks(root).filter(block => range.intersectsNode(block));
  if (!chosen.length || !root.contains(range.commonAncestorContainer)) return;
  const maps = chosen.map(block => textMap(block, content));
  if (maps.some((map,i) => !map.length && chosen[i].textContent.trim())) return;
  const entries = maps.flat().filter(e => range.intersectsNode(e.node));
  if (!entries.length) return;
  const first = entries[0], last = entries.at(-1);
  let start = first.start, end = last.end;
  if (first.node === range.startContainer) start += range.startOffset;
  if (last.node === range.endContainer) end = last.start + range.endOffset;
  while (start < end && /\s/.test(content[start])) start++;
  while (end > start && /\s/.test(content[end - 1])) end--;
  if (start === end) return;
  for (const mark of ['**', '\x60', '*']) {
    if (content.slice(start, end).split(mark).length % 2 === 0) {
      if (content.slice(start - mark.length, start) === mark) start -= mark.length;
      else if (content.startsWith(mark, end)) end += mark.length;
      else return;
    }
  }
  const text = content.slice(start, end);
  if (text.includes('\x60\x60\x60widget')) return;
  return { start, text };
}

function passageRange(root, content, anchor) {
  if (!anchor?.text || anchor.stale || !content.startsWith(anchor.text, anchor.start)) return;
  const end = anchor.start + anchor.text.length;
  const entries = blocks(root).filter(b => +b.dataset.end > anchor.start && +b.dataset.start < end)
    .flatMap(b => textMap(b, content)).filter(e => e.end > anchor.start && e.start < end);
  if (!entries.length) return;
  const first = entries[0], last = entries.at(-1);
  const range = document.createRange();
  if (first.math) range.setStartBefore(first.node);
  else range.setStart(first.node, Math.max(0, anchor.start - first.start));
  if (last.math) range.setEndAfter(last.node);
  else range.setEnd(last.node, Math.min(last.end, end) - last.start);
  return range;
}
