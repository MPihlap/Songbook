import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyImport, planImport } from '../planner-import.js';
import { convertRepertoireCsv } from '../public/js/repertoire-csv.js';

const example = fileURLToPath(new URL('../public/examples/repertoire.csv', import.meta.url));
const expected = new URL('../public/examples/repertoire.json', import.meta.url);
const cli = fileURLToPath(new URL('../tools/convert-repertoire.mjs', import.meta.url));

test('the published CSV and JSON import the same gig, encore and rehearsal', async () => {
  const csv = await readFile(example, 'utf8');
  const handoff = convertRepertoireCsv('\uFEFF' + csv.replace(/\n/g, '\r\n'));
  assert.deepEqual(handoff, JSON.parse(await readFile(expected, 'utf8')));
  const plan = planImport({ handoff }, [], []);
  const charts = [], lists = [];
  assert.deepEqual(applyImport(plan, plan.digest, { insertSong: s => charts.push(s), insertSetlist: l => lists.push(l) }),
    { addedSongs: 2, addedSetlists: 2 });
  assert.equal(charts[0].title, 'North, Again');
  assert.deepEqual(lists[0].items.map(i => i.label || i.song_id), ['Set 1', 1, 2, 'Encore', 1]);
  assert.equal(lists[1].options.planner.start, '18:00');
  assert.match(lists[1].items[0].notes, /revisit/);
});

test('CSV retains distinct arrangements, escaped quotes, line breaks and empty rehearsal slots', () => {
  const csv = [
    'type,date,name,set,title,artist,ref,key,version',
    'gig,2027-03-13,Show,First,"A ""Blue"" Song",Three,acoustic,Bb,"Acoustic\nversion"',
    'gig,2027-03-13,Show,Encore,"A ""Blue"" Song",Three,electric,C,Electric',
    'rehearsal,2027-03-09,,,,,,,',
  ].join('\n');
  const data = convertRepertoireCsv(csv);
  assert.deepEqual(data.catalog.map(s => [s.title, s.performance_key, s.reference_version]), [
    ['A "Blue" Song', 'Bb', 'Acoustic\nversion'], ['A "Blue" Song', 'C', 'Electric'],
  ]);
  assert.deepEqual(data.rehearsal_plan[0].songs, []);
  assert.doesNotThrow(() => planImport({ handoff: data }, [], []));
});

test('malformed rows and conflicting metadata produce an actionable conversion error', () => {
  const header = 'type,date,name,set,title,key,start,end\n';
  assert.throws(() => convertRepertoireCsv('date,title\n'), /column "type"/);
  assert.throws(() => convertRepertoireCsv(header), /no events/);
  assert.throws(() => convertRepertoireCsv(header + 'gig,2027-03-13,Show,One,"unclosed'), /quoted field.*2/);
  assert.throws(() => convertRepertoireCsv(header + 'gig,2027-03-13,Show,One,First,G,,,extra'), /Too many columns.*2/);
  assert.throws(() => convertRepertoireCsv(header + 'rehearsal,2027-03-13,,,First,,18:00,'), /both start and end/);
  assert.throws(() => convertRepertoireCsv(header + 'gig,2027-03-13,Show,One,First,G\ngig,2027-03-13,Show,Two,First,A'), /Conflicting performance_key.*3/);
});

test('the offline command writes the example and preserves its output when validation fails', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'songbook-csv-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const output = join(dir, 'handoff.json'), badInput = join(dir, 'bad.csv');
  const run = input => spawnSync(process.execPath, [cli, input, output], { encoding: 'utf8' });
  assert.equal(run(example).status, 0);
  const original = await readFile(expected, 'utf8');
  assert.equal(await readFile(output, 'utf8'), original);
  await writeFile(badInput, 'type,date,title\nrehearsal,2027-02-30,Song\n');
  const failure = run(badInput);
  assert.notEqual(failure.status, 0);
  assert.match(failure.stderr, /Invalid rehearsal date/);
  assert.equal(await readFile(output, 'utf8'), original);
});
