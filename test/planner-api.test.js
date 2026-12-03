import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

async function localApi(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'songbook-planner-'));
  const portProbe = net.createServer();
  portProbe.listen(0, '127.0.0.1');
  await once(portProbe, 'listening');
  const { port } = portProbe.address();
  await new Promise(resolve => portProbe.close(resolve));
  const server = spawn(process.execPath, [fileURLToPath(new URL('../server.js', import.meta.url))], {
    env: { ...process.env, SONGBOOK_DB: path.join(dir, 'test.db'), HOST: '127.0.0.1', PORT: String(port), SONGBOOK_PASSWORD: '', SONGBOOK_FIRST_BAND: 'test:Test band' },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const exited = once(server, 'exit');
  t.after(async () => {
    if (server.exitCode === null) server.kill('SIGTERM');
    await exited;
    await rm(dir, { recursive: true, force: true });
  });
  await Promise.race([once(server.stdout, 'data'), exited.then(() => { throw Error('Songbook exited before starting'); })]);
  return async (method, endpoint, body, { member, status = 200 } = {}) => {
    const headers = { 'Content-Type': 'application/json' };
    if (member) headers.Cookie = `sb_m_test=${member}`;
    const res = await fetch(`http://127.0.0.1:${port}/test/api/${endpoint}`, { method, headers, body: JSON.stringify(body) });
    const json = await res.json();
    assert.equal(res.status, status, JSON.stringify(json));
    return json;
  };
}

test('staged import preserves existing sheets and notes and can safely be retried', async t => {
  const api = await localApi(t);
  const member = await api('POST', 'members', { name: 'Keys' });
  const song = await api('POST', 'songs', { title: 'First Light', artist: 'Trio', key: 'F', body: '[Intro]', layout: { columns: 2 } });
  await api('PUT', `songs/${song.id}/mynote`, { body: 'My cue' }, { member: member.id });
  const handoff = {
    catalog: [{ ref: 'a', title: 'First Light', artist: 'Trio', performance_key: 'G' },
      { ref: 'b', title: 'Last Light', artist: 'Quartet', performance_key: 'Em' }],
    programmes: [{ name: 'Show', date: '2025-01-03', sets: [{ label: 'Encore', song_refs: ['a', 'b', 'a'] }] }],
    rehearsal_plan: [],
  };
  const input = { handoff };
  const first = await api('POST', 'planner/import/preview', input);
  const before = await api('GET', 'backup');
  await api('PUT', `songs/${song.id}`, { key: 'A' });
  await api('POST', 'planner/import/apply', { ...input, digest: first.digest }, { status: 409 });
  assert.equal((await api('GET', 'songs')).length, before.songs.length);
  assert.deepEqual(await api('GET', 'setlists'), []);
  const current = await api('POST', 'planner/import/preview', input);
  assert.deepEqual(await api('POST', 'planner/import/apply', { ...input, digest: current.digest }), { addedSongs: 1, addedSetlists: 1 });
  const next = await api('POST', 'planner/import/preview', input);
  assert.deepEqual(await api('POST', 'planner/import/apply', { ...input, digest: next.digest }), { addedSongs: 0, addedSetlists: 0 });
  const chart = await api('GET', `songs/${song.id}`, undefined, { member: member.id });
  assert.deepEqual([chart.body, chart.key, chart.layout, chart.my_note], ['[Intro]', 'A', { columns: 2 }, 'My cue']);
  const [list] = await api('GET', 'setlists');
  assert.equal(list.song_count, 3);
  assert.deepEqual((await api('GET', `setlists/${list.id}`)).items.map(i => i.transpose), [0, 0, 0, 0]);
  const planner = await api('GET', 'planner');
  assert.doesNotMatch(JSON.stringify(planner), /My cue|\[Intro\]/);
});

test('availability, readiness and history survive other members editing and backup restoration', async t => {
  const api = await localApi(t);
  const a = await api('POST', 'members', { name: 'Bass' }), b = await api('POST', 'members', { name: 'Drums' });
  const song = await api('POST', 'songs', { title: 'Morning', body: 'Music', layout: { columns: 1 } });
  await api('PUT', `planner/songs/${song.id}/readiness`, { readiness: 'ready' });
  const editor = await api('PUT', `songs/${song.id}`, { layout: { columns: 2 }, body: 'Music revised' });
  assert.deepEqual(editor.layout, { columns: 2, planner: { readiness: 'ready' } });
  const data = { name: 'Thursday practice', date: '2025-03-06', start: '17:00', end: '18:00', items: [{ song_id: song.id }], requestId: 'a-retryable-rehearsal-id' };
  const { id } = await api('POST', 'planner/rehearsals', data);
  assert.deepEqual(await api('POST', 'planner/rehearsals', data), { id });
  const vote = `planner/rehearsals/${id}/availability`, oldSlot = '2025-03-06|17:00|18:00';
  await api('PUT', vote, { vote: 'yes', expectedSlot: oldSlot }, { status: 400 });
  await Promise.all([api('PUT', vote, { vote: 'yes', expectedSlot: oldSlot }, { member: a.id }),
    api('PUT', vote, { vote: 'maybe', expectedSlot: oldSlot }, { member: b.id })]);
  await api('PUT', `setlists/${id}`, { options: { cover: false, planner: { votes: {} } } });
  let sl = await api('GET', `setlists/${id}`);
  assert.deepEqual(sl.options.planner.votes, { [a.id]: 'yes', [b.id]: 'maybe' });
  assert.equal(sl.options.cover, false);
  await api('PUT', `planner/setlists/${id}/status`, { status: 'confirmed' });
  const newTime = { date: data.date, start: '19:00', end: '20:00', expectedSlot: oldSlot };
  await api('PUT', `planner/rehearsals/${id}/slot`, newTime);
  await api('PUT', vote, { vote: 'no', expectedSlot: oldSlot }, { member: a.id, status: 409 });
  sl = await api('GET', `setlists/${id}`);
  assert.deepEqual([sl.options.planner.status, sl.options.planner.votes], ['proposed', {}]);
  await api('PUT', `planner/setlists/${id}/status`, { status: 'completed' });
  await api('PUT', `setlists/${id}`, { date: '2025-03-07', expectedDate: '2025-03-01' }, { status: 409 });
  await api('PUT', vote, { vote: 'yes', expectedSlot: '2025-03-06|19:00|20:00' }, { member: a.id, status: 400 });
  const backup = await api('GET', 'backup');
  await api('POST', 'restore', backup);
  const restored = await api('GET', 'planner');
  assert.equal(restored.songs.find(s => s.id === song.id).readiness, 'ready');
  assert.equal(restored.setlists.find(l => l.id === id).planner.status, 'completed');
});

test('a coordinator can enter chat replies, and musicians can edit the same cells themselves', async t => {
  const api = await localApi(t);
  const organizer = await api('POST', 'members', { name: 'Organizer' });
  const bass = await api('POST', 'members', { name: 'Bass' });
  const drums = await api('POST', 'members', { name: 'Drums' });
  const { id } = await api('POST', 'planner/rehearsals', {
    name: 'Band practice', date: '2027-03-09', items: [], requestId: 'group-availability-test',
  });
  const endpoint = `planner/rehearsals/${id}/availability`;
  const slot = '2027-03-09||';
  const reply = (memberId, vote, expectedVote, options = {}) => api('PUT', endpoint,
    { memberId, vote, expectedVote, expectedSlot: slot }, options);
  const device = { member: organizer.id };
  await Promise.all([reply(bass.id, 'yes', '', device), reply(drums.id, 'no', '', device)]);
  assert.equal((await api('GET', 'members', undefined, device)).me.id, organizer.id);
  assert.deepEqual((await api('GET', `setlists/${id}`)).options.planner.votes, { [bass.id]: 'yes', [drums.id]: 'no' });

  // A player's own legacy client writes to the same cell. A stale group-chat entry cannot overwrite it.
  await api('PUT', endpoint, { vote: 'maybe', expectedSlot: slot }, { member: bass.id });
  await reply(bass.id, 'no', 'yes', { ...device, status: 409 });
  const retry = await reply(bass.id, 'maybe', 'yes', device);
  assert.deepEqual(retry.planner.votes, { [bass.id]: 'maybe', [drums.id]: 'no' });
  assert.deepEqual((await reply(drums.id, '', 'no')).planner.votes, { [bass.id]: 'maybe' });
  await reply(9999, 'yes', '', { ...device, status: 400 });
  await reply(null, 'yes', '', { ...device, status: 400 });
  await reply(bass.id, 'sometimes', 'maybe', { ...device, status: 400 });

  await api('PUT', `planner/rehearsals/${id}/slot`, { date: '2027-03-10', expectedSlot: slot });
  await reply(bass.id, 'yes', '', { ...device, status: 409 });
  await api('PUT', `planner/setlists/${id}/status`, { status: 'completed' });
  await api('PUT', endpoint, { memberId: bass.id, vote: 'yes', expectedSlot: '2027-03-10||' }, { ...device, status: 400 });
  assert.deepEqual((await api('GET', `setlists/${id}`)).options.planner.votes, {});
});
