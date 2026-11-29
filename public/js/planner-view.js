import { esc, formatDuration } from './sheet.js';
import { AVAILABILITY, GIG_STATUS, READINESS, REHEARSAL_STATUS, listKind, listStatus, repertoire, slotOf } from './planner-model.js';
import { showImport } from './planner-upload.js';

function options(labels, value) {
  return Object.entries(labels).map(([k, label]) =>
    `<option value="${esc(k)}" ${k === value ? 'selected' : ''}>${esc(label)}</option>`).join('');
}

const link = l => `<a href="#/setlist/${l.id}">${esc(l.name || 'Untitled setlist')}</a>`;
const today = () => {
  const d = new Date();
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
};

function history(label, lists) {
  if (!lists.length) return '';
  return `<details><summary>${label} · ${esc(lists[0].date)} (${lists.length})</summary><ul>
    ${lists.map(l => `<li>${esc(l.date)} · ${link(l)}</li>`).join('')}</ul></details>`;
}

function rehearsalItem(row) {
  if (row.versions.length < 2) {
    const version = row.versions[0];
    return { song_id: row.id, transpose: version?.transpose || 0, notes: version?.notes || '' };
  }
  // One rehearsal slot can use only one transposition. Keep each gig's instructions visible.
  const chart = row.versions[0].transpose;
  const notes = row.versions.map(v => {
    const shift = v.transpose > 0 ? '+' + v.transpose : String(v.transpose);
    return [v.list, `transpose ${shift}`, v.notes].filter(Boolean).join(' · ');
  }).join(' / ');
  return { song_id: row.id, transpose: chart, notes };
}

export async function viewPlanner(view, { req, members, me, modal, toast }) {
  const root = document.createElement('div');
  root.className = 'pad planner';
  root.innerHTML = '<h1>Planner</h1><p role="status">Loading repertoire…</p>';
  view.replaceChildren(root);
  let data = await req('GET', '/api/planner');
  let tab = 'Repertoire', scope = 'selected', revision = 0;
  // Only dated, upcoming gigs start selected; undated lists are usually old references.
  const selected = new Set(data.setlists.filter(l => listKind(l) === 'gig' && listStatus(l) === 'planned'
    && l.date && l.date >= today()).map(l => l.id));
  const excluded = new Set();

  async function refresh() {
    const token = ++revision;
    const updated = await req('GET', '/api/planner');
    if (token !== revision || !root.isConnected) return;
    data = updated;
    render();
  }
  const report = err => {
    const warning = root.querySelector('[role="alert"]');
    if (warning) warning.textContent = err.message;
    else toast(err.message);
  };
  async function change(url, body, control) {
    control.disabled = true;
    try { await req('PUT', url, body); await refresh(); }
    catch (err) { await refresh().catch(() => {}); report(err); }
    finally { control.disabled = false; }
  }

  function showPicker(gigs) {
    if (!gigs.length) return '<p>No gig setlists yet. <a href="#/setlists">Create a setlist</a> or import a programme.</p>';
    return `<fieldset class="pl-picker"><legend>Gig setlists</legend>${gigs.map(l =>
      `<label><input type="checkbox" data-gig="${l.id}" ${selected.has(l.id) ? 'checked' : ''}>
        <span>${esc(l.name || 'Untitled setlist')} <small>${esc(l.date || 'Undated')}</small></span></label>`).join('')}</fieldset>`;
  }

  function programme(stats) {
    const rows = scope === 'all' ? stats.library : stats.selected;
    const count = rows.filter(s => !excluded.has(s.id)).length;
    return `<div class="pl-bar"><label>Show <select data-scope>${options({ selected: 'Selected gigs', all: 'Whole library' }, scope)}</select></label>
      <button class="primary" data-new>Plan rehearsal <span>(${count})</span></button></div>
      ${!rows.length ? '<p class="empty">Choose a gig above or show the whole library to select songs.</p>' :
        `<div class="pl-scroll"><table class="pl-table"><thead><tr><th><input type="checkbox" data-all aria-label="Select all songs" ${count === rows.length ? 'checked' : ''}></th>
          <th>Song</th><th>Readiness</th><th>Selected gigs</th><th>History</th></tr></thead><tbody>
          ${rows.map(s => `<tr><td><input type="checkbox" data-song="${s.id}" aria-label="Include ${esc(s.title)}" ${excluded.has(s.id) ? '' : 'checked'}></td>
            <td><a href="#/song/${s.id}">${esc(s.title || 'Untitled')}</a><small>${esc(s.artist)}</small></td>
            <td><select data-readiness="${s.id}" aria-label="Readiness for ${esc(s.title)}">${options(READINESS, s.readiness)}</select></td>
            <td>${s.gigs.map(link).join(', ') || 'None'}${s.slots > s.gigs.length ? `<small>${s.slots} slots</small>` : ''}</td>
            <td>${history('Performed', s.performed) + history('Rehearsed', s.rehearsed) || '<span class="muted">No dates logged</span>'}</td></tr>`).join('')}
          </tbody></table></div>`}`;
  }

  function statistics(stats, gigs) {
    const cells = [
      ['Song slots', stats.slots], ['Distinct songs', stats.selected.length], ['In multiple gigs', stats.shared],
      ['Need rehearsal', stats.selected.filter(s => s.readiness === 'revisit').length],
      ['Unchecked', stats.selected.filter(s => s.readiness === 'pending').length],
      ['Ready', stats.selected.filter(s => s.readiness === 'ready').length],
    ];
    return `<dl class="pl-totals">${cells.map(([label, n]) => `<div><dt>${label}</dt><dd>${n}</dd></div>`).join('')}</dl>
      <p>Known playing time <strong>${formatDuration(stats.knownSeconds)}</strong> · ${stats.unknownLengths} slots without a duration</p>
      <p>One rehearsal pass <strong>${formatDuration(stats.practiceSeconds)}</strong> · ${stats.unknownPractice} distinct songs without a duration</p>
      <h2>Setlist overlap</h2>${stats.overlaps.length ?
        `<div class="pl-scroll"><table class="pl-table"><thead><tr><th>Gig</th><th>Compared with</th><th>Shared songs</th></tr></thead><tbody>
        ${stats.overlaps.map(p => `<tr><td>${link(p.a)}</td><td>${link(p.b)}</td><td>${p.shared}</td></tr>`).join('')}</tbody></table></div>` :
        '<p class="muted">Select two or more gigs to compare them.</p>'}
      <h2>Performance log</h2><p class="muted">Mark a dated gig as performed to add its songs to their history. Archive old or reference setlists to hide them from the gig list.</p>
      ${gigs.map(l => `<div class="pl-event"><div>${link(l)} <small>${esc(l.date || 'Undated')}</small></div>
        <select aria-label="Status for ${esc(l.name)}" data-status="${l.id}">${options(GIG_STATUS, listStatus(l))}</select></div>`).join('')}`;
  }

  function rehearsals() {
    const sessions = data.setlists.filter(l => listKind(l) === 'rehearsal');
    const propose = '<div class="pl-bar"><button data-empty-session>Propose a rehearsal time</button></div>';
    if (!sessions.length) return propose + '<p class="empty">No rehearsals yet. Propose a time here or build a song list in Repertoire.</p>';
    const replies = { '': 'Pending', ...AVAILABILITY };
    const rows = sessions.map(list => {
      const time = [list.planner.start, list.planner.end].filter(Boolean).join('–');
      const slot = [list.date, time].filter(Boolean).join(' ');
      const closed = listStatus(list) === 'completed';
      const cells = members.map(member => {
        const vote = list.planner.votes?.[member.id] || '';
        if (closed) return `<td>${esc(replies[vote] || 'Pending')}</td>`;
        return `<td><select data-vote="${list.id}" data-member-id="${member.id}" aria-label="Availability for ${esc(member.name)} at ${esc(list.name)} on ${esc(slot)}">${options(replies, vote)}</select></td>`;
      }).join('');
      return `<tr><th scope="row">${esc(slot)}<small>${link(list)}</small>
        <small>${[list.venue, `${list.items.length} song slots`].filter(Boolean).map(esc).join(' · ')}</small></th>${cells}
        <td><select data-status="${list.id}" aria-label="Status for ${esc(list.name)}">${options(REHEARSAL_STATUS, listStatus(list))}</select>
        ${closed ? '' : `<button data-move="${list.id}">Change time</button>`}</td></tr>`;
    });
    return `${propose}<h2>Rehearsal availability</h2><p>${members.length ? 'Enter replies from the group chat or update your own availability.' : 'Add musicians under Settings & backup to record their availability.'}</p>
      <div class="pl-scroll" data-availability-grid><table class="pl-table pl-availability" aria-label="Rehearsal availability">
      <thead><tr><th scope="col">Date and rehearsal</th>${members.map(m => `<th scope="col">${esc(m.name)}${m.id === me?.id ? ' (you)' : ''}</th>`).join('')}<th scope="col">Rehearsal status</th></tr></thead>
      <tbody>${rows.join('')}</tbody></table></div>`;
  }

  function render() {
    if (!root.isConnected) return;
    const gridOffset = root.querySelector('[data-availability-grid]')?.scrollLeft || 0;
    const gigs = data.setlists.filter(l => listKind(l) === 'gig');
    const archived = gigs.filter(l => listStatus(l) === 'archived');
    for (const l of archived) selected.delete(l.id);
    const stats = repertoire(data.songs, data.setlists, selected);
    root.innerHTML = `<div class="bar"><h1>Planner</h1><button class="ghost" data-refresh>Refresh</button></div>
      <nav class="pl-tabs" aria-label="Planner sections">${['Repertoire', 'Statistics', 'Rehearsals', 'Import'].map(t =>
        `<button data-tab="${t}" aria-pressed="${t === tab}">${t}</button>`).join('')}</nav><p role="alert" class="warn"></p>
      ${['Repertoire', 'Statistics'].includes(tab) ? showPicker(gigs.filter(l => !archived.includes(l))) : ''}
      ${tab === 'Repertoire' ? programme(stats) : tab === 'Statistics' ? statistics(stats, gigs) :
        tab === 'Rehearsals' ? rehearsals() : '<section data-import></section>'}`;
    const grid = root.querySelector('[data-availability-grid]');
    if (grid) grid.scrollLeft = gridOffset;
    if (tab === 'Import') showImport(root.querySelector('[data-import]'), { req, songs: data.songs,
      onDone: async message => { tab = 'Rehearsals'; await refresh(); toast(message); } });
  }

  function sessionForm(list, items = []) {
    const moving = !!list;
    const p = list?.planner || {};
    const m = modal(`<h2>${moving ? 'Change rehearsal time' : 'Plan a rehearsal'}</h2>
      <form class="pl-form">${moving ? '<p>A new time reopens the proposal and clears replies for the old time.</p>' :
        `<label>Name <input name="name" value="Band rehearsal" required></label>
          <label>Venue <input name="venue"></label><p>${items.length} distinct songs selected</p>`}
        <label>Date <input type="date" name="date" value="${esc(list?.date || today())}" required></label>
        <label>Start <input type="time" name="start" value="${esc(p.start || '')}"></label>
        <label>End <input type="time" name="end" value="${esc(p.end || '')}"></label>
        <p role="alert" class="warn"></p><div class="foot"><button type="button" data-close>Cancel</button>
        <button class="primary" type="submit">${moving ? 'Save time' : 'Create rehearsal'}</button></div></form>`);
    const form = m.el.querySelector('form');
    const requestId = typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
    form.onsubmit = async e => {
      e.preventDefault();
      const button = form.querySelector('[type="submit"]');
      button.disabled = true;
      const values = Object.fromEntries(new FormData(form));
      try {
        if (moving) await req('PUT', `/api/planner/rehearsals/${list.id}/slot`, { ...values, expectedSlot: slotOf(list) });
        else await req('POST', '/api/planner/rehearsals', { ...values, items, requestId });
        m.close(); tab = 'Rehearsals'; await refresh();
      } catch (err) { form.querySelector('[role="alert"]').textContent = err.message; }
      finally { button.disabled = false; }
    };
  }

  root.addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.tab) { if (tab !== b.dataset.tab) { tab = b.dataset.tab; render(); } }
    else if (b.hasAttribute('data-refresh')) await refresh().catch(report);
    else if (b.hasAttribute('data-empty-session')) sessionForm(null);
    else if (b.dataset.move) sessionForm(data.setlists.find(l => l.id === Number(b.dataset.move)));
    else if (b.hasAttribute('data-new')) {
      const stats = repertoire(data.songs, data.setlists, selected);
      sessionForm(null, (scope === 'all' ? stats.library : stats.selected).filter(s => !excluded.has(s.id)).map(rehearsalItem));
    }
  });
  root.addEventListener('change', e => {
    const c = e.target;
    if (c.dataset.gig) { const id = Number(c.dataset.gig); c.checked ? selected.add(id) : selected.delete(id); render(); }
    else if (c.hasAttribute('data-scope')) { scope = c.value; render(); }
    else if (c.dataset.song) { const id = Number(c.dataset.song); c.checked ? excluded.delete(id) : excluded.add(id); render(); }
    else if (c.hasAttribute('data-all')) {
      const stats = repertoire(data.songs, data.setlists, selected);
      for (const s of scope === 'all' ? stats.library : stats.selected) c.checked ? excluded.delete(s.id) : excluded.add(s.id);
      render();
    } else if (c.dataset.readiness) change(`/api/planner/songs/${c.dataset.readiness}/readiness`, { readiness: c.value }, c);
    else if (c.dataset.status) change(`/api/planner/setlists/${c.dataset.status}/status`, { status: c.value }, c);
    else if (c.dataset.vote) {
      const l = data.setlists.find(l => l.id === Number(c.dataset.vote));
      const memberId = Number(c.dataset.memberId);
      change(`/api/planner/rehearsals/${l.id}/availability`, {
        memberId, vote: c.value, expectedVote: l.planner.votes?.[memberId] || '', expectedSlot: slotOf(l),
      }, c);
    }
  });
  render();
}
