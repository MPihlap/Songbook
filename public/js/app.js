import {
  isChordLine, classify, headerLabel, hasInlineChords, DIRECTIVE_RE, cleanSource, stripMarks, memberNote, MARK_OWNER_RE,
  targetKey, transposeSource, transposeChord, insertChordAt,
} from './chords.js';
import {
  layoutSong, songPagesHtml, setlistPageHtml, geometry, esc, parseDuration, formatDuration,
} from './sheet.js';
import { viewPlanner } from './planner-view.js';
import { GIG_STATUS, REHEARSAL_STATUS, listKind, listStatus } from './planner-model.js';

/** Gig or rehearsal, with its status and rehearsal time, for labelling setlists. */
function setlistKind(planner) {
  const l = { planner: planner || {} };
  const reh = listKind(l) === 'rehearsal', status = listStatus(l);
  return {
    reh, status,
    time: reh ? [l.planner.start, l.planner.end].filter(Boolean).join('–') : '',
    statusLabel: (reh ? REHEARSAL_STATUS : GIG_STATUS)[status],
  };
}
/** Today as YYYY-MM-DD in local time (toISOString would give UTC). */
function localDate() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const kindChip = (k) => `<span class="kind ${k.reh ? 'reh' : 'gig'}">${k.reh ? 'Rehearsal' : 'Gig'}</span>`;

// ---------------- api ----------------
async function req(method, url, body) {
  const r = await fetch(url, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (r.status === 401) { // signed out (hosted version): go to the sign-in page, then come back here
    location.href = `login?next=${encodeURIComponent(location.pathname + location.search)}`; // this band's sign-in page
    throw new Error('Not signed in');
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || r.statusText);
  return data;
}
const api = {
  songs: () => req('GET', 'api/songs'),
  song: (id) => req('GET', `api/songs/${id}`),
  createSong: (s) => req('POST', 'api/songs', s),
  saveSong: (id, s) => req('PUT', `api/songs/${id}`, s),
  deleteSong: (id) => req('DELETE', `api/songs/${id}`),
  setlists: () => req('GET', 'api/setlists'),
  setlist: (id) => req('GET', `api/setlists/${id}`),
  createSetlist: (s) => req('POST', 'api/setlists', s),
  saveSetlist: (id, s) => req('PUT', `api/setlists/${id}`, s),
  deleteSetlist: (id) => req('DELETE', `api/setlists/${id}`),
  backup: () => req('GET', 'api/backup'),
  restore: (d) => req('POST', 'api/restore', d),
  members: () => req('GET', 'api/members'),
  addMember: (name) => req('POST', 'api/members', { name }),
  renameMember: (id, name) => req('PUT', `api/members/${id}`, { name }),
  deleteMember: (id) => req('DELETE', `api/members/${id}`),
  saveMyNote: (id, body) => req('PUT', `api/songs/${id}/mynote`, { body }),
  band: () => req('GET', 'api/band'),
  copySong: (id, to) => req('POST', `api/songs/${id}/copy`, { to }),
};

// ---------------- band ----------------
// The app lives at /<band>/; each band has its own data, sign-in and member cookie.
const BAND_SLUG = location.pathname.split('/')[1] || '';
let band = { slug: BAND_SLUG, name: '', others: [] };
async function loadBand() {
  try { band = await api.band(); } catch { return; }
  const brand = $('.top .brand');
  if (brand) brand.textContent = `♪ ${band.name}`;
  document.title = `${band.name} · Songbook`;
}

// ---------------- settings ----------------
const DEFAULTS = { paper: 'A4', fontSize: 11, columns: 1, chordColor: '#b4432c', colorChords: true };
let settings = { ...DEFAULTS, ...JSON.parse(localStorage.getItem('songbook.settings') || '{}') };
function saveSettings(s) {
  settings = { ...settings, ...s };
  localStorage.setItem('songbook.settings', JSON.stringify(settings));
  applySettings();
}
function applySettings() {
  document.documentElement.style.setProperty('--chord', settings.colorChords ? settings.chordColor : '#000');
  const g = geometry(settings.paper, 1);
  document.getElementById('page-size').textContent = `@page { size: ${g.w}mm ${g.h}mm; margin: 0; }`;
}
applySettings();

// ---------------- helpers ----------------
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const view = $('#view');
// Touch devices: no autofocus (it pops up the on-screen keyboard), bigger targets via CSS.
const FINE_POINTER = matchMedia('(pointer: fine)').matches;
// Keep the app above the on-screen keyboard: size it to the visible viewport.
{
  const vv = window.visualViewport;
  const setH = () => document.documentElement.style.setProperty('--app-h', `${Math.round(vv ? vv.height : innerHeight)}px`);
  setH();
  vv?.addEventListener('resize', setH);
  addEventListener('resize', setH);
}
const debounce = (fn, ms) => { let t; const d = (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; d.flush = (...a) => { clearTimeout(t); return fn(...a); }; d.cancel = () => clearTimeout(t); return d; };

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove('show'), 1800);
}

function modal(html, { onClose } = {}) {
  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  bg.innerHTML = `<div class="modal">${html}</div>`;
  document.body.appendChild(bg);
  const close = () => { bg.remove(); document.removeEventListener('keydown', key); onClose?.(); };
  const key = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', key);
  bg.addEventListener('mousedown', (e) => { if (e.target === bg) close(); });
  $$('[data-close]', bg).forEach((b) => b.addEventListener('click', close));
  return { el: bg.firstChild, close };
}

function promptModal(title, value = '', { placeholder = '', ok = 'OK' } = {}) {
  return new Promise((resolve) => {
    let result = null;
    const m = modal(`<h2>${esc(title)}</h2><input style="width:100%" value="${esc(value)}" placeholder="${esc(placeholder)}">
      <div class="foot"><button data-close>Cancel</button><button class="primary" data-ok>${esc(ok)}</button></div>`,
    { onClose: () => resolve(result) });
    const input = $('input', m.el);
    const done = () => { result = input.value.trim(); m.close(); };
    $('[data-ok]', m.el).onclick = done;
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') done(); });
    setTimeout(() => { input.focus(); input.select(); });
  });
}

function confirmModal(title, text, ok = 'Delete') {
  return new Promise((resolve) => {
    let result = false;
    const m = modal(`<h2>${esc(title)}</h2><p>${esc(text)}</p>
      <div class="foot"><button data-close>Cancel</button><button class="primary" data-ok>${esc(ok)}</button></div>`,
    { onClose: () => resolve(result) });
    $('[data-ok]', m.el).onclick = () => { result = true; m.close(); };
  });
}

function printHtml(html, title) {
  const root = $('#print-root');
  root.innerHTML = html;
  const old = document.title;
  document.title = title; // becomes the suggested PDF file name
  window.addEventListener('afterprint', () => { root.innerHTML = ''; document.title = old; }, { once: true });
  setTimeout(() => window.print(), 50);
}

/** Scale page previews to fit the pane width (or a fixed zoom). */
function fitPreview(previewEl, zoomMode) {
  const pages = $('.pages', previewEl);
  const page = $('.page', pages);
  if (!page || !previewEl.clientWidth) return; // hidden (tab layout): fit again when shown
  const z = zoomMode === 'fit' ? Math.min(1.6, (previewEl.clientWidth - 40) / page.offsetWidth) : Number(zoomMode);
  pages.style.zoom = z;
}

function zoomSelect(id, val) {
  return `<select id="${id}" title="Zoom">${[['fit', 'Fit width'], ['0.5', '50%'], ['0.75', '75%'], ['1', '100%'], ['1.25', '125%']]
    .map(([v, l]) => `<option value="${v}" ${v === val ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
}

let leaveGuard = null; // async fn run before navigating away (flushes saves)
window.addEventListener('beforeunload', (e) => { if (leaveGuard?.dirty?.()) { e.preventDefault(); e.returnValue = ''; } });

// ---------------- band members (who is using this device) ----------------
let members = [];
let me = null;
const NOTES_VIEW_KEY = 'songbook.notesView';
const notesView = () => localStorage.getItem(NOTES_VIEW_KEY) || 'mine';
const notesOpt = () => ({ mode: notesView(), me: me?.name || null });

function setMeCookie(id) {
  document.cookie = id
    ? `sb_m_${BAND_SLUG}=${id}; Path=/; Max-Age=${400 * 86400}; SameSite=Lax${location.protocol === 'https:' ? '; Secure' : ''}`
    : `sb_m_${BAND_SLUG}=; Path=/; Max-Age=0`;
}
async function loadMembers() {
  const r = await api.members();
  members = r.members;
  me = r.me;
  renderWho();
}
function renderWho() {
  const b = $('#btn-who');
  if (b) b.textContent = me ? `👤 ${me.name}` : '👤 Who are you?';
}
function notesSelect(id) {
  const v = notesView();
  return `<label class="inline" title="Personal notes: {Name: …} lines in the sheet and your private notes">Notes
    <select id="${id}">${[['mine', 'Mine'], ['all', 'Everyone’s'], ['none', 'None']]
    .map(([k, l]) => `<option value="${k}" ${k === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>`;
}
function pickMember() {
  const m = modal(`<h2>Who’s using Songbook here?</h2>
    <p class="muted">Your private song notes and your <code>{Name: …}</code> cues are shown for you. Remembered on this device.</p>
    <div class="picker-list">${members.map((x) => `<button data-pick="${x.id}" class="${me?.id === x.id ? 'me' : ''}">${esc(x.name)}</button>`).join('')
      || '<span class="muted">No band members yet. Add yourself below.</span>'}</div>
    <div class="row"><input id="pk-new" placeholder="Not listed? Your name" style="flex:1"><button id="pk-add">Add me</button></div>
    <div class="foot"><button data-close>Close</button></div>`);
  const choose = (member) => { setMeCookie(member.id); me = member; renderWho(); m.close(); route(); };
  m.el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-pick]');
    if (b) choose(members.find((x) => x.id === Number(b.dataset.pick)));
  });
  const add = async () => {
    const name = $('#pk-new', m.el).value.trim();
    if (!name) return;
    const created = await api.addMember(name);
    await loadMembers();
    choose(created);
  };
  $('#pk-add', m.el).onclick = add;
  $('#pk-new', m.el).addEventListener('keydown', (e) => { if (e.key === 'Enter') add(); });
}
$('#btn-who').onclick = pickMember;

// ---------------- router ----------------
const routes = [
  [/^#\/songs\/?$/, viewSongs],
  // ?sl=ID: the song was opened from that setlist (Back and Play stay within it)
  [/^#\/song\/(\d+)(?:\?sl=(\d+))?$/, (m) => viewEditor(Number(m[1]), m[2] ? Number(m[2]) : null)],
  [/^#\/setlists\/?$/, viewSetlists],
  [/^#\/planner\/?$/, () => viewPlanner(view, { req, members, me, modal, toast })],
  [/^#\/setlist\/(\d+)$/, (m) => viewSetlist(Number(m[1]))],
  // rehearsal mode: #/play/setlist/6/0 (slide index), #/play/setlist/6/s7 (start at song 7), #/play/song/7
  [/^#\/play\/(setlist|song)\/(\d+)(?:\/(s?\d+))?$/, (m) => viewPlay(m[1], Number(m[2]), m[3] || '0')],
];
let cleanup = null;
async function route() {
  if (leaveGuard) { await leaveGuard(); leaveGuard = null; }
  cleanup?.(); cleanup = null;
  const hash = location.hash || '#/songs';
  $$('.top nav a').forEach((a) => a.classList.toggle('active', hash.startsWith(`#/${a.dataset.nav.replace(/s$/, '')}`)));
  for (const [re, fn] of routes) {
    const m = hash.match(re);
    if (m) {
      try { await fn(m); } catch (e) { view.innerHTML = `<div class="pad"><p class="warn">${esc(e.message)}</p></div>`; }
      return;
    }
  }
  location.hash = '#/songs';
}
window.addEventListener('hashchange', route);

// ---------------- songs list ----------------
async function viewSongs() {
  view.innerHTML = `<div class="pad">
    <div class="bar"><h1>Songs</h1>
      <input type="search" id="q" placeholder="Search title, artist, key, tag…">
      <div class="spacer"></div>
      <button id="import">Paste a sheet…</button>
      <button class="primary" id="new">New song</button>
    </div>
    <div id="list"></div></div>`;
  const songs = await api.songs();
  let sort = JSON.parse(localStorage.getItem('songbook.sort') || '["title",1]');
  const q = $('#q');
  if (FINE_POINTER) q.focus();
  q.value = sessionStorage.getItem('songbook.q') || '';

  const render = () => {
    const terms = q.value.toLowerCase().split(/\s+/).filter(Boolean);
    sessionStorage.setItem('songbook.q', q.value);
    const rows = songs.filter((s) => {
      const hay = `${s.title} ${s.artist} ${s.key} ${s.tags}`.toLowerCase();
      return terms.every((t) => hay.includes(t));
    }).sort((a, b) => String(a[sort[0]] ?? '').localeCompare(String(b[sort[0]] ?? ''), undefined, { numeric: true, sensitivity: 'base' }) * sort[1]);
    const th = (f, l) => `<th data-sort="${f}">${l}${sort[0] === f ? (sort[1] > 0 ? ' ▲' : ' ▼') : ''}</th>`;
    $('#list').innerHTML = !songs.length ? '<div class="empty">No songs yet. Click <b>New song</b> to add one.</div>'
      : `<table class="list"><thead><tr>${th('title', 'Title')}${th('artist', 'Artist')}${th('key', 'Key')}${th('duration', 'Length')}${th('tags', 'Tags')}${th('updated_at', 'Edited')}<th></th></tr></thead><tbody>
      ${rows.map((s) => `<tr data-id="${s.id}">
        <td class="title">${esc(s.title || 'Untitled')}</td><td>${esc(s.artist)}</td><td>${esc(s.key)}</td><td>${esc(s.duration)}</td>
        <td>${String(s.tags || '').split(',').map((t) => t.trim()).filter(Boolean).map((t) => `<span class="tag">${esc(t)}</span>`).join('')}</td>
        <td class="muted">${esc((s.updated_at || '').slice(0, 10))}</td>
        <td class="actions"><button class="icon danger" data-del="${s.id}" title="Delete">✕</button></td></tr>`).join('')}
      </tbody></table>${rows.length ? '' : '<div class="empty">No matches.</div>'}`;
  };
  render();
  q.addEventListener('input', render);
  $('#list').addEventListener('click', async (e) => {
    const th = e.target.closest('th[data-sort]');
    if (th) {
      sort = [th.dataset.sort, sort[0] === th.dataset.sort ? -sort[1] : 1];
      localStorage.setItem('songbook.sort', JSON.stringify(sort));
      return render();
    }
    const del = e.target.closest('[data-del]');
    if (del) {
      e.stopPropagation();
      const s = songs.find((x) => x.id === Number(del.dataset.del));
      const extra = s.setlist_count ? ` It is used ${s.setlist_count} time(s) in setlists and will be removed from them.` : '';
      if (!(await confirmModal('Delete song?', `"${s.title}" will be permanently deleted.${extra}`))) return;
      await api.deleteSong(s.id);
      songs.splice(songs.indexOf(s), 1);
      return render();
    }
    const tr = e.target.closest('tr[data-id]');
    if (tr) location.hash = `#/song/${tr.dataset.id}`;
  });
  $('#new').onclick = async () => {
    const title = await promptModal('New song', '', { placeholder: 'Song title', ok: 'Create' });
    if (title == null) return;
    const s = await api.createSong({ title: title || 'Untitled', body: '[Verse 1]\nG               C\nType your lyrics here\n' });
    location.hash = `#/song/${s.id}`;
  };
  $('#import').onclick = () => importModal();
}

function importModal() {
  const m = modal(`<h2>Paste a chord sheet</h2>
    <p class="muted">Paste chords-over-lyrics text (e.g. from Ultimate Guitar) or ChordPro. The first lines can be used for the title and artist.</p>
    <div class="row"><label>Title</label><input id="im-title" style="flex:1"></div>
    <div class="row"><label>Artist</label><input id="im-artist" style="flex:1"></div>
    <textarea id="im-body" rows="16" placeholder="[Verse 1]&#10;G        C&#10;Lyrics…"></textarea>
    <div class="foot"><button data-close>Cancel</button><button class="primary" id="im-ok">Create song</button></div>`);
  const body = $('#im-body', m.el);
  body.focus();
  body.addEventListener('input', () => {
    // ChordPro {title:}/{artist:} directives fill the fields automatically
    const t = body.value.match(/\{(?:title|t):\s*(.*?)\}/i);
    const a = body.value.match(/\{(?:artist|subtitle|st):\s*(.*?)\}/i);
    if (t && !$('#im-title', m.el).value) $('#im-title', m.el).value = t[1];
    if (a && !$('#im-artist', m.el).value) $('#im-artist', m.el).value = a[1];
  });
  $('#im-ok', m.el).onclick = async () => {
    let text = cleanSource(body.value).replace(/^\s*\{(?:title|t|artist|subtitle|st|key|capo|tempo):.*\}\s*$/gim, '').replace(/^\n+/, '');
    const keyM = body.value.match(/\{key:\s*(.*?)\}/i);
    const capoM = body.value.match(/\{capo:\s*(\d+)\}/i);
    const s = await api.createSong({
      title: $('#im-title', m.el).value || 'Untitled', artist: $('#im-artist', m.el).value,
      key: keyM?.[1] || '', capo: capoM?.[1] || 0, body: text,
    });
    m.close();
    location.hash = `#/song/${s.id}`;
  };
}

// ---------------- song editor ----------------
/** Editor overlay: classify on the mark-free text, then paint the raw line (marks shown dimmed). */
function highlightSource(text, overflow, wrapped) {
  return text.split('\n').map((line, i) => {
    const { text: plain, marks, map } = stripMarks(line);
    const cls = new Array(plain.length).fill('');
    const fill = (a, b, c) => { for (let k = a; k < b; k++) cls[k] += ` ${c}`; };
    if (memberNote(plain)) fill(0, plain.length, 'hl-n');
    else if (DIRECTIVE_RE.test(plain)) fill(0, plain.length, 'hl-d');
    else if (headerLabel(plain)) fill(0, plain.length, 'hl-h');
    else if (hasInlineChords(plain)) for (const m of plain.matchAll(/\[[^[\]\s]+\]/g)) fill(m.index, m.index + m[0].length, 'hl-c');
    else if (isChordLine(plain)) {
      for (const m of plain.matchAll(/\S+/g)) fill(m.index, m.index + m[0].length, classify(m[0]) === 'chord' ? 'hl-c' : 'hl-s');
    }
    for (const mk of marks) fill(mk.s, mk.e, `m-${mk.type}`);
    // raw index -> class
    const rawCls = new Array(line.length).fill('hl-mk');
    map.forEach((rawIdx, p) => { rawCls[rawIdx] = cls[p].trim(); });
    let html = '', k = 0;
    while (k < line.length) {
      let j = k + 1;
      while (j < line.length && rawCls[j] === rawCls[k]) j++;
      const chunk = esc(line.slice(k, j));
      html += rawCls[k] ? `<span class="${rawCls[k]}">${chunk}</span>` : chunk;
      k = j;
    }
    if (overflow.has(i)) return `<span class="hl-ov">${html || ' '}</span>`;
    if (wrapped.has(i)) return `<span class="hl-wr">${html || ' '}</span>`;
    return html;
  }).join('\n') + '\n ';
}

async function viewEditor(id, fromSetlist = null) {
  const song = await api.song(id);
  if (!song) throw new Error('Song not found');
  song.layout = { fontSize: settings.fontSize, columns: settings.columns, fit: false, ...song.layout };
  const zoom = localStorage.getItem('songbook.zoom') || 'fit';
  const backHref = fromSetlist ? `#/setlist/${fromSetlist}` : '#/songs';

  view.innerHTML = `<div class="ed song-ed tab-edit">
    <div class="meta">
      <a class="back" href="${backHref}" title="${fromSetlist ? 'Back to the setlist' : 'Back to songs'}">←</a>
      <input class="title-in" data-f="title" placeholder="Title">
      <input data-f="artist" placeholder="Artist" style="width:180px">
      <label class="inline">Key <input class="xs" data-f="key" placeholder="key"></label>
      <button class="ghost more-btn" id="more" title="Capo, tempo, length, tags">Details ▾</button>
      <span class="meta-more">
        <label class="inline">Capo <input class="xs" data-f="capo" type="number" min="0" max="12"></label>
        <label class="inline">BPM <input class="xs" data-f="tempo"></label>
        <label class="inline">Length <input class="xs" data-f="duration" placeholder="m:ss"></label>
        <input data-f="tags" placeholder="tags, comma separated" style="width:170px">
      </span>
      <div class="spacer"></div>
      <span class="save-state" id="state">Saved</span>
      ${band.others.length ? '<button class="ghost" id="copy-band" title="Put a copy of this song in another band you’re signed into">Copy to…</button>' : ''}
      <button class="play-btn" id="play" title="Fullscreen, swipe between ${fromSetlist ? 'the setlist’s songs' : 'songs'}">▶ Play</button>
    </div>
    <div class="tabbar" id="tabs"><button data-tab="edit" class="on">Edit</button><button data-tab="preview">Preview</button></div>
    <div class="split" id="split">
      <section class="pane pane-edit">
        <div class="tools">
          <span class="grp">Transpose <button class="icon" data-tr="-1" title="Down a semitone">−</button><button class="icon" data-tr="1" title="Up a semitone">+</button></span>
          <span class="grp"><button id="ins" title="Put a chord above the cursor (Ctrl+K)">Insert chord</button></span>
          <span class="grp" title="Wrap the selected text in a highlight">
            <button class="icon mk-hl" data-mark="==" title="Harmony / backing vocal (==text==)">Harmony</button>
            <button class="icon mk-cue" data-mark="++" title="Cue for the band (++text++)">Cue</button>
            <button class="icon mk-del" data-mark="~~" title="Not sung / skip (~~text~~)">Strike</button></span>
          <span class="grp"><button id="cue" title="Add a cue line only you see: {Name: …}">+ My cue</button></span>
          <span class="grp"><button id="help">Format help</button></span>
          <span class="warn" id="warn"></span>
        </div>
        <div class="code"><pre id="hl"></pre><textarea id="ta" spellcheck="false" autocomplete="off" wrap="off"></textarea></div>
        <div class="my-note"><label>My notes on this song <span id="mn-state">only you see these</span></label>
          <textarea id="mynote" placeholder="e.g. capo 2 · octave up in the bridge · watch for the ending cue"></textarea></div>
      </section>
      <div class="splitter" id="splitter"></div>
      <section class="pane pane-prev">
        <div class="tools">
          <span class="grp">Size <button class="icon" data-fs="-0.5">A−</button><span class="val" id="fs"></span><button class="icon" data-fs="0.5">A+</button></span>
          <span class="grp">Columns <select id="cols"><option>1</option><option>2</option><option>3</option></select></span>
          <span class="grp"><label class="inline" title="Shrink the text until the song fits on one page"><input type="checkbox" id="fit"> Fit to 1 page</label></span>
          <span class="grp">${zoomSelect('zoom', zoom)}</span>
          <span class="grp">${notesSelect('notes-view')}</span>
          <span class="muted" id="pinfo"></span>
          <div class="spacer"></div>
          <button class="primary" id="print" title="Ctrl+P">Print / PDF</button>
        </div>
        <div class="preview" id="preview"><div class="pages" id="pages"></div></div>
      </section>
    </div></div>`;

  const ta = $('#ta'), hl = $('#hl'), preview = $('#preview'), state = $('#state');
  $$('[data-f]').forEach((el) => { el.value = song[el.dataset.f] ?? ''; });
  ta.value = song.body;
  $('#cols').value = String(song.layout.columns);
  $('#fit').checked = !!song.layout.fit;
  const split = localStorage.getItem('songbook.split');
  if (split) $('#split').style.setProperty('--split', split);

  let dirty = false;
  let lastOverflow = new Set();
  let lastWrapped = new Set();
  const setDirty = (d) => { dirty = d; state.textContent = d ? 'Unsaved…' : 'Saved'; state.classList.toggle('dirty', d); };

  const save = debounce(async () => {
    if (!dirty) return;
    $$('[data-f]').forEach((el) => { song[el.dataset.f] = el.value; });
    song.body = ta.value;
    state.textContent = 'Saving…';
    try {
      await api.saveSong(id, { ...Object.fromEntries(['title', 'artist', 'key', 'capo', 'tempo', 'duration', 'tags', 'body'].map((f) => [f, song[f]])), layout: song.layout });
      setDirty(false);
    } catch (e) { state.textContent = `Save failed: ${e.message}`; }
  }, 700);

  const paintHighlight = () => {
    hl.innerHTML = highlightSource(ta.value, lastOverflow, lastWrapped);
    hl.scrollTop = ta.scrollTop; hl.scrollLeft = ta.scrollLeft;
  };

  const renderPreview = () => {
    $$('[data-f]').forEach((el) => { song[el.dataset.f] = el.value; });
    song.body = ta.value;
    const res = layoutSong(song, { settings, notes: notesOpt() });
    $('#pages').innerHTML = songPagesHtml(res);
    fitPreview(preview, $('#zoom').value);
    $('#fs').textContent = `${res.fontSize}pt`;
    $('#pinfo').textContent = `${res.pages.length} page${res.pages.length > 1 ? 's' : ''}`;
    lastOverflow = res.overflow;
    lastWrapped = res.wrapped;
    $('#warn').innerHTML = res.overflow.size
      ? `${res.overflow.size} line(s) too wide for the column (marked red). Shorten them or reduce size/columns.`
      : res.wrapped.size ? `<span class="muted">${res.wrapped.size} line(s) wrap at this size (underlined).</span>` : '';
    paintHighlight();
    return res;
  };
  const renderSoon = debounce(renderPreview, 120);

  const changed = () => { setDirty(true); save(); renderSoon(); };
  ta.addEventListener('input', () => { paintHighlight(); changed(); });
  ta.addEventListener('scroll', () => { hl.scrollTop = ta.scrollTop; hl.scrollLeft = ta.scrollLeft; });
  $$('[data-f]').forEach((el) => el.addEventListener('input', changed));

  // Replace the textarea content but keep undo history (execCommand keeps Ctrl+Z working).
  const replaceText = (text, selStart = ta.selectionStart, selEnd = selStart) => {
    ta.focus();
    ta.select();
    if (!document.execCommand('insertText', false, text)) ta.value = text;
    ta.setSelectionRange(selStart, selEnd);
    paintHighlight(); changed();
  };

  ta.addEventListener('paste', (e) => {
    const t = e.clipboardData.getData('text/plain');
    const clean = cleanSource(t);
    if (clean !== t) { e.preventDefault(); document.execCommand('insertText', false, clean); }
  });

  const insertChord = async () => {
    const pos = ta.selectionStart;
    const before = ta.value.slice(0, pos);
    const lineIdx = before.split('\n').length - 1;
    const col = pos - (before.lastIndexOf('\n') + 1);
    const chord = await promptModal('Insert chord above cursor', '', { placeholder: 'e.g. Am7' });
    if (!chord) { ta.focus(); return; }
    const { text, lineShift } = insertChordAt(ta.value, lineIdx, col, chord);
    // shift caret by the length of any newly inserted line
    const newPos = lineShift ? pos + text.split('\n')[lineIdx].length + 1 : pos;
    replaceText(text, newPos);
  };

  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Tab' && !e.ctrlKey) {
      e.preventDefault();
      document.execCommand('insertText', false, '  ');
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      insertChord();
    }
  });

  $$('[data-tr]').forEach((b) => b.addEventListener('click', () => {
    const n = Number(b.dataset.tr);
    const keyEl = $('[data-f="key"]');
    const { flats } = targetKey(keyEl.value, ta.value, n);
    if (keyEl.value.trim()) keyEl.value = transposeChord(keyEl.value.trim(), n, flats);
    replaceText(transposeSource(ta.value, n, flats));
  }));
  $('#ins').onclick = insertChord;
  $$('[data-mark]').forEach((b) => b.addEventListener('click', () => {
    const tok = b.dataset.mark;
    let { selectionStart: a, selectionEnd: z } = ta;
    if (a === z) { // no selection: mark the current line's text
      a = ta.value.lastIndexOf('\n', a - 1) + 1;
      z = ta.value.indexOf('\n', z); if (z < 0) z = ta.value.length;
      while (a < z && ta.value[a] === ' ') a++;
    }
    const sel = ta.value.slice(a, z);
    ta.focus();
    ta.setSelectionRange(a, z);
    const already = sel.startsWith(tok) && sel.endsWith(tok) && sel.length >= 4;
    // new highlights belong to whoever is picked on this device (==@Meelis …==); toggling off removes the tag too
    const owner = me ? `@${me.name.split(/\s+/)[0]} ` : '';
    document.execCommand('insertText', false, already ? sel.slice(2, -2).replace(MARK_OWNER_RE, '') : tok + owner + sel + tok);
  }));
  $('#help').onclick = helpModal;

  // private per-member notes (stored separately from the sheet)
  const myNote = $('#mynote');
  myNote.value = song.my_note || '';
  if (!me) { myNote.disabled = true; myNote.placeholder = 'Pick your name (top right) to keep private notes'; }
  let noteDirty = false;
  const saveNote = debounce(async () => {
    if (!noteDirty) return;
    noteDirty = false;
    $('#mn-state').textContent = 'saving…';
    try { await api.saveMyNote(id, myNote.value); $('#mn-state').textContent = 'saved · only you see these'; }
    catch (e) { noteDirty = true; $('#mn-state').textContent = `not saved: ${e.message}`; }
  }, 600);
  myNote.addEventListener('input', () => { song.my_note = myNote.value; noteDirty = true; $('#mn-state').textContent = 'unsaved…'; saveNote(); renderSoon(); });
  $('#notes-view').onchange = (e) => { localStorage.setItem(NOTES_VIEW_KEY, e.target.value); renderPreview(); };
  $('#cue').onclick = () => {
    if (!me) { pickMember(); return; }
    const tag = me.name.split(/\s+/)[0];
    const lineStart = ta.value.lastIndexOf('\n', ta.selectionStart - 1) + 1;
    ta.focus();
    ta.setSelectionRange(lineStart, lineStart);
    document.execCommand('insertText', false, `{${tag}: }\n`);
    const caret = lineStart + tag.length + 3;
    ta.setSelectionRange(caret, caret);
  };

  $$('[data-fs]').forEach((b) => b.addEventListener('click', () => {
    song.layout.fontSize = Math.max(6, Math.min(24, (Number(song.layout.fontSize) || 11) + Number(b.dataset.fs)));
    changed(); renderPreview();
  }));
  $('#cols').onchange = (e) => { song.layout.columns = Number(e.target.value); changed(); renderPreview(); };
  $('#fit').onchange = (e) => { song.layout.fit = e.target.checked; changed(); renderPreview(); };
  $('#zoom').onchange = (e) => { localStorage.setItem('songbook.zoom', e.target.value); fitPreview(preview, e.target.value); };

  // tablet layout: Edit / Preview tabs (CSS shows them below 1100px wide)
  const edRoot = $('.song-ed');
  const tabsShown = () => getComputedStyle($('#tabs')).display !== 'none';
  const setTab = (t) => {
    edRoot.classList.toggle('tab-edit', t === 'edit');
    edRoot.classList.toggle('tab-preview', t === 'preview');
    $$('#tabs [data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
    if (t === 'preview') renderPreview();
    else { paintHighlight(); }
  };
  $('#tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) setTab(b.dataset.tab); });
  $('#more').onclick = () => edRoot.classList.toggle('show-more');

  // click in preview -> jump to the source line
  $('#pages').addEventListener('click', (e) => {
    const u = e.target.closest('[data-line]');
    if (!u) return;
    if (tabsShown()) setTab('edit');
    const line = Number(u.dataset.line);
    const lines = ta.value.split('\n');
    const start = lines.slice(0, line).reduce((a, l) => a + l.length + 1, 0);
    ta.focus();
    ta.setSelectionRange(start, start + lines[line].length);
    const lh = parseFloat(getComputedStyle(ta).lineHeight);
    ta.scrollTop = Math.max(0, line * lh - ta.clientHeight / 3);
  });

  const doPrint = () => {
    const res = renderPreview();
    printHtml(songPagesHtml(res), [song.title, song.artist].filter(Boolean).join(' - ') || 'Song');
  };
  $('#print').onclick = doPrint;
  const copyBtn = $('#copy-band');
  if (copyBtn) copyBtn.onclick = () => {
    const m = modal(`<h2>Copy “${esc(song.title || 'Untitled')}” to another band</h2>
      <p class="muted">The other band gets its own copy of the sheet: later changes in one band don't affect the other.
        Private notes and Planner readiness stay here.</p>
      <div class="picker-list">${band.others.map((b) => `<button data-to="${esc(b.slug)}">${esc(b.name)}</button>`).join('')}</div>
      <div class="foot"><button data-close>Cancel</button></div>`);
    m.el.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-to]');
      if (!b) return;
      b.disabled = true;
      try {
        if (dirty) await save.flush(); // copy what's on screen, not an older saved version
        const r = await api.copySong(id, b.dataset.to);
        m.close();
        toast(`Copied to ${r.name}`);
      } catch (err) { b.disabled = false; toast(`Copy failed: ${err.message}`); }
    });
  };
  $('#play').onclick = () => startPlay(fromSetlist ? `#/play/setlist/${fromSetlist}/s${id}` : `#/play/song/${id}`);

  // splitter drag
  const splitter = $('#splitter');
  splitter.addEventListener('pointerdown', (e) => {
    splitter.setPointerCapture(e.pointerId);
    splitter.classList.add('drag');
    const rect = $('#split').getBoundingClientRect();
    const move = (ev) => {
      const pct = Math.min(80, Math.max(20, ((ev.clientX - rect.left) / rect.width) * 100));
      $('#split').style.setProperty('--split', `${pct}%`);
      fitPreview(preview, $('#zoom').value);
    };
    const up = () => {
      splitter.classList.remove('drag');
      splitter.removeEventListener('pointermove', move);
      localStorage.setItem('songbook.split', $('#split').style.getPropertyValue('--split'));
    };
    splitter.addEventListener('pointermove', move);
    splitter.addEventListener('pointerup', up, { once: true });
  });

  const onKey = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); save.flush(); }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'p') { e.preventDefault(); doPrint(); }
  };
  const onResize = () => fitPreview(preview, $('#zoom').value);
  document.addEventListener('keydown', onKey);
  window.addEventListener('resize', onResize);
  cleanup = () => { document.removeEventListener('keydown', onKey); window.removeEventListener('resize', onResize); renderSoon.cancel(); };
  leaveGuard = async () => { if (dirty) await save.flush(); };
  leaveGuard.dirty = () => dirty || noteDirty;
  const songGuard = leaveGuard;
  leaveGuard = async () => { await songGuard(); if (noteDirty) saveNote.flush(); };
  leaveGuard.dirty = () => dirty || noteDirty;

  await document.fonts.ready;
  renderPreview();
  if (FINE_POINTER) ta.focus();
  ta.setSelectionRange(0, 0);
  ta.scrollTop = 0; hl.scrollTop = 0;
}

function helpModal() {
  modal(`<h2>Sheet format</h2>
    <p>Write it the way chord sites show it: a line of chords sits above the lyric line it belongs to. Spacing is kept exactly (monospace).</p>
<pre>[Verse 1]
G              C          G
Amazing grace, how sweet the sound</pre>
    <h3>Section labels</h3>
    <p><code>[Verse 1]</code>, <code>[Chorus]</code>, <code>[Bridge]</code>… on their own line, or <code>Chorus:</code>. A blank line also starts a new block. Blocks are kept together across columns/pages when possible.</p>
    <h3>Inline chords (ChordPro)</h3>
<pre>Amazing [G]grace, how [C]sweet the [G]sound</pre>
    <h3>Chord-only lines</h3>
<pre>Intro: | G  D/F# | Em  C | x2</pre>
    <h3>Comments / cues</h3>
<pre>{c: Slow down, band drops out}
[Intro] BASS LINE INTRO!     (label + note)</pre>
    <h3>Highlights</h3>
<pre>==Sha la la la==         harmony / backing vocal (green)
++CHANGE ON THE HIT++    cue for the band (yellow)
~~skip this line~~       not sung (struck through)</pre>
    <p class="muted">Markers take no space when printed, so chords stay aligned (in the editor they push the text a few characters right). Select text and use the Harmony / Cue / Strike buttons.</p>
<pre>==@Meelis Sha la la==    Meelis’s own highlight</pre>
    <p class="muted">A name after the opening marker makes the highlight personal: it follows the <b>Notes</b> switch like personal cues. The buttons add your name automatically when you’ve picked who you are.</p>
    <h3>Long lines</h3>
    <p>Lines wider than the column wrap automatically, together with their chords. Wrapped lines are underlined in the editor.</p>
    <h3>Personal notes</h3>
<pre>{Meelis: bass enters with the riff}</pre>
    <p>A line tagged with a band member’s name is shown only to them (switch <b>Notes</b> to “Everyone’s” to see all). Use <b>+ My cue</b> to add one. Private notes about the whole song go in the <b>My notes</b> box below the editor.</p>
    <h3>Shortcuts</h3>
    <p><kbd>Ctrl</kbd>+<kbd>K</kbd> insert a chord above the cursor · <kbd>Ctrl</kbd>+<kbd>S</kbd> save now · <kbd>Ctrl</kbd>+<kbd>P</kbd> print / PDF · click a line in the preview to jump to it.</p>
    <p class="muted">Pasting from Ultimate Guitar strips its <code>[ch]</code>/<code>[tab]</code> markup automatically. For PDF, choose "Save as PDF" in the print dialog.</p>
    <div class="foot"><button class="primary" data-close>Got it</button></div>`);
}

// ---------------- setlists list ----------------
async function viewSetlists() {
  view.innerHTML = `<div class="pad">
    <div class="bar"><h1>Setlists</h1><div class="spacer"></div><button class="primary" id="new">New setlist</button></div>
    <div id="list"></div></div>`;
  const lists = await api.setlists();
  const row = (l, past) => {
    const k = setlistKind(l.planner);
    // "Planned" is the normal state of a gig, so it's only spelled out once the date has passed
    // (a reminder to mark it Performed, which adds its songs to the Planner's history)
    const stale = past && ['planned', 'proposed', 'confirmed'].includes(k.status);
    const status = stale ? `<span class="kind-st stale">${k.reh ? 'not marked completed' : 'not marked performed'}</span>`
      : k.reh || k.status !== 'planned' ? `<span class="kind-st">${esc(k.statusLabel)}</span>` : '';
    return `<tr data-id="${l.id}" class="${k.reh ? 'reh' : 'gig'} st-${k.status}${past ? ' past' : ''}">
      <td class="title">${kindChip(k)} ${esc(l.name || 'Untitled')} ${status}</td>
      <td>${esc(l.date)}${k.time ? ` <span class="muted">${esc(k.time)}</span>` : ''}</td><td>${esc(l.venue)}</td><td>${l.song_count}</td>
      <td class="actions"><button class="icon" data-dup="${l.id}" title="Duplicate">⧉</button> <button class="icon danger" data-del="${l.id}" title="Delete">✕</button></td></tr>`;
  };
  const group = (label, items, past) => !items.length ? ''
    : `<tr class="group"><td colspan="5">${label} <span>${items.length}</span></td></tr>${items.map((l) => row(l, past)).join('')}`;
  const render = () => {
    const today = localDate();
    // upcoming: soonest first; past: most recent first; today still counts as upcoming
    const upcoming = lists.filter((l) => l.date && l.date >= today).sort((a, b) => a.date.localeCompare(b.date));
    const past = lists.filter((l) => l.date && l.date < today).sort((a, b) => b.date.localeCompare(a.date));
    const undated = lists.filter((l) => !l.date);
    $('#list').innerHTML = !lists.length ? '<div class="empty">No setlists yet.</div>'
      : `<table class="list"><thead><tr><th>Name</th><th>Date</th><th>Venue</th><th>Songs</th><th></th></tr></thead><tbody>
      ${group('Upcoming', upcoming, false)}${group('Past', past, true)}${group('Undated', undated, false)}
      </tbody></table>`;
  };
  render();
  $('#list').addEventListener('click', async (e) => {
    const del = e.target.closest('[data-del]');
    const dup = e.target.closest('[data-dup]');
    if (del) {
      e.stopPropagation();
      const l = lists.find((x) => x.id === Number(del.dataset.del));
      if (!(await confirmModal('Delete setlist?', `"${l.name}" will be deleted. The songs stay in the library.`))) return;
      await api.deleteSetlist(l.id);
      lists.splice(lists.indexOf(l), 1);
      return render();
    }
    if (dup) {
      e.stopPropagation();
      const src = await api.setlist(Number(dup.dataset.dup));
      if (src.options?.planner) {
        const { kind, start, end } = src.options.planner;
        if (kind === 'rehearsal') src.options.planner = { kind, start, end, status: 'proposed' };
        else delete src.options.planner;
      }
      const copy = await api.createSetlist({ ...src, name: `${src.name} (copy)`, items: src.items });
      location.hash = `#/setlist/${copy.id}`;
      return;
    }
    const tr = e.target.closest('tr[data-id]');
    if (tr) location.hash = `#/setlist/${tr.dataset.id}`;
  });
  $('#new').onclick = async () => {
    const name = await promptModal('New setlist', '', { placeholder: 'e.g. Club gig, Friday', ok: 'Create' });
    if (name == null) return;
    const l = await api.createSetlist({ name: name || 'Untitled setlist', date: new Date().toISOString().slice(0, 10) });
    location.hash = `#/setlist/${l.id}`;
  };
}

// ---------------- setlist editor ----------------
const songCache = new Map();
async function getSong(id) {
  if (!songCache.has(id)) songCache.set(id, api.song(id));
  return songCache.get(id);
}

async function buildSetlistDoc(sl, opts) {
  const songs = await Promise.all(sl.items.filter((i) => i.kind === 'song').map((i) => getSong(i.song_id)));
  const byId = new Map(songs.map((s) => [s.id, s]));
  let n = 0;
  const parts = [];
  for (const it of sl.items) {
    if (it.kind !== 'song') { parts.push({ kind: 'break', label: it.label }); continue; }
    const song = byId.get(it.song_id);
    n++;
    const res = opts.songs ? layoutSong(song, { settings, transpose: it.transpose, badge: n, notes: notesOpt() }) : null;
    parts.push({ kind: 'song', n, song, res, key: targetKey(song.key, song.body, it.transpose).key });
  }
  const reh = sl.options?.planner?.kind === 'rehearsal';
  let page = opts.cover ? 2 : 1;
  for (const p of parts) if (p.res) { p.page = page; page += p.res.pages.length; }
  const total = page - 1;
  let html = '';
  if (opts.cover) {
    html += setlistPageHtml(sl, parts.map((p) => ({ kind: p.kind, label: p.label, n: p.n, title: p.song?.title, key: p.key, page: p.page })),
      settings, { showPages: opts.songs, totalPages: opts.songs ? total : null });
  }
  for (const p of parts) {
    if (p.res) html += songPagesHtml(p.res, { footer: `${reh ? 'Rehearsal · ' : ''}${sl.name} · ${p.n}. ${p.song.title}`, pageStart: p.page, totalPages: total });
  }
  return { html, total };
}

async function viewSetlist(id) {
  const [sl, lib] = await Promise.all([api.setlist(id), api.songs()]);
  if (!sl) throw new Error('Setlist not found');
  songCache.clear();
  sl.options = { cover: true, songs: true, ...sl.options };
  const zoom = localStorage.getItem('songbook.zoom.sl') || 'fit';
  const kind = setlistKind(sl.options.planner);

  view.innerHTML = `<div class="ed sl view-list ${kind.reh ? 'is-reh' : 'is-gig'}">
    <div class="meta">
      <a class="back" href="#/setlists" title="Back to setlists">←</a>
      <span title="${esc(kind.statusLabel)}${kind.reh ? ' rehearsal' : ' gig'} · change it in the Planner">${kindChip(kind)}${sl.date && sl.date < localDate() ? ' <span class="kind past">Past</span>' : ''}${kind.time ? ` <span class="muted">${esc(kind.time)}</span>` : ''}</span>
      <input class="title-in" id="name" placeholder="Setlist name">
      <label class="inline">Date <input type="date" id="date"></label>
      <input id="venue" placeholder="Venue" style="width:200px">
      <div class="spacer"></div>
      <span class="save-state" id="state">Saved</span>
    </div>
    <div class="tabbar" id="sl-tabs"><button data-view="lib" class="only-narrow">Add songs</button><button data-view="list" class="on">Setlist</button><button data-view="prev">Preview</button></div>
    <div class="sl-grid">
      <section class="pane lib">
        <div class="tools"><input type="search" id="lq" placeholder="Find songs to add…" style="flex:1"></div>
        <ul class="lib-list" id="lib"></ul>
      </section>
      <section class="pane items-pane">
        <div class="tools"><b id="count"></b><span class="muted" id="total"></span><div class="spacer"></div>
          <button id="add-break" title="Insert a set break / heading">+ Break</button>
          <button class="play-btn" id="rehearse" title="Fullscreen, swipe through the setlist">▶ Rehearse</button></div>
        <ol class="items" id="items"></ol>
        <textarea class="sl-notes" id="notes" placeholder="Notes (not printed)"></textarea>
      </section>
      <section class="pane prev">
        <div class="tools">
          <span class="grp"><label class="inline"><input type="checkbox" id="o-cover"> Set list page</label></span>
          <span class="grp"><label class="inline"><input type="checkbox" id="o-songs"> Song sheets</label></span>
          <span class="grp">${zoomSelect('zoom', zoom)}</span>
          <span class="grp">${notesSelect('notes-view')}</span>
          <span class="muted" id="pinfo"></span>
          <div class="spacer"></div>
          <button class="primary" id="print">Print / PDF</button>
        </div>
        <div class="preview" id="preview"><div class="pages" id="pages"></div></div>
      </section>
    </div></div>`;

  $('#name').value = sl.name; $('#date').value = sl.date; $('#venue').value = sl.venue; $('#notes').value = sl.notes;
  $('#o-cover').checked = sl.options.cover; $('#o-songs').checked = sl.options.songs;
  const libById = new Map(lib.map((s) => [s.id, s]));
  const state = $('#state');
  let dirty = false;
  let savedDate = sl.date;

  const save = debounce(async () => {
    if (!dirty) return;
    state.textContent = 'Saving…';
    try {
      const payload = { name: sl.name, venue: sl.venue, notes: sl.notes, options: sl.options, items: sl.items };
      if (sl.date !== savedDate) Object.assign(payload, { date: sl.date, expectedDate: savedDate });
      await api.saveSetlist(id, payload);
      if ('date' in payload) savedDate = payload.date;
      dirty = false; state.textContent = 'Saved'; state.classList.remove('dirty');
    } catch (e) { state.textContent = `Save failed: ${e.message}`; }
  }, 600);

  let previewToken = 0;
  const renderPreview = debounce(async () => {
    const token = ++previewToken;
    const { html, total } = await buildSetlistDoc(sl, sl.options);
    if (token !== previewToken) return;
    $('#pages').innerHTML = html || '<div class="empty" style="color:#fff">Nothing to print. Tick an option above.</div>';
    $('#pinfo').textContent = total ? `${total} page${total > 1 ? 's' : ''}` : '';
    fitPreview($('#preview'), $('#zoom').value);
  }, 250);

  const changed = () => { dirty = true; state.textContent = 'Unsaved…'; state.classList.add('dirty'); save(); renderPreview(); renderItems(); };

  const renderLib = () => {
    const terms = $('#lq').value.toLowerCase().split(/\s+/).filter(Boolean);
    const inSet = new Set(sl.items.map((i) => i.song_id));
    $('#lib').innerHTML = lib.filter((s) => terms.every((t) => `${s.title} ${s.artist} ${s.tags} ${s.key}`.toLowerCase().includes(t)))
      .map((s) => `<li class="lib-item ${inSet.has(s.id) ? 'in-set' : ''}" data-id="${s.id}" title="Click to add">
        <span class="t">${esc(s.title)} <small>${esc(s.artist)}</small></span><span class="muted">${esc(s.key)}</span>
        <button class="icon" data-add="${s.id}">+</button></li>`).join('') || '<li class="empty">No songs</li>';
  };

  const renderItems = () => {
    let n = 0, secs = 0, setSecs = 0;
    const html = sl.items.map((it, idx) => {
      if (it.kind === 'break') {
        return `<li class="brk" data-idx="${idx}"><span class="grip">⋮⋮</span>
          <input value="${esc(it.label)}" data-label="${idx}" placeholder="Set break"><button class="icon danger" data-rm="${idx}">✕</button></li>`;
      }
      const s = libById.get(it.song_id) || it;
      n++;
      const d = parseDuration(s.duration); secs += d; setSecs += d;
      const key = s.key ? targetKey(s.key, '', it.transpose).key : '';
      return `<li data-idx="${idx}"><span class="grip">⋮⋮</span><span class="num">${n}</span>
        <span class="t"><a href="#/song/${it.song_id}?sl=${id}">${esc(s.title)}</a><small>${esc(s.artist || '')}</small>
          <input class="item-note" data-note="${idx}" value="${esc(it.notes || '')}" placeholder="+ note (version, who sings…)"></span>
        <span class="key"><button class="icon" data-tp="${idx}" data-d="-1" title="Transpose down for this gig">−</button>
          <b class="${it.transpose ? 'shifted' : ''}" title="${it.transpose ? `Transposed ${it.transpose > 0 ? '+' : ''}${it.transpose} from ${esc(s.key || 'original')}` : 'Original key'}">${esc(key || (it.transpose ? (it.transpose > 0 ? '+' : '') + it.transpose : '–'))}</b>
          <button class="icon" data-tp="${idx}" data-d="1" title="Transpose up for this gig">+</button></span>
        <span class="dur">${esc(s.duration || '')}</span>
        <button class="icon danger" data-rm="${idx}" title="Remove">✕</button></li>`;
    }).join('');
    $('#items').innerHTML = html || '<li class="empty" style="border:0;background:none">Add songs from the library on the left.</li>';
    $('#count').textContent = `${n} song${n === 1 ? '' : 's'}`;
    $('#total').textContent = secs ? ` · ${formatDuration(secs)} total` : '';
    renderLib();
  };

  const addSong = (sid) => {
    const s = libById.get(sid);
    sl.items.push({ kind: 'song', song_id: sid, transpose: 0, label: '', notes: '', title: s.title, artist: s.artist, key: s.key, duration: s.duration });
    changed();
    toast(`Added “${s.title}”`);
    const items = $('#items');
    items.scrollTop = items.scrollHeight;
  };

  $('#lib').addEventListener('click', (e) => {
    const li = e.target.closest('[data-id]');
    if (li) addSong(Number(li.dataset.id));
  });
  $('#lq').addEventListener('input', renderLib);
  $('#lq').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { const first = $('#lib [data-id]'); if (first) { addSong(Number(first.dataset.id)); e.target.select(); } }
  });
  $('#add-break').onclick = () => {
    const sets = sl.items.filter((i) => i.kind === 'break').length;
    sl.items.push({ kind: 'break', label: `Set ${sets + 2}`, transpose: 0, notes: '' });
    changed();
  };

  const items = $('#items');
  items.addEventListener('click', (e) => {
    const rm = e.target.closest('[data-rm]');
    if (rm) { sl.items.splice(Number(rm.dataset.rm), 1); return changed(); }
    const tp = e.target.closest('[data-tp]');
    if (tp) {
      const it = sl.items[Number(tp.dataset.tp)];
      it.transpose = ((it.transpose + Number(tp.dataset.d) + 17) % 12) - 5; // keep within -5..+6
      changed();
    }
  });
  items.addEventListener('change', (e) => {
    const l = e.target.closest('[data-label]');
    if (l) { sl.items[Number(l.dataset.label)].label = l.value; changed(); }
    const n = e.target.closest('[data-note]');
    if (n) { sl.items[Number(n.dataset.note)].notes = n.value; changed(); }
  });

  // reorder by dragging the ⋮⋮ handle (pointer events: works with mouse, finger and pen)
  const clearMarks = () => $$('li', items).forEach((l) => l.classList.remove('drop-before', 'drop-after', 'dragging'));
  items.addEventListener('pointerdown', (e) => {
    const grip = e.target.closest('.grip');
    const li = grip?.closest('li[data-idx]');
    if (!li || e.button > 0) return;
    e.preventDefault();
    const from = Number(li.dataset.idx);
    let pos = from;
    li.classList.add('dragging');
    grip.setPointerCapture(e.pointerId);
    const move = (ev) => {
      const box = items.getBoundingClientRect();
      if (ev.clientY < box.top + 36) items.scrollTop -= 12;
      else if (ev.clientY > box.bottom - 36) items.scrollTop += 12;
      const lis = $$('li[data-idx]', items);
      pos = lis.filter((l) => { const r = l.getBoundingClientRect(); return r.top + r.height / 2 < ev.clientY; }).length;
      lis.forEach((l) => l.classList.remove('drop-before', 'drop-after'));
      if (pos === from || pos === from + 1) return;
      if (pos < lis.length) lis[pos].classList.add('drop-before');
      else lis[lis.length - 1].classList.add('drop-after');
    };
    const end = () => {
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('pointerup', end);
      grip.removeEventListener('pointercancel', end);
      clearMarks();
      if (pos === from || pos === from + 1) return;
      const [moved] = sl.items.splice(from, 1);
      sl.items.splice(pos > from ? pos - 1 : pos, 0, moved);
      changed();
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', end);
    grip.addEventListener('pointercancel', end);
  });

  // tablet layout: Add songs / Setlist / Preview tabs (CSS decides which are visible)
  const slRoot = $('.sl');
  $('#sl-tabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-view]');
    if (!b) return;
    for (const v of ['lib', 'list', 'prev']) slRoot.classList.toggle(`view-${v}`, v === b.dataset.view);
    $$('#sl-tabs [data-view]').forEach((x) => x.classList.toggle('on', x === b));
    if (b.dataset.view === 'prev') renderPreview.flush();
  });

  for (const [sel, key] of [['#name', 'name'], ['#date', 'date'], ['#venue', 'venue'], ['#notes', 'notes']]) {
    $(sel).addEventListener('input', (e) => { sl[key] = e.target.value; dirty = true; state.textContent = 'Unsaved…'; save(); if (key !== 'notes') renderPreview(); });
  }
  $('#o-cover').onchange = (e) => { sl.options.cover = e.target.checked; changed(); };
  $('#o-songs').onchange = (e) => { sl.options.songs = e.target.checked; changed(); };
  $('#notes-view').onchange = (e) => { localStorage.setItem(NOTES_VIEW_KEY, e.target.value); renderPreview(); };
  $('#zoom').onchange = (e) => { localStorage.setItem('songbook.zoom.sl', e.target.value); fitPreview($('#preview'), e.target.value); };
  $('#rehearse').onclick = () => startPlay(`#/play/setlist/${id}/0`);
  $('#print').onclick = async () => {
    const { html } = await buildSetlistDoc(sl, sl.options);
    if (html) printHtml(html, [sl.name, sl.date].filter(Boolean).join(' '));
  };

  const onResize = () => fitPreview($('#preview'), $('#zoom').value);
  window.addEventListener('resize', onResize);
  cleanup = () => { window.removeEventListener('resize', onResize); renderPreview.cancel(); };
  leaveGuard = async () => { if (dirty) await save.flush(); };
  leaveGuard.dirty = () => dirty;

  renderItems();
  await document.fonts.ready;
  renderPreview.flush();
}

// ---------------- rehearsal mode (fullscreen, swipe between songs) ----------------
const fsElement = () => document.fullscreenElement || document.webkitFullscreenElement;
function requestFs() {
  const el = document.documentElement;
  const req = el.requestFullscreen || el.webkitRequestFullscreen;
  try { const p = req?.call(el); p?.catch?.(() => {}); } catch { /* not supported (e.g. iPhone): the overlay still fills the window */ }
}
function exitFs() {
  if (!fsElement()) return;
  const ex = document.exitFullscreen || document.webkitExitFullscreen;
  try { const p = ex?.call(document); p?.catch?.(() => {}); } catch {}
}
/** Called from a click: fullscreen must be requested inside the user gesture, then the route opens. */
function startPlay(hash) {
  requestFs();
  location.hash = hash;
}

async function viewPlay(kind, id, startArg) {
  // build the list of slides: songs (with the setlist's transpose) and set-break cards
  let slides;
  if (kind === 'setlist') {
    const sl = await api.setlist(id);
    let n = 0;
    slides = sl.items.map((it) => (it.kind === 'break'
      ? { kind: 'break', label: it.label || 'Break' }
      : { kind: 'song', songId: it.song_id, transpose: it.transpose, title: it.title, n: ++n }));
    slides.setName = sl.name;
  } else {
    slides = (await api.songs()).map((s) => ({ kind: 'song', songId: s.id, transpose: 0, title: s.title }));
  }
  if (!slides.length) { location.hash = kind === 'setlist' ? `#/setlist/${id}` : '#/songs'; return; }
  const songCount = slides.filter((s) => s.kind === 'song').length;
  let pos = 0;
  if (kind === 'song') pos = Math.max(0, slides.findIndex((s) => s.songId === id));
  else if (startArg.startsWith('s')) pos = Math.max(0, slides.findIndex((s) => s.songId === Number(startArg.slice(1))));
  else pos = Math.min(slides.length - 1, Number(startArg) || 0);

  // fetch every song up front so swiping is instant
  const cache = new Map();
  const getPlaySong = (sid) => { if (!cache.has(sid)) cache.set(sid, api.song(sid)); return cache.get(sid); };
  slides.filter((s) => s.kind === 'song').forEach((s) => getPlaySong(s.songId));

  view.innerHTML = `<div class="play" id="play-root">
    <div class="pl-stage" id="pl-stage"></div>
    <div class="pl-hud" id="pl-hud">
      <button class="pl-btn" id="pl-exit" title="Exit and edit this song (Esc)">✕ Edit</button>
      <div class="pl-title" id="pl-title"></div>
      <button class="pl-btn" id="pl-fs" title="Fullscreen">⛶</button>
      <button class="pl-btn" id="pl-prev" title="Previous (←)">‹</button>
      <button class="pl-btn" id="pl-next" title="Next (→)">›</button>
    </div>
    <div class="pl-next" id="pl-nexthint"></div>
  </div>`;
  const root = $('#play-root'), stage = $('#pl-stage'), hud = $('#pl-hud');

  const slideHash = () => `#/play/${kind}/${kind === 'setlist' ? `${id}/${pos}` : slides[pos].songId}`;
  const nextSongTitle = () => slides.slice(pos + 1).find((s) => s.kind === 'song')?.title;

  /** Scale the cropped pages to the screen: whole page(s) if they fit, otherwise fit width and scroll. */
  const fit = () => {
    const wrap = $('.pl-pages', stage);
    if (!wrap) return;
    const crops = $$('.pl-crop', wrap);
    if (!crops.length) return;
    wrap.style.zoom = 1;
    const pw = crops[0].offsetWidth, ph = crops[0].offsetHeight, gap = 16;
    const W = stage.clientWidth - 16, H = stage.clientHeight - 16;
    const single = Math.min(W / pw, H / ph);
    const side = Math.min(H / ph, (W - gap * (crops.length - 1)) / (crops.length * pw));
    const sideBySide = crops.length === 1 || side >= single * 0.75;
    wrap.classList.toggle('stack', !sideBySide);
    wrap.style.zoom = sideBySide ? (crops.length === 1 ? single : side) : W / pw;
  };

  let renderToken = 0;
  const render = async () => {
    const token = ++renderToken;
    const s = slides[pos];
    let html;
    if (s.kind === 'break') {
      const next = nextSongTitle();
      html = `<div class="pl-break"><div>${esc(s.label)}</div>${next ? `<small>Next: ${esc(next)}</small>` : ''}</div>`;
    } else {
      const song = await getPlaySong(s.songId);
      if (token !== renderToken) return;
      const res = layoutSong(song, { settings, transpose: s.transpose, badge: s.n ?? null, notes: notesOpt() });
      const { geo } = res;
      // crop most of the page margins so the music is as large as possible, keeping a thin
      // white border so the text doesn't touch the edges (as on paper)
      const pad = { l: Math.min(5, geo.m.l), r: Math.min(5, geo.m.r), t: Math.min(4, geo.m.t), b: Math.min(5, geo.m.b) };
      const crop = `width:${geo.contentW + pad.l + pad.r}mm;height:${geo.contentH + pad.t + pad.b}mm`;
      const shift = `margin-left:-${geo.m.l - pad.l}mm;margin-top:-${geo.m.t - pad.t}mm`;
      const holder = document.createElement('div');
      holder.innerHTML = songPagesHtml(res);
      html = `<div class="pl-pages">${$$('.page', holder).map((p) => {
        p.setAttribute('style', `${p.getAttribute('style')};${shift}`);
        return `<div class="pl-crop" style="${crop}">${p.outerHTML}</div>`;
      }).join('')}</div>`;
    }
    stage.innerHTML = html;
    stage.scrollTop = 0;
    fit();
    const label = s.kind === 'song'
      ? `${s.n ? `${s.n}/${songCount} · ` : ''}${s.title}`
      : s.label;
    $('#pl-title').textContent = slides.setName ? `${label} — ${slides.setName}` : label;
    const next = nextSongTitle();
    $('#pl-nexthint').textContent = next ? `Next: ${next}` : 'End';
    $('#pl-prev').disabled = pos === 0;
    $('#pl-next').disabled = pos === slides.length - 1;
    history.replaceState(null, '', slideHash()); // keep the URL on this slide without re-routing
  };
  const go = (d) => {
    const p = pos + d;
    if (p < 0 || p >= slides.length) return;
    pos = p;
    render();
  };

  // the controls fade out after a few seconds; a tap in the middle brings them back
  let hudTimer;
  const showHud = () => {
    root.classList.add('hud-on');
    clearTimeout(hudTimer);
    hudTimer = setTimeout(() => root.classList.remove('hud-on'), 3500);
  };

  // exiting (✕, Esc, leaving fullscreen) opens the editor on the current song
  let leaving = false;
  const exit = () => {
    if (leaving) return;
    leaving = true;
    exitFs();
    const s = slides[pos];
    location.hash = s.kind === 'song'
      ? `#/song/${s.songId}${kind === 'setlist' ? `?sl=${id}` : ''}`
      : `#/setlist/${id}`;
  };

  // swipe left/right = next/previous; tap the left/right edge = previous/next; tap the middle = controls
  let start = null;
  stage.addEventListener('pointerdown', (e) => { start = { x: e.clientX, y: e.clientY, t: Date.now() }; });
  stage.addEventListener('pointercancel', () => { start = null; }); // the browser took over (vertical scroll)
  stage.addEventListener('pointerup', (e) => {
    if (!start) return;
    const dx = e.clientX - start.x, dy = e.clientY - start.y, dt = Date.now() - start.t;
    start = null;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5 && dt < 1000) { go(dx < 0 ? 1 : -1); return; }
    if (Math.abs(dx) < 12 && Math.abs(dy) < 12) {
      const x = e.clientX / stage.clientWidth;
      if (x < 0.22) go(-1);
      else if (x > 0.78) go(1);
      else if (root.classList.contains('hud-on')) root.classList.remove('hud-on');
      else showHud();
    }
  });
  $('#pl-prev').onclick = () => { go(-1); showHud(); };
  $('#pl-next').onclick = () => { go(1); showHud(); };
  $('#pl-exit').onclick = exit;
  $('#pl-fs').onclick = () => (fsElement() ? exitFs() : requestFs());
  hud.addEventListener('pointerdown', () => showHud());

  // keyboard and Bluetooth page-turner pedals; Down/PageDown/Space scroll a long song before moving on
  const onKey = (e) => {
    if (e.target.closest?.('input, textarea, select')) return;
    const atBottom = stage.scrollTop + stage.clientHeight >= stage.scrollHeight - 4;
    const atTop = stage.scrollTop <= 4;
    const page = () => stage.scrollBy({ top: stage.clientHeight * 0.85, behavior: 'smooth' });
    const pageUp = () => stage.scrollBy({ top: -stage.clientHeight * 0.85, behavior: 'smooth' });
    switch (e.key) {
      case 'ArrowRight': go(1); break;
      case 'ArrowLeft': go(-1); break;
      case 'ArrowDown': case 'PageDown': case ' ': if (atBottom) go(1); else page(); break;
      case 'ArrowUp': case 'PageUp': if (atTop) go(-1); else pageUp(); break;
      case 'Escape': exit(); break;
      default: return;
    }
    e.preventDefault();
  };

  // keep the screen awake while rehearsing
  let wake = null;
  const lock = async () => { try { wake = await navigator.wakeLock?.request('screen'); } catch { wake = null; } };
  const onVisible = () => { if (document.visibilityState === 'visible') lock(); };
  // leaving browser fullscreen (Esc, gesture) also exits to the editor
  let wasFs = !!fsElement();
  const onFsChange = () => {
    if (fsElement()) { wasFs = true; return; }
    if (wasFs) exit();
  };

  document.addEventListener('keydown', onKey);
  document.addEventListener('visibilitychange', onVisible);
  document.addEventListener('fullscreenchange', onFsChange);
  document.addEventListener('webkitfullscreenchange', onFsChange);
  window.addEventListener('resize', fit);
  cleanup = () => {
    leaving = true;
    clearTimeout(hudTimer);
    document.removeEventListener('keydown', onKey);
    document.removeEventListener('visibilitychange', onVisible);
    document.removeEventListener('fullscreenchange', onFsChange);
    document.removeEventListener('webkitfullscreenchange', onFsChange);
    window.removeEventListener('resize', fit);
    wake?.release?.().catch?.(() => {});
    exitFs();
  };

  lock();
  await document.fonts.ready;
  await render();
  showHud();
}

// ---------------- settings ----------------
$('#btn-settings').onclick = () => {
  const m = modal(`<h2>Settings</h2>
    <div class="row"><label>Paper size</label><select id="s-paper"><option>A4</option><option>Letter</option></select></div>
    <div class="row"><label>Default text size</label><input id="s-fs" type="number" min="6" max="24" step="0.5" style="width:80px"> pt <span class="muted">(new songs)</span></div>
    <div class="row"><label>Default columns</label><select id="s-cols"><option>1</option><option>2</option><option>3</option></select></div>
    <div class="row"><label>Chord colour</label><input id="s-color" type="color"><label class="inline"><input type="checkbox" id="s-colored"> Print chords in colour</label></div>
    <h3>Band members</h3>
    <ul class="members" id="s-members"></ul>
    <div class="row"><input id="s-mnew" placeholder="Add a member" style="flex:1"><button id="s-madd">Add</button></div>
    <h3>Backup</h3>
    <p class="muted">This band’s songs, setlists and notes are stored in <code>data/bands/${esc(BAND_SLUG)}.db</code>, separate from other bands. You can also download a JSON backup and restore it later or into another band.</p>
    <div class="row"><button id="s-backup">Download backup</button><button id="s-restore">Restore from file…</button><input type="file" id="s-file" accept=".json" hidden></div>
    <p class="muted"><a href="logout">Sign out of ${esc(band.name || 'this band')}</a> on this device · <a href="/">All my bands</a></p>
    <div class="foot"><button data-close>Close</button><button class="primary" id="s-save">Save</button></div>`);
  const el = m.el;
  $('#s-paper', el).value = settings.paper; $('#s-fs', el).value = settings.fontSize; $('#s-cols', el).value = String(settings.columns);
  $('#s-color', el).value = settings.chordColor; $('#s-colored', el).checked = settings.colorChords;
  const renderMembers = () => {
    $('#s-members', el).innerHTML = members.map((x) => `<li><input value="${esc(x.name)}" data-mid="${x.id}" style="flex:1">
      ${me?.id === x.id ? '<span class="muted">(you)</span>' : ''}<button class="icon danger" data-mdel="${x.id}" title="Remove">✕</button></li>`).join('')
      || '<li class="muted">Nobody yet.</li>';
  };
  renderMembers();
  $('#s-madd', el).onclick = async () => {
    const name = $('#s-mnew', el).value.trim();
    if (!name) return;
    await api.addMember(name);
    $('#s-mnew', el).value = '';
    await loadMembers(); renderMembers();
  };
  $('#s-members', el).addEventListener('change', async (e) => {
    const inp = e.target.closest('[data-mid]');
    if (!inp || !inp.value.trim()) return;
    await api.renameMember(Number(inp.dataset.mid), inp.value.trim());
    await loadMembers(); renderMembers();
  });
  $('#s-members', el).addEventListener('click', async (e) => {
    const b = e.target.closest('[data-mdel]');
    if (!b) return;
    const x = members.find((y) => y.id === Number(b.dataset.mdel));
    if (!(await confirmModal('Remove band member?', `${x.name} and their private song notes will be deleted. {${x.name}: …} lines in sheets stay.`, 'Remove'))) return;
    await api.deleteMember(x.id);
    if (me?.id === x.id) setMeCookie(null);
    await loadMembers(); renderMembers();
  });
  $('#s-save', el).onclick = () => {
    saveSettings({ paper: $('#s-paper', el).value, fontSize: Number($('#s-fs', el).value) || 11, columns: Number($('#s-cols', el).value),
      chordColor: $('#s-color', el).value, colorChords: $('#s-colored', el).checked });
    m.close();
    route();
  };
  $('#s-backup', el).onclick = async () => {
    const data = await api.backup();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }));
    a.download = `songbook-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  $('#s-restore', el).onclick = () => $('#s-file', el).click();
  $('#s-file', el).onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    if (!(await confirmModal('Restore backup?', 'This REPLACES all songs and setlists with the contents of the file.', 'Replace everything'))) return;
    try {
      const r = await api.restore(JSON.parse(await f.text()));
      toast(`Restored ${r.songs} songs`);
      m.close();
      route();
    } catch (err) { toast(`Restore failed: ${err.message}`); }
  };
};

// ?print=song:ID or ?print=setlist:ID renders only the print pages (direct print links / headless PDF).
const directPrint = new URLSearchParams(location.search).get('print');
if (directPrint) {
  const [kind, pid] = directPrint.split(':');
  (async () => {
    await document.fonts.ready;
    await loadMembers();
    let html = '';
    if (kind === 'song') {
      html = songPagesHtml(layoutSong(await api.song(Number(pid)), { settings, notes: notesOpt() }));
    } else if (kind === 'setlist') {
      const sl = await api.setlist(Number(pid));
      html = (await buildSetlistDoc(sl, { cover: true, songs: true, ...sl.options })).html;
    }
    $('#app').remove();
    const root = $('#print-root');
    root.innerHTML = html;
    root.style.display = 'block';
    document.body.dataset.ready = '1';
  })();
} else {
  Promise.all([loadMembers(), loadBand()])
    .catch(() => {})
    .then(() => { route(); if (!me) pickMember(); });
}
