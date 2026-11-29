import { createHash } from 'node:crypto';

const text = value => typeof value === 'string' ? value.trim() : '';
const normalize = value => text(value).normalize('NFKC').toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ');
const aliasKey = value => normalize(value).normalize('NFKD').replace(/\p{M}/gu, '')
  .replace(/^the\s+/, '').replace(/[^\p{L}\p{N}]/gu, '');
const singleKey = /^[a-g](?:#|b)?m?$/i;
export const badRequest = message => Object.assign(new Error(message), { status: 400 });

export function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T12:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function validTimes(start, end) {
  const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  return (!start && !end) || (clock.test(start) && clock.test(end) && start < end);
}

function collection(value, name) {
  if (!Array.isArray(value)) throw badRequest(`Expected a list of ${name}.`);
  return value;
}

function required(value, name) {
  if (!text(value)) throw badRequest(`Missing ${name}.`);
  return text(value);
}

function handoffLists(data, catalog) {
  const lists = [];
  const item = (ref, readiness) => {
    const song = catalog.get(ref);
    if (!song) throw badRequest(`Unknown song reference: ${String(ref)}`);
    const notes = [song.version, song.key && `Performance key: ${song.key}`];
    if (readiness && readiness !== 'pending') notes.push(`Handoff readiness: ${readiness}`);
    return { kind: 'song', ref, transpose: 0, notes: notes.filter(Boolean).join(' · ') };
  };
  for (const gig of collection(data.programmes, 'programmes')) {
    const name = required(gig?.name, 'programme name');
    if (!validDate(gig.date)) throw badRequest(`Invalid date for ${name}.`);
    const items = [];
    for (const set of collection(gig.sets, 'sets')) {
      items.push({ kind: 'break', label: required(set?.label, 'set label') });
      for (const ref of collection(set.song_refs, 'song references')) items.push(item(ref));
    }
    const notes = [text(gig.formation)];
    // Only link a playlist explicitly identified as assigned in the source.
    if (gig.playlist && /^(previously recorded|confirmed|verified)$/i.test(text(gig.playlist_assignment))) {
      notes.push(`Playlist: ${text(gig.playlist)}`);
    } else if (gig.playlist) notes.push('Playlist assignment pending verification');
    lists.push({ key: `gig|${normalize(name)}|${gig.date}`, name, date: gig.date, venue: text(gig.venue),
      notes: notes.filter(Boolean).join('\n'), planner: { kind: 'gig', status: 'planned' }, items });
  }
  for (const rehearsal of collection(data.rehearsal_plan, 'rehearsals')) {
    if (!validDate(rehearsal?.date)) throw badRequest('Invalid rehearsal date.');
    const time = text(rehearsal.time);
    const bounds = time ? time.split(/\s*[-–]\s*/) : ['', ''];
    if (bounds.length !== 2 || !validTimes(...bounds)) throw badRequest(`Invalid rehearsal time: ${time}`);
    const [start, end] = bounds;
    const status = text(rehearsal.status) || 'proposed';
    if (!['proposed', 'confirmed', 'completed'].includes(status)) throw badRequest(`Unknown rehearsal status: ${status}`);
    lists.push({ key: `rehearsal|${rehearsal.date}|${start}|${end}`, name: text(rehearsal.name) || 'Band rehearsal',
      date: rehearsal.date, venue: text(rehearsal.venue), notes: '',
      planner: { kind: 'rehearsal', start, end, status },
      items: collection(rehearsal.songs, 'rehearsal songs').map(s => item(s?.song_ref, text(s?.readiness))) });
  }
  if (new Set(lists.map(l => l.key)).size !== lists.length) throw badRequest('Duplicate event in handoff.');
  return lists;
}

// A preview is a plan for additions. It never updates a matched song or an existing setlist.
export function planImport(request, existingSongs, existingLists) {
  const data = request?.handoff;
  if (!data || !Array.isArray(data.catalog)) throw badRequest('Choose a repertoire metadata handoff file.');
  const catalog = new Map();
  for (const s of data.catalog) {
    const ref = required(s?.ref, 'song reference');
    if (catalog.has(ref)) throw badRequest(`Duplicate song reference: ${ref}`);
    catalog.set(ref, { ref, title: required(s.title, 'song title'), artist: text(s.artist),
      version: text(s.reference_version), key: text(s.performance_key) });
  }
  const lists = handoffLists(data, catalog);
  const enabled = request.include == null ? new Set(lists.map(l => l.key)) : new Set(collection(request.include, 'selected events'));
  const needed = new Set();
  for (const l of lists) {
    const prior = existingLists.find(s => s.planner?.importKey === l.key || (
      normalize(s.name) === normalize(l.name) && s.date === l.date &&
      (l.planner.kind === 'gig' || !s.planner?.start || s.planner.start === l.planner.start)
    ));
    l.existingId = prior?.id || null;
    l.included = !prior && enabled.has(l.key);
    if (l.included) for (const i of l.items) if (i.kind === 'song') needed.add(i.ref);
  }
  const matches = request.matches || {};
  const songs = [];
  for (const song of catalog.values()) {
    if (!needed.has(song.ref)) continue;
    const sameTitle = existingSongs.filter(s => normalize(s.title) === normalize(song.title));
    const aliases = existingSongs.filter(s => aliasKey(s.title) === aliasKey(song.title));
    const exact = sameTitle.filter(s => normalize(s.artist) === normalize(song.artist));
    const pick = Object.hasOwn(matches, song.ref) ? matches[song.ref] : undefined;
    let target = null, action = 'create';
    if (pick !== undefined) {
      if (pick !== 'new') {
        target = existingSongs.find(s => s.id === pick);
        if (!target) throw badRequest(`Invalid chart choice for ${song.title}.`);
      }
    } else if (exact.length === 1) target = exact[0];
    else if (aliases.length) action = 'review';
    if (target) action = 'reuse';
    const keyReview = !!song.key && (!singleKey.test(song.key) || (!!target && normalize(target.key) !== normalize(song.key)));
    songs.push({ ...song, action, id: target?.id || null, chartKey: target?.key || '', keyReview,
      candidates: action === 'review' ? aliases.map(s => s.id) : [] });
  }
  const digest = createHash('sha256').update(JSON.stringify({ songs, lists })).digest('hex');
  return { songs, lists, digest };
}

export function importSummary(plan) {
  return { songs: plan.songs, digest: plan.digest,
    lists: plan.lists.map(({ key, name, date, planner, existingId, included, items }) => ({
      key, name, date, start: planner.start || '', existingId, included,
      count: items.filter(i => i.kind === 'song').length,
    })) };
}

export function applyImport(plan, expectedDigest, { insertSong, insertSetlist }) {
  if (!expectedDigest || expectedDigest !== plan.digest) {
    throw Object.assign(new Error('The preview changed. Review it again before importing.'), { status: 409 });
  }
  if (plan.songs.some(s => s.action === 'review')) throw badRequest('Resolve the chart matches before importing.');
  const ids = new Map();
  let addedSongs = 0, addedSetlists = 0;
  for (const song of plan.songs) {
    let id = song.id;
    if (song.action === 'create') {
      id = insertSong({ title: song.title, artist: song.artist, key: singleKey.test(song.key) ? song.key : '' });
      addedSongs++;
    }
    ids.set(song.ref, id);
  }
  for (const l of plan.lists.filter(l => l.included)) {
    insertSetlist({ name: l.name, date: l.date, venue: l.venue, notes: l.notes,
      options: { planner: { ...l.planner, importKey: l.key } },
      items: l.items.map(i => i.kind === 'song' ? { ...i, song_id: ids.get(i.ref) } : i) });
    addedSetlists++;
  }
  return { addedSongs, addedSetlists };
}
