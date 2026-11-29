import { esc } from './sheet.js';
import { convertRepertoireCsv } from './repertoire-csv.js';

export function showImport(host, { req, songs, onDone }) {
  host.innerHTML = `<h2>Import repertoire metadata</h2><p>Choose a spreadsheet CSV or handoff JSON to preview the gigs, rehearsals and chart matches.</p>
    <p><a href="/examples/repertoire.csv" download>Download example CSV</a> · <a href="/examples/repertoire.json" download>Download example JSON</a></p>
    <label class="pl-file">Repertoire file <input type="file" accept=".csv,.json,text/csv,application/json"></label>
    <p role="status" aria-live="polite"></p><div data-preview></div>`;
  const status = host.querySelector('[role="status"]'), area = host.querySelector('[data-preview]');
  const library = [...songs].sort((a,b) => a.title.localeCompare(b.title));
  let file = null, include = null, matches = {}, preview = null, version = 0, applying = false;
  const payload = () => ({ handoff: file, include, matches });

  function draw() {
    const unresolved = preview.songs.filter(s => s.action === 'review').length;
    const count = preview.lists.filter(l => l.included).length;
    const created = preview.songs.filter(s => s.action === 'create').length;
    const reused = preview.songs.filter(s => s.action === 'reuse').length;
    status.textContent = `${created} new charts · ${reused} existing charts · ${unresolved} matches to review`;
    area.innerHTML = `<fieldset class="pl-picker"><legend>Events to add</legend>
      ${preview.lists.map(l => `<label><input type="checkbox" data-event="${esc(l.key)}" ${l.included ? 'checked' : ''} ${l.existingId ? 'disabled' : ''}>
        <span>${esc(l.name)} <small>${esc([l.date, l.start].filter(Boolean).join(' '))} · ${l.count} slots${l.existingId ? ' · already in Songbook' : ''}</small></span></label>`).join('')}</fieldset>
      ${preview.songs.length ? `<h3>Chart matches</h3><p>Existing sheets keep their key and arrangement. Requested keys and versions go in the setlist item notes.</p>
        <div class="pl-scroll"><table class="pl-table"><thead><tr><th>Handoff song</th><th>Chart to use</th><th>Performance key</th></tr></thead><tbody>
        ${preview.songs.map(s => {
          const matched = library.find(x => x.id === s.id);
          const choice = matches[s.ref];
          const auto = s.action === 'review' ? 'Choose a chart or create one' :
            s.action === 'reuse' ? `Use ${matched?.title || s.title} (${matched?.artist || 'no artist'}, #${s.id})` : 'Create an empty chart';
          return `<tr><td><strong>${esc(s.title)}</strong><small>${esc(s.artist)} · ${esc(s.version)}</small></td>
            <td><select aria-label="Chart for ${esc(s.title)}" data-match="${esc(s.ref)}">
              <option value="" ${choice === undefined ? 'selected' : ''}>${esc(choice === undefined ? auto : 'Automatic matching')}</option>
              <option value="new" ${choice === 'new' ? 'selected' : ''}>Create a new empty chart</option>
              ${library.map(x => `<option value="${x.id}" ${choice === x.id ? 'selected' : ''}>${esc(x.title)} · ${esc(x.artist)} (#${x.id})</option>`).join('')}
            </select>${s.candidates.length ? `<small>Possible matches: ${s.candidates.map(id => '#' + id).join(', ')}</small>` : ''}</td>
            <td>${esc(s.key || 'Unspecified')}${s.keyReview ? `<small>Review key${s.id ? ` · chart: ${esc(s.chartKey || 'unspecified')}` : ''}</small>` : ''}</td></tr>`;
        }).join('')}</tbody></table></div>` : ''}
      <div class="pl-bar"><button class="primary" data-apply ${unresolved || !count ? 'disabled' : ''}>Import ${count} selected events</button></div>`;
  }

  async function update() {
    const token = ++version;
    preview = null;
    area.replaceChildren();
    status.textContent = 'Checking matches…';
    try {
      const result = await req('POST', '/api/planner/import/preview', payload());
      if (token !== version || !host.isConnected) return;
      preview = result;
      draw();
    } catch (err) { if (token === version) status.textContent = err.message; }
  }
  host.querySelector('[type="file"]').onchange = async e => {
    const source = e.target.files[0];
    const token = ++version;
    preview = null; area.replaceChildren(); status.textContent = '';
    if (!source) return;
    try {
      const content = await source.text();
      const parsed = /\.csv$/i.test(source.name) ? convertRepertoireCsv(content) : JSON.parse(content);
      if (token !== version) return;
      file = parsed; include = null; matches = Object.create(null);
      await update();
    } catch (err) { if (token === version) status.textContent = `Could not read file: ${err.message}`; }
  };
  area.addEventListener('change', e => {
    if (!preview || applying) return;
    if (e.target.hasAttribute('data-event')) {
      include = [...area.querySelectorAll('[data-event]:checked')].map(box => box.dataset.event);
    } else if (e.target.hasAttribute('data-match')) {
      const { match } = e.target.dataset;
      if (!e.target.value) delete matches[match];
      else matches[match] = e.target.value === 'new' ? 'new' : Number(e.target.value);
    } else return;
    update();
  });
  area.addEventListener('click', async e => {
    if (!e.target.closest('[data-apply]') || !preview || applying) return;
    applying = true;
    const body = { ...payload(), digest: preview.digest };
    host.querySelector('[type="file"]').disabled = true;
    area.querySelectorAll('button, input, select').forEach(el => { el.disabled = true; });
    try {
      const result = await req('POST', '/api/planner/import/apply', body);
      await onDone(`Added ${result.addedSongs} charts and ${result.addedSetlists} setlists.`);
    } catch (err) {
      await update();
      status.textContent = err.message;
    } finally { applying = false; host.querySelector('[type="file"]').disabled = false; }
  });
}
