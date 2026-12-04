import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isChord, isChordLine, transposeChord, transposeChordLine, parseSong, splitInline,
  targetKey, transposeSource, insertChordAt, cleanSource, stripMarks, headerParts, memberNote, noteIsFor,
} from '../public/js/chords.js';

test('chord recognition', () => {
  for (const c of ['G', 'Am', 'F#m7b5', 'Cmaj7', 'Dsus4', 'G/B', 'C(add9)', 'Bb', 'E7#9', 'Asus2', 'Ebm', 'D/F#', 'C6', 'Gm7']) {
    assert.ok(isChord(c), c);
  }
  for (const w of ['Bad', 'And', 'Be', 'Do', 'I', 'Dad', 'Can']) assert.ok(!isChord(w), w);
});

test('chord line detection', () => {
  assert.ok(isChordLine('G              G7       C        G'));
  assert.ok(isChordLine('| G   D/F# | Em   C | x2'));
  assert.ok(isChordLine('Intro: G  C  D'));
  assert.ok(isChordLine('  (Am)   N.C.'));
  assert.ok(!isChordLine('Amazing grace, how sweet the sound'));
  assert.ok(!isChordLine('A day in the life'));
  assert.ok(!isChordLine('Am I wrong'));
});

test('transpose keeps columns', () => {
  assert.equal(transposeChord('F#m7b5/C#', 2, false), 'G#m7b5/D#');
  assert.equal(transposeChord('G', 3, true), 'Bb');
  assert.equal(transposeChordLine('G    C    D', 2, false), 'A    D    E');
  assert.equal(transposeChordLine('G C', 1, false), 'G# C#');
  assert.equal(transposeChordLine('| G  N.C. |', 2, false), '| A  N.C. |');
});

test('target key picks flats', () => {
  assert.deepEqual(targetKey('G', '', 3), { key: 'Bb', flats: true });
  assert.deepEqual(targetKey('Em', '', 1), { key: 'Fm', flats: true });
  assert.deepEqual(targetKey('C', '', 2), { key: 'D', flats: false });
  assert.equal(targetKey('', 'Bb   F\nla la', 0).flats, true);
});

test('inline chords split', () => {
  assert.deepEqual(splitInline('[G]Hello [C]world'), { chords: 'G     C', lyric: 'Hello world', marks: [] });
  assert.deepEqual(splitInline('[Am][G]Hey'), { chords: 'Am G', lyric: '   Hey', marks: [] });
});

test('parse sections and pairs', () => {
  const { sections } = parseSong('[Verse 1]\nG     C\nHello there\nplain line\n\n[Chorus]\n[D]Sing');
  assert.equal(sections.length, 2);
  assert.equal(sections[0].label, 'Verse 1');
  assert.deepEqual(sections[0].units.map((u) => u.kind), ['pair', 'lyric']);
  assert.equal(sections[0].units[0].line, 1);
  assert.equal(sections[1].units[0].kind, 'pair');
});

test('transpose source + insert chord', () => {
  assert.equal(transposeSource('[Verse]\nG   C\nla la\n[D]x', 2, false), '[Verse]\nA   D\nla la\n[E]x');
  assert.equal(insertChordAt('hello world', 0, 6, 'G').text, '      G\nhello world');
  assert.equal(insertChordAt('C\nhello world', 1, 6, 'G').text, 'C     G\nhello world');
});

test('UG raw markup stripped', () => {
  assert.equal(cleanSource('[ch]G[/ch]   [ch]C[/ch]'), 'G   C');
});

test('highlight marks are zero-width', () => {
  const r = stripMarks('Hey ==sha la la== ++NB++');
  assert.equal(r.text, 'Hey sha la la NB');
  assert.deepEqual(r.marks, [{ s: 4, e: 13, type: 'hl', owner: null }, { s: 14, e: 16, type: 'cue', owner: null }]);
  const { sections } = parseSong('G       C\n==Sha la la la==\n++D   A++');
  const [pair, ch] = sections[0].units;
  assert.equal(pair.lyric, 'Sha la la la');
  assert.deepEqual(pair.lyricMarks, [{ s: 0, e: 12, type: 'hl', owner: null }]);
  assert.equal(ch.kind, 'chords');
  assert.deepEqual(ch.chordMarks, [{ s: 0, e: 5, type: 'cue', owner: null }]);
  assert.equal(transposeSource('++D   A++', 2, false), '++E   B++');
  assert.deepEqual(splitInline('[G]==Hey== you'), { chords: 'G', lyric: 'Hey you', marks: [{ s: 0, e: 3, type: 'hl', owner: null }] });
});

test('highlight marks with an owner', () => {
  const r = stripMarks('Hey ==@Meelis sha la la== ++@Andoni NB++ ~~gone~~');
  assert.equal(r.text, 'Hey sha la la NB gone');
  assert.deepEqual(r.marks, [
    { s: 4, e: 13, type: 'hl', owner: 'Meelis' },
    { s: 14, e: 16, type: 'cue', owner: 'Andoni' },
    { s: 17, e: 21, type: 'del', owner: null },
  ]);
  // the owner tag is zero-width: chords above stay aligned with the plain lyric
  const { sections } = parseSong('G   C\n==@Meelis Sha la==\n++@Meelis D   A++');
  const [pair, ch] = sections[0].units;
  assert.equal(pair.lyric, 'Sha la');
  assert.deepEqual(pair.lyricMarks, [{ s: 0, e: 6, type: 'hl', owner: 'Meelis' }]);
  assert.equal(ch.chords, 'D   A');
  assert.deepEqual(ch.chordMarks, [{ s: 0, e: 5, type: 'cue', owner: 'Meelis' }]);
  // transposing keeps the owner on whole-line chord highlights
  assert.equal(transposeSource('++@Meelis D   A++', 2, false), '++@Meelis E   B++');
  assert.deepEqual(splitInline('[G]==@Meelis Hey== you').marks, [{ s: 0, e: 3, type: 'hl', owner: 'Meelis' }]);
  // "@" in normal lyrics is untouched; only directly after an opening marker is it an owner
  assert.equal(stripMarks('mail me @ home').text, 'mail me @ home');
});

test('header with note or chords', () => {
  assert.deepEqual(headerParts('[Intro] BASS LINE INTRO!'), { label: 'Intro', note: 'BASS LINE INTRO!', chords: '' });
  assert.deepEqual(headerParts('[Intro] | A - - - | E |'), { label: 'Intro', note: '', chords: '| A - - - | E |' });
  assert.equal(headerParts('CHORUS:').label, 'CHORUS');
  assert.equal(headerParts('Verse 2').label, 'Verse 2');
  assert.equal(headerParts('Bridge over troubled water'), null);
  assert.equal(transposeSource('[Intro] | A  E |', 2, false), '[Intro] | B  F# |');
  const { sections } = parseSong('[Intro] G  C\nla');
  assert.equal(sections[0].label, 'Intro');
  assert.equal(sections[0].units[0].kind, 'chords');
});

test('member notes', () => {
  assert.deepEqual(memberNote('{Meelis: bass enters with the riff}'), { who: 'Meelis', text: 'bass enters with the riff' });
  assert.deepEqual(memberNote('  {Andoni Moñux: count in!}'), { who: 'Andoni Moñux', text: 'count in!' });
  for (const d of ['{c: comment}', '{title: Song}', '{key: G}', '{soc}', '{start_of_chorus: X}', '{x_custom: y}', '{Meelis}']) {
    assert.equal(memberNote(d), null, d);
  }
  assert.ok(noteIsFor('Meelis', 'Meelis Pihlap'));
  assert.ok(noteIsFor('andoni', 'Andoni Moñux'));
  assert.ok(noteIsFor('Monux', 'Moñux'));
  assert.ok(!noteIsFor('Andrea', 'Andoni'));
  // a note line between a chord line and its lyric must not be paired as a lyric
  const { sections } = parseSong('G     C\n{Meelis: octave up}\nla la');
  assert.deepEqual(sections[0].units.map((u) => u.kind), ['chords', 'mnote', 'lyric']);
  assert.equal(transposeSource('{Meelis: play G here}', 2, false), '{Meelis: play G here}');
});

test('bass note alone (/D): only the bass moves', () => {
  for (const c of ['/D', '/F#', '/Bb', '(/E)']) assert.ok(isChordLine(c), c);
  assert.ok(isChord('/D') && isChord('/F#') && isChord('/Bb'));
  for (const w of ['/', '//', '/Dad', '/d', 'D/']) assert.ok(!isChord(w), w);
  assert.ok(isChordLine('G    /F#   Em   /D'));
  assert.ok(isChordLine('| C  /B  | Am  /G |'));
  assert.ok(!isChordLine('and/or we go'));
  // transposes like any other chord, keeping columns
  assert.equal(transposeChordLine('G    /F#   Em   /D', 2, false), 'A    /G#   F#m  /E');
  assert.equal(transposeChord('/Bb', 2, true), '/C');
  // inline ChordPro
  assert.deepEqual(splitInline('[G]Here comes the [/F#]sun').chords.trim().split(/\s+/), ['G', '/F#']);
  assert.equal(transposeSource('[C]la [/B]la', 2, false), '[D]la [/C#]la');
  // a leading bass-only chord doesn't decide the key: this sheet is in F, so it keeps flats
  assert.equal(targetKey('', '/F#\nF   /E   Dm', 0).flats, true);
});