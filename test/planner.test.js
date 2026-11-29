import test from 'node:test';
import assert from 'node:assert/strict';
import { repertoire } from '../public/js/planner-model.js';
import { applyImport, planImport } from '../planner-import.js';

const songs = [
  { id: 1, title: 'North', artist: 'First', key: 'C', duration: '3:00', readiness: 'ready' },
  { id: 2, title: 'South', artist: 'Second', key: 'F', duration: '', readiness: 'revisit' },
];
const songItem = (song_id, transpose = 0) => ({ kind: 'song', song_id, transpose });
const lists = [
  { id: 1, name: 'Hall', date: '2025-01-01', planner: { status: 'performed' }, items: [songItem(1), { kind: 'break' }, songItem(1)] },
  { id: 2, name: 'Club', date: '2025-02-01', items: [songItem(1, 2), songItem(2)] },
  { id: 3, name: 'Practice', date: '2025-01-02', planner: { kind: 'rehearsal', status: 'completed' }, items: [songItem(2)] },
  { id: 4, name: 'Possible practice', date: '2025-01-03', planner: { kind: 'rehearsal', status: 'proposed' }, items: [songItem(1)] },
];
test('overlap, workload, mixed arrangements and repeat encores use song IDs', () => {
  const stats = repertoire(songs, lists, new Set([1, 2, 3, 4]));
  assert.deepEqual([stats.slots, stats.shared, stats.knownSeconds, stats.unknownLengths], [4, 1, 540, 1]);
  assert.deepEqual(stats.overlaps.map(p => p.shared), [1]);
  assert.deepEqual([stats.practiceSeconds, stats.unknownPractice], [180, 1]);
  assert.deepEqual(stats.selected.map(r => r.id), [2, 1]);
  const chart = stats.selected[1];
  assert.deepEqual(chart.versions.map(v => v.transpose), [0, 2]);
  assert.deepEqual(chart.gigs.map(l => l.id), [1, 2]);
});
test('history requires a dated, explicitly completed event and is independent of selection', () => {
  const noDate = { ...lists[0], id: 5, date: '' };
  const stats = repertoire(songs, [...lists, noDate], new Set());
  assert.equal(stats.slots, 0);
  const chart = stats.library.find(r => r.id === 1);
  assert.deepEqual(chart.performed.map(l => l.id), [1]);
  assert.deepEqual(chart.rehearsed, []);
  assert.deepEqual(stats.library.find(r => r.id === 2).rehearsed.map(l => l.id), [3]);
});

const handoff = {
  catalog: [
    { ref: 'n', title: 'North', artist: 'First', performance_key: 'D', reference_version: 'Live version' },
    { ref: 'w', title: 'West', artist: 'Third', performance_key: 'C# / E' },
  ],
  programmes: [{ name: 'Winter show', date: '2025-12-06', venue: 'Club', playlist: 'https://example.com/playlist',
    playlist_assignment: 'provisional; verify contents', sets: [
      { label: 'Opening', song_refs: ['n', 'w'] }, { label: 'Encores', song_refs: ['n'] },
    ] }],
  rehearsal_plan: [{ date: '2025-12-01', time: '18:00–20:00', status: 'proposed',
    songs: [{ song_ref: 'w', readiness: 'pending' }, { song_ref: 'n', readiness: 'pending' }] }],
};
test('metadata import preserves item order, repeats, key review and provisional playlists', () => {
  const plan = planImport({ handoff }, songs, []);
  assert.deepEqual(plan.songs.map(s => [s.action, s.keyReview]), [['reuse', true], ['create', true]]);
  let created;
  const events = [];
  const counts = applyImport(plan, plan.digest, { insertSong: s => { created = s; return 3; }, insertSetlist: s => events.push(s) });
  assert.deepEqual(counts, { addedSongs: 1, addedSetlists: 2 });
  assert.deepEqual(created, { title: 'West', artist: 'Third', key: '' });
  assert.deepEqual(events[0].items.map(i => i.label || i.song_id), ['Opening', 1, 3, 'Encores', 1]);
  assert.equal(events[0].items[1].transpose, 0);
  assert.match(events[0].items[1].notes, /Live version.*Performance key: D/);
  assert.doesNotMatch(events[0].notes, /https/);
  assert.equal(events[1].options.planner.status, 'proposed');
});
test('ambiguous charts require an explicit match and a stale preview cannot write', () => {
  const ambiguous = [...songs, { ...songs[0], id: 7 }];
  const plan = planImport({ handoff }, ambiguous, []);
  assert.equal(plan.songs[0].action, 'review');
  assert.throws(() => applyImport(plan, plan.digest, {}), /Resolve/);
  const resolved = planImport({ handoff, matches: { n: 7 } }, ambiguous, []);
  assert.equal(resolved.songs[0].id, 7);
  assert.throws(() => applyImport(resolved, plan.digest, {}), /preview changed/);
  assert.throws(() => planImport({ handoff, matches: { n: 99 } }, ambiguous, []), /Invalid chart choice/);
});
test('existing or deselected events create no orphan charts, and broken references are rejected', () => {
  const prior = [{ id: 9, name: 'WINTER SHOW', date: '2025-12-06' }];
  const plan = planImport({ handoff, include: ['gig|winter show|2025-12-06'] }, songs, prior);
  assert.equal(plan.lists[0].existingId, 9);
  assert.deepEqual(plan.songs, []);
  assert.deepEqual(applyImport(plan, plan.digest, {}), { addedSongs: 0, addedSetlists: 0 });
  const invalid = structuredClone(handoff);
  invalid.programmes[0].sets[0].song_refs.push('missing');
  assert.throws(() => planImport({ handoff: invalid }, [], []), /Unknown song reference/);
});

test('possible title aliases are suggested for review without silently merging arrangements', () => {
  const library = [{ ...songs[0], title: 'The North!' }];
  const preview = planImport({ handoff }, library, []);
  assert.equal(preview.songs[0].action, 'review');
  assert.deepEqual(preview.songs[0].candidates, [1]);
  const chosen = planImport({ handoff, matches: { n: 1 } }, library, []);
  assert.equal(chosen.songs[0].action, 'reuse');
});
