import { parseDuration } from './sheet.js';

export const READINESS = { pending: 'Unchecked', revisit: 'Needs rehearsal', ready: 'Ready' };
// Archived: an old or reference setlist (often undated) that is no longer being prepared.
export const GIG_STATUS = { planned: 'Planned', performed: 'Performed', archived: 'Archived' };
export const REHEARSAL_STATUS = { proposed: 'Proposed', confirmed: 'Confirmed', completed: 'Completed' };
export const AVAILABILITY = { yes: 'Available', no: 'Unavailable', maybe: 'Flexible' };

export function listKind(list) {
  return list.planner?.kind === 'rehearsal' ? 'rehearsal' : 'gig';
}

export function listStatus(list) {
  const statuses = listKind(list) === 'rehearsal' ? REHEARSAL_STATUS : GIG_STATUS;
  return Object.hasOwn(statuses, list.planner?.status) ? list.planner.status : Object.keys(statuses)[0];
}

export function slotOf(list) {
  return [list.date, list.planner?.start || '', list.planner?.end || ''].join('|');
}

// A repeated encore is another performance slot, but still one chart and one gig.
export function repertoire(songs, lists, selectedIds) {
  const rows = new Map(songs.map(song => [song.id, {
    ...song, slots: 0, gigs: [], versions: [], performed: [], rehearsed: [],
  }]));
  let knownSeconds = 0, unknownLengths = 0, slots = 0;
  const perGig = [];
  for (const list of lists) {
    const isSelected = listKind(list) === 'gig' && selectedIds.has(list.id);
    const status = listStatus(list);
    const distinct = new Set();
    for (const item of list.items) {
      const row = rows.get(item.song_id);
      if (item.kind !== 'song' || !row) continue;
      const first = !distinct.has(row.id);
      distinct.add(row.id);
      if (first && list.date && status === 'performed') row.performed.push(list);
      if (first && list.date && status === 'completed') row.rehearsed.push(list);
      if (!isSelected) continue;
      if (first) row.gigs.push(list);
      const transpose = item.transpose || 0, notes = item.notes || '';
      if (!row.versions.some(v => v.transpose === transpose && v.notes === notes)) {
        row.versions.push({ transpose, notes, list: list.name });
      }
      row.slots++;
      slots++;
      const duration = parseDuration(row.duration);
      if (duration) knownSeconds += duration;
      else unknownLengths++;
    }
    if (isSelected) perGig.push({ list, distinct });
  }
  const rank = { revisit: 0, pending: 1, ready: 2 };
  const byPriority = (a, b) => (rank[a.readiness] ?? 1) - (rank[b.readiness] ?? 1)
    || b.gigs.length - a.gigs.length || a.title.localeCompare(b.title) || a.id - b.id;
  const library = [...rows.values()].sort(byPriority);
  for (const song of library) {
    for (const history of [song.performed, song.rehearsed]) {
      history.sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
    }
  }
  const overlaps = [];
  for (const [index, a] of perGig.entries()) {
    for (const b of perGig.slice(index + 1)) {
      const shared = [...a.distinct].filter(id => b.distinct.has(id)).length;
      overlaps.push({ a: a.list, b: b.list, shared });
    }
  }
  const selected = library.filter(row => row.slots);
  const lengths = selected.map(row => parseDuration(row.duration));
  const practiceSeconds = lengths.reduce((total, seconds) => total + seconds, 0);
  return { library, selected, slots, knownSeconds, unknownLengths, overlaps, practiceSeconds,
    unknownPractice: lengths.filter(seconds => !seconds).length,
    shared: selected.filter(row => row.gigs.length > 1).length };
}
