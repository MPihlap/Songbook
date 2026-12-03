// Sheet rendering + pagination. Measures every unit in a hidden DOM node with the exact
// same CSS the printed page uses, then packs them into page columns. Preview == PDF.
import { parseSong, targetKey, classify, noteIsFor } from './chords.js';

export const PAPER = { A4: { w: 210, h: 297 }, Letter: { w: 215.9, h: 279.4 } };
const MM = 96 / 25.4;
const MARGIN = { t: 13, b: 15, l: 14, r: 14 };
const COL_GAP = 8;

export const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function geometry(paper, columns) {
  const p = PAPER[paper] || PAPER.A4;
  const contentW = p.w - MARGIN.l - MARGIN.r;
  const colW = (contentW - COL_GAP * (columns - 1)) / columns;
  const contentH = p.h - MARGIN.t - MARGIN.b;
  return { ...p, paper, m: MARGIN, gap: COL_GAP, columns, contentW, colW, contentH,
    contentWpx: contentW * MM, colWpx: colW * MM, contentHpx: contentH * MM };
}

let measureEl;
function measurer() {
  if (!measureEl) {
    measureEl = document.createElement('div');
    measureEl.className = 'sheet measure';
    measureEl.setAttribute('aria-hidden', 'true');
    document.body.appendChild(measureEl);
  }
  return measureEl;
}

/** Text -> HTML with per-character classes: chord tokens (c/s) and highlight marks (m-hl/m-cue/m-del). */
export function richHtml(text, marks = [], chordLine = false) {
  const cls = new Array(text.length).fill('');
  if (chordLine) {
    for (const m of text.matchAll(/\S+/g)) {
      const c = classify(m[0]) === 'chord' ? 'c' : 's';
      for (let i = m.index; i < m.index + m[0].length; i++) cls[i] = c;
    }
  }
  for (const mk of marks) {
    for (let i = Math.max(0, mk.s); i < Math.min(mk.e, text.length); i++) cls[i] += ` m-${mk.type}`;
  }
  let out = '', i = 0;
  while (i < text.length) {
    let j = i + 1;
    while (j < text.length && cls[j] === cls[i]) j++;
    const chunk = esc(text.slice(i, j));
    out += cls[i] ? `<span class="${cls[i].trim()}">${chunk}</span>` : chunk;
    i = j;
  }
  return out;
}
export const chordLineHtml = (line, marks) => richHtml(line, marks, true);

/** Columns where a line can break: a space in both the lyric and chord line (no word or chord is split). */
function breakSegments(chords, lyric, max, indent) {
  const len = Math.max(chords.length, lyric.length);
  if (len <= max) return [[0, len]];
  const gap = (i) => (lyric[i] ?? ' ') === ' ' && (chords[i] ?? ' ') === ' ';
  const segs = [];
  let a = 0, width = max;
  while (len - a > width) {
    let br = -1;
    for (let i = a + width; i > a; i--) if (gap(i)) { br = i; break; }
    if (br < 0) br = a + width;
    segs.push([a, br]);
    a = br;
    while (a < len && gap(a)) a++;
    width = max - indent;
  }
  if (a < len) segs.push([a, len]);
  return segs;
}
const sliceMarks = (marks = [], a, b, shift) => marks
  .filter((m) => m.e > a && m.s < b)
  .map((m) => ({ s: Math.max(m.s, a) - a + shift, e: Math.min(m.e, b) - a + shift, type: m.type }));

/** Split a unit into column-width pieces, chords travelling with their lyric. */
function wrapUnit(u, max) {
  if (u.kind === 'comment' || u.kind === 'mnote') return [u];
  const chords = u.kind === 'lyric' ? '' : u.chords;
  const lyric = u.kind === 'chords' ? '' : (u.kind === 'lyric' ? u.text : u.lyric);
  const lmarks = u.kind === 'lyric' ? u.marks : u.lyricMarks;
  const INDENT = 2;
  const segs = breakSegments(chords, lyric, max, INDENT);
  if (segs.length === 1) return [u];
  return segs.map(([a, b], k) => {
    const pad = k ? ' '.repeat(INDENT) : '';
    const c = (pad + chords.slice(a, b)).trimEnd();
    const l = (pad + lyric.slice(a, b)).trimEnd();
    const shift = pad.length;
    const piece = { line: u.line, wrapped: true };
    if (c.trim() && l.trim()) return { ...piece, kind: 'pair', chords: c, chordMarks: sliceMarks(u.chordMarks, a, b, shift), lyric: l, lyricMarks: sliceMarks(lmarks, a, b, shift) };
    if (c.trim()) return { ...piece, kind: 'chords', chords: c, chordMarks: sliceMarks(u.chordMarks, a, b, shift) };
    return { ...piece, kind: 'lyric', text: l, marks: sliceMarks(lmarks, a, b, shift) };
  });
}

function unitHtml(u) {
  const dl = `data-line="${u.line}"`;
  switch (u.kind) {
    case 'pair': return `<div class="u" ${dl}><div class="cl">${chordLineHtml(u.chords, u.chordMarks)}</div><div class="ly">${richHtml(u.lyric, u.lyricMarks)}</div></div>`;
    case 'chords': return `<div class="u" ${dl}><div class="cl">${chordLineHtml(u.chords, u.chordMarks)}</div></div>`;
    case 'comment': return `<div class="u cm" ${dl}>${esc(u.text)}</div>`;
    case 'mnote': return `<div class="u mn" ${dl}><b>${esc(u.who)}:</b> ${esc(u.text)}</div>`;
    default: return `<div class="u" ${dl}><div class="ly">${richHtml(u.text, u.marks)}</div></div>`;
  }
}
const labelHtml = (l, note) => `<div class="lbl">${esc(l)}${note ? ` <span class="note">${esc(note)}</span>` : ''}</div>`;
const GAP_HTML = '<div class="gap"></div>';

function songHeaderHtml(song, key, transpose, badge, privateNote) {
  const tempo = String(song.tempo || '').trim();
  const meta = [
    key && `Key <b>${esc(key)}</b>${transpose ? ` <span class="tr">(${transpose > 0 ? '+' : ''}${transpose})</span>` : ''}`,
    Number(song.capo) > 0 && `Capo <b>${Number(song.capo)}</b>`,
    tempo && (/^\d+$/.test(tempo) ? `<b>${tempo}</b> BPM` : esc(tempo)),
    song.duration && esc(song.duration),
  ].filter(Boolean);
  return `<div class="sh">
    <div class="sh-t">${badge != null ? `<span class="sh-n">${esc(badge)}</span>` : ''}${esc(song.title || 'Untitled')}</div>
    <div class="sh-r"><span>${esc(song.artist || '')}</span><span class="sh-m">${meta.join('<i>·</i>')}</span></div>
    ${privateNote ? `<div class="sh-pn"><b>${esc(privateNote.who)}:</b> ${esc(privateNote.text)}</div>` : ''}
  </div>`;
}

function pack(sections, headerHtml, geo, fontPt) {
  const M = measurer();
  M.style.fontSize = `${fontPt}pt`;
  // monospace character width at this size -> how many columns fit
  M.innerHTML = `<div class="u"><span class="ly">${'0'.repeat(100)}</span></div>`;
  const cw = M.firstChild.firstChild.getBoundingClientRect().width / 100;
  const maxChars = Math.max(8, Math.floor((geo.colWpx - 1) / cw));
  const wrapped = new Set();
  const secs = sections.map((s) => {
    const items = [];
    if (s.label) items.push({ html: labelHtml(s.label, s.note), keep: true });
    for (const u of s.units) {
      const pieces = wrapUnit(u, maxChars);
      if (pieces.length > 1) wrapped.add(u.line);
      // keep the pieces of one wrapped line together
      const html = pieces.map(unitHtml);
      items.push({ html: html.length > 1 ? `<div class="wrapgrp">${html.join('')}</div>` : html[0], line: u.line });
    }
    return items;
  }).filter((s) => s.length);

  M.innerHTML = `<div style="width:${geo.contentWpx}px">${headerHtml}</div>`
    + `<div class="mcol" style="width:${geo.colWpx}px">${GAP_HTML}${secs.flat().map((i) => i.html).join('')}</div>`;
  const headerH = M.firstChild.getBoundingClientRect().height;
  const kids = M.lastChild.children;
  const gapH = kids[0].getBoundingClientRect().height;
  const overflow = new Set();
  let k = 1;
  for (const s of secs) {
    for (const it of s) {
      const el = kids[k++];
      it.h = el.getBoundingClientRect().height;
      if (it.line != null && el.scrollWidth > el.clientWidth + 1) overflow.add(it.line);
    }
  }
  // keep labels with the unit that follows them
  const secChunks = secs.map((items) => {
    const chunks = [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it.keep && items[i + 1]) {
        chunks.push({ html: [it.html, items[i + 1].html], h: it.h + items[i + 1].h });
        i++;
      } else chunks.push({ html: [it.html], h: it.h });
    }
    return chunks;
  });

  const capFirst = geo.contentHpx - headerH - 1;
  const capRest = geo.contentHpx - 1;
  const pages = [];
  let page, ci, used, cap;
  const newPage = () => {
    page = { cols: Array.from({ length: geo.columns }, () => []) };
    pages.push(page);
    ci = 0; used = 0; cap = pages.length === 1 ? capFirst : capRest;
  };
  const nextCol = () => { if (++ci >= geo.columns) newPage(); else used = 0; };
  const put = (c) => { page.cols[ci].push(...c.html); used += c.h; };
  const putGap = () => { page.cols[ci].push(GAP_HTML); used += gapH; };

  newPage();
  for (const chunks of secChunks) {
    const total = chunks.reduce((a, c) => a + c.h, 0);
    const g = used > 0 ? gapH : 0;
    if (used + g + total <= cap) {
      if (g) putGap();
      chunks.forEach(put);
      continue;
    }
    const freshCap = ci + 1 < geo.columns ? cap : capRest;
    if (used > 0 && total <= freshCap) {
      nextCol();
      chunks.forEach(put);
      continue;
    }
    chunks.forEach((c, i) => {
      const g2 = i === 0 && used > 0 ? gapH : 0;
      if (used > 0 && used + g2 + c.h > cap) nextCol();
      else if (g2) putGap();
      put(c);
    });
  }
  return { pages, overflow, wrapped, fontSize: fontPt };
}

/**
 * Lay out one song.
 * opts: { settings, transpose, badge, layout (overrides song.layout) }
 * returns { pages, overflow:Set<line>, fontSize, key, geo, headerHtml, layout }
 */
/**
 * notes: which personal notes to show. { mode: 'mine' | 'all' | 'none', me: member name or null }.
 * 'mine' shows {Name: ...} lines tagged for `me` plus `song.my_note`; 'all' shows every tagged line plus my_note.
 */
export function layoutSong(song, { settings, transpose = 0, badge = null, layout: override, notes = { mode: 'none' } } = {}) {
  const layout = { fontSize: settings.fontSize, columns: settings.columns, fit: false, ...(song.layout || {}), ...(override || {}) };
  layout.columns = Math.min(3, Math.max(1, Number(layout.columns) || 1));
  const { key, flats } = targetKey(song.key, song.body, transpose);
  const keepNote = (u) => u.kind !== 'mnote'
    || (u.text.trim() && (notes.mode === 'all' || (notes.mode === 'mine' && noteIsFor(u.who, notes.me))));
  // highlights with an owner (==@Meelis …==) follow the same rule as personal cues
  const showMark = (m) => !m.owner || notes.mode === 'all' || (notes.mode === 'mine' && noteIsFor(m.owner, notes.me));
  const ownMarks = (u) => {
    const v = { ...u };
    for (const k of ['marks', 'lyricMarks', 'chordMarks']) if (v[k]) v[k] = v[k].filter(showMark);
    return v;
  };
  const sections = parseSong(song.body || '', { transpose, flats }).sections
    .map((sec) => ({ ...sec, units: sec.units.filter(keepNote).map(ownMarks) }))
    .filter((sec) => sec.units.length || sec.label);
  const privateNote = notes.mode !== 'none' && notes.me && String(song.my_note || '').trim()
    ? { who: notes.me, text: song.my_note.trim() } : null;
  const headerHtml = songHeaderHtml(song, key, transpose, badge, privateNote);
  const geo = geometry(settings.paper, layout.columns);
  const base = Number(layout.fontSize) || 11;
  let res = pack(sections, headerHtml, geo, base);

  if (layout.fit && (res.pages.length > 1 || res.overflow.size)) {
    let lo = 5, hi = base, best = null;
    for (let i = 0; i < 9 && hi - lo > 0.1; i++) {
      const mid = (lo + hi) / 2;
      const r = pack(sections, headerHtml, geo, mid);
      if (r.pages.length <= 1 && !r.overflow.size) { best = r; lo = mid; } else hi = mid;
    }
    res = best || pack(sections, headerHtml, geo, 5);
    res.fontSize = Math.round(res.fontSize * 10) / 10;
  }
  return { ...res, key, geo, headerHtml, layout };
}

function pageShell(geo, inner, footL, footR, style = '') {
  return `<div class="page sheet" style="width:${geo.w}mm;height:${geo.h}mm;${style}">
    <div class="page-in" style="left:${geo.m.l}mm;right:${geo.m.r}mm;top:${geo.m.t}mm;bottom:${geo.m.b}mm">${inner}</div>
    <div class="page-ft" style="left:${geo.m.l}mm;right:${geo.m.r}mm;bottom:${geo.m.b / 2 - 2}mm"><span>${esc(footL)}</span><span>${esc(footR)}</span></div>
  </div>`;
}

/** Render a layoutSong result to page HTML. */
export function songPagesHtml(res, { footer = '', pageStart = 1, totalPages = null } = {}) {
  const { geo } = res;
  const n = res.pages.length;
  return res.pages.map((p, i) => {
    const cols = `<div class="cols" style="grid-template-columns:repeat(${geo.columns},minmax(0,1fr));column-gap:${geo.gap}mm">${p.cols.map((c) => `<div class="col">${c.join('')}</div>`).join('')}</div>`;
    const num = totalPages ? `${pageStart + i} / ${totalPages}` : n > 1 ? `${i + 1} / ${n}` : '';
    const left = i > 0 && !footer ? '' : footer;
    return pageShell(geo, (i === 0 ? res.headerHtml : '') + cols, left, num, `font-size:${res.fontSize}pt`);
  }).join('');
}

/** Set list page: one big, readable list, auto-sized to fill one page. */
export function setlistPageHtml(setlist, rows, settings, { showPages = true, totalPages = null } = {}) {
  const geo = geometry(settings.paper, 1);
  const plan = setlist.options?.planner;
  const reh = plan?.kind === 'rehearsal';
  const time = reh ? [plan.start, plan.end].filter(Boolean).join('–') : '';
  const meta = [setlist.date, time, setlist.venue].filter(Boolean).map(esc).join(' · ');
  // An outlined tag, so rehearsal sheets stand out from gig sheets in black and white too
  const tag = reh ? '<span class="cv-tag">Rehearsal</span>' : '';
  const head = `<div class="cv-h${reh ? ' reh' : ''}"><div class="cv-title">${esc(setlist.name || 'Set list')}</div>${meta || tag ? `<div class="cv-meta">${tag}${meta}</div>` : ''}</div>`;
  const list = rows.map((r) => r.kind === 'break'
    ? `<div class="cv-br">${esc(r.label || 'Break')}</div>`
    : `<div class="cv-row"><span class="cv-n">${r.n}</span><span class="cv-t">${esc(r.title)}</span><span class="cv-k">${esc(r.key || '')}</span>${showPages ? `<span class="cv-p">${r.page ?? ''}</span>` : ''}</div>`).join('');
  const body = `<div class="cv-list">${list}</div>`;

  const M = measurer();
  let fs = 30;
  for (; fs > 9; fs -= 1) {
    M.style.fontSize = `${fs}pt`;
    M.innerHTML = `<div style="width:${geo.contentWpx}px">${head}${body}</div>`;
    if (M.firstChild.getBoundingClientRect().height <= geo.contentHpx - 2) break;
  }
  return pageShell(geo, head + body, '', totalPages ? `1 / ${totalPages}` : '', `font-size:${fs}pt`);
}

export function parseDuration(s) {
  const m = String(s || '').trim().match(/^(?:(\d+):)?(\d+):(\d{1,2})$|^(\d+)$/);
  if (!m) return 0;
  if (m[4]) return Number(m[4]) * 60;
  return (Number(m[1] || 0) * 3600) + Number(m[2]) * 60 + Number(m[3]);
}
export function formatDuration(sec) {
  if (!sec) return '0:00';
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}
