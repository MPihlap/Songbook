import { AVAILABILITY, GIG_STATUS, READINESS, REHEARSAL_STATUS, listKind, slotOf } from './public/js/planner-model.js';
import { applyImport, badRequest, importSummary, planImport, validDate, validTimes } from './planner-import.js';

// Editors can be open on other devices while the planner changes this namespace.
export function keepPlanner(incoming, stored, resetVotes = false) {
  if (!stored?.planner && !incoming?.planner) return incoming;
  const result = { ...(incoming || {}) };
  delete result.planner;
  if (stored?.planner) {
    result.planner = resetVotes ? { ...stored.planner, status: 'proposed', votes: {} } : stored.planner;
  }
  return result;
}

export function registerPlanner({ db, route, tx, parseJson, insertSong, insertSetlist, memberOf }) {
  function snapshot(withItems = true) {
    const songs = db.prepare('SELECT id, title, artist, key, duration, layout FROM songs ORDER BY id').all()
      .map(({ layout, ...song }) => {
        const readiness = parseJson(layout)?.planner?.readiness;
        return { ...song, readiness: Object.hasOwn(READINESS, readiness) ? readiness : 'pending' };
      });
    const setlists = db.prepare('SELECT id, name, date, venue, options FROM setlists ORDER BY date, id').all()
      .map(({ options, ...list }) => ({ ...list, planner: parseJson(options)?.planner || {}, items: [] }));
    if (withItems) {
      const byId = new Map(setlists.map(l => [l.id, l]));
      const items = db.prepare("SELECT setlist_id, kind, song_id, transpose, notes FROM setlist_items WHERE kind = 'song' ORDER BY setlist_id, position").all();
      for (const { setlist_id, ...item } of items) byId.get(setlist_id)?.items.push(item);
    }
    return { songs, setlists };
  }

  function editList(id, change) {
    return tx(() => {
      const list = db.prepare('SELECT date, options FROM setlists WHERE id = ?').get(id);
      if (!list) return null;
      const options = parseJson(list.options) || {};
      list.planner = { ...options.planner };
      change(list);
      options.planner = list.planner;
      db.prepare("UPDATE setlists SET date = ?, options = ?, updated_at = datetime('now') WHERE id = ?")
        .run(list.date, JSON.stringify(options), id);
      return { id: Number(id), date: list.date, planner: list.planner };
    });
  }

  function checkSlot(list, expectedSlot) {
    if (slotOf(list) !== expectedSlot) {
      throw Object.assign(new Error('The rehearsal time changed. Refresh before responding.'), { status: 409 });
    }
  }
  function requireRehearsal(list) {
    if (listKind(list) !== 'rehearsal') throw badRequest('Choose a rehearsal.');
  }
  function validateSlot(data) {
    if (!validDate(data?.date) || !validTimes(data.start, data.end)) {
      throw badRequest('Choose a date and a valid start and end time, or leave both times blank.');
    }
  }

  route('GET', '/api/planner', () => snapshot());

  route('PUT', '/api/planner/songs/:id/readiness', ({ id }, data) => {
    if (!Object.hasOwn(READINESS, data?.readiness)) throw badRequest('Unknown readiness value.');
    return tx(() => {
      const song = db.prepare('SELECT layout FROM songs WHERE id = ?').get(id);
      if (!song) return null;
      const layout = parseJson(song.layout) || {};
      layout.planner = { ...layout.planner, readiness: data.readiness };
      db.prepare("UPDATE songs SET layout = ?, updated_at = datetime('now') WHERE id = ?").run(JSON.stringify(layout), id);
      return { readiness: data.readiness };
    });
  });

  route('PUT', '/api/planner/setlists/:id/status', ({ id }, data) => editList(id, list => {
    const statuses = listKind(list) === 'gig' ? GIG_STATUS : REHEARSAL_STATUS;
    if (!Object.hasOwn(statuses, data?.status)) throw badRequest('Unknown event status.');
    if (['performed', 'completed'].includes(data.status) && !validDate(list.date)) {
      throw badRequest('Give the setlist a date before adding it to the history.');
    }
    list.planner.status = data.status;
  }));

  route('POST', '/api/planner/rehearsals', (_, data) => tx(() => {
    validateSlot(data);
    const name = String(data.name || '').trim();
    if (!name || !Array.isArray(data.items)) throw badRequest('Choose a rehearsal name and songs.');
    if (typeof data.requestId !== 'string' || !/^[\w-]{10,100}$/.test(data.requestId)) throw badRequest('Missing rehearsal request ID.');
    const prior = db.prepare("SELECT id FROM setlists WHERE json_valid(options) AND json_extract(options, '$.planner.requestId') = ?").get(data.requestId);
    if (prior) return prior;
    const ids = new Set(), lookup = db.prepare('SELECT 1 FROM songs WHERE id = ?');
    const items = data.items.map(item => {
      if (!Number.isSafeInteger(item?.song_id) || ids.has(item.song_id) || !lookup.get(item.song_id)) {
        throw badRequest('A rehearsal song is missing or listed twice. Refresh the planner.');
      }
      ids.add(item.song_id);
      const transpose = item.transpose || 0;
      if (!Number.isSafeInteger(transpose) || Math.abs(transpose) > 12) throw badRequest('Invalid transposition.');
      return { kind: 'song', song_id: item.song_id, transpose, notes: String(item.notes || '') };
    });
    return { id: insertSetlist({ name, date: data.date, venue: data.venue, items,
      options: { planner: { kind: 'rehearsal', status: 'proposed', start: data.start || '', end: data.end || '', requestId: data.requestId } } }) };
  }));

  route('PUT', '/api/planner/rehearsals/:id/slot', ({ id }, data) => editList(id, list => {
    requireRehearsal(list);
    validateSlot(data);
    checkSlot(list, data.expectedSlot);
    if (list.planner.status === 'completed') throw badRequest('Reopen the rehearsal to change its time.');
    const oldSlot = slotOf(list);
    list.date = data.date;
    Object.assign(list.planner, { start: data.start || '', end: data.end || '' });
    if (slotOf(list) !== oldSlot) Object.assign(list.planner, { status: 'proposed', votes: {} });
  }));

  route('PUT', '/api/planner/rehearsals/:id/availability', ({ id }, data, req) => editList(id, list => {
    requireRehearsal(list);
    if (list.planner.status === 'completed') throw badRequest('This rehearsal has already taken place.');
    checkSlot(list, data?.expectedSlot);
    // Older clients send only a vote, for the member picked on this device.
    const memberId = data.memberId === undefined ? memberOf(req)?.id : data.memberId;
    if (!Number.isSafeInteger(memberId) || !db.prepare('SELECT 1 FROM members WHERE id = ?').get(memberId)) {
      throw badRequest('Choose an existing band member.');
    }
    if (typeof data.vote !== 'string' || (data.vote !== '' && !Object.hasOwn(AVAILABILITY, data.vote))) {
      throw badRequest('Unknown availability value.');
    }
    const votes = { ...list.planner.votes };
    const current = votes[memberId] || '';
    if (data.expectedVote !== undefined && current !== data.expectedVote && current !== data.vote) {
      throw Object.assign(new Error('This reply changed on another device. Review the latest reply and try again.'), { status: 409 });
    }
    if (data.vote) votes[memberId] = data.vote;
    else delete votes[memberId];
    list.planner.votes = votes;
  }));

  function prepare(data) {
    const { songs, setlists } = snapshot(false);
    return planImport(data, songs, setlists);
  }
  route('POST', '/api/planner/import/preview', (_, data) => importSummary(prepare(data)));
  route('POST', '/api/planner/import/apply', (_, data) => tx(() =>
    applyImport(prepare(data), data.digest, { insertSong, insertSetlist })));
}
