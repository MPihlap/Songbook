// Chord recognition, chord-line detection and transposition. Pure functions (no DOM).

const SHARPS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLATS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const NOTE_INDEX = {
  C: 0, 'B#': 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, Fb: 4, 'E#': 5, F: 5,
  'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11, Cb: 11,
};
const NOTE = '[A-G](?:#|b)?';
const SUFFIX = '(?:maj|Maj|min|dim|aug|sus|add|alt|no|m|M|\\+|-|°|ø|Δ|\\d+|[b#](?=\\d)|\\(|\\)|,)*';
// A full chord (G, Am7, D/F#) or a bass note alone (/F#: same chord, only the bass moves).
const CHORD_RE = new RegExp(`^(?:${NOTE}${SUFFIX}(?:\\/${NOTE})?|\\/${NOTE})$`);
const NOTE_G = new RegExp(NOTE, 'g');
const SYMBOL_RE = /^(?:\|\|?|\|:|:\|\|?|-+|\/+|%|\.+|x\d+|\d+x|\(x?\d+x?\)|N\.?C\.?|\*+|>|<|~|\(|\)|\[|\]|\d+\/\d+)$/i;
/** "Intro:" / "Verse 1:" / "Solo -" style prefix allowed in front of a chord line. */
export const LABEL_PREFIX = /^\s*[A-Za-z][A-Za-z0-9 '\-]{0,24}:/;

export function isChord(tok) {
  return CHORD_RE.test(tok);
}

/** 'chord' | 'sym' | 'word' */
export function classify(tok) {
  const t = tok.replace(/^\|+|\|+$/g, '');
  if (!t) return 'sym';
  if (isChord(t)) return 'chord';
  if (SYMBOL_RE.test(t)) return 'sym';
  const inner = t.replace(/^[([]+|[)\],*]+$/g, '');
  if (inner && isChord(inner)) return 'chord';
  return 'word';
}

export function isChordLine(line) {
  if (!line || !line.trim()) return false;
  let s = line;
  const m = s.match(LABEL_PREFIX);
  if (m) s = s.slice(m[0].length);
  const toks = s.trim().split(/\s+/).filter(Boolean);
  let chords = 0;
  for (const t of toks) {
    const c = classify(t);
    if (c === 'chord') chords++;
    else if (c !== 'sym') return false;
  }
  return chords > 0;
}

export function transposeNote(note, n, flats) {
  const i = NOTE_INDEX[note];
  if (i == null) return note;
  return (flats ? FLATS : SHARPS)[(((i + n) % 12) + 12) % 12];
}

export function transposeChord(chord, n, flats) {
  if (!n) return chord;
  return chord.replace(NOTE_G, (m) => transposeNote(m, n, flats));
}

/** Rebuild a line from tokens at their preferred columns, pushing right on collision. */
export function placeTokens(tokens) {
  let out = '';
  for (const t of tokens) {
    if (out.length && out.length >= t.col) out += ' ';
    else out = out.padEnd(t.col);
    out += t.text;
  }
  return out;
}

export function lineTokens(line) {
  return [...line.matchAll(/\S+/g)].map((m) => ({ col: m.index, text: m[0] }));
}

/** Transpose a chord line while keeping chords at their columns. */
export function transposeChordLine(line, n, flats) {
  if (!n) return line;
  const toks = lineTokens(line).map((t) => ({
    col: t.col,
    text: classify(t.text) === 'chord' ? transposeChord(t.text, n, flats) : t.text,
  }));
  return placeTokens(toks);
}

const FLAT_KEYS = new Set(['F', 'Bb', 'Eb', 'Ab', 'Db', 'Gb', 'Cb', 'Dm', 'Gm', 'Cm', 'Fm', 'Bbm', 'Ebm']);
const KEY_RE = /^([A-G](?:#|b)?)(m(?!aj))?/;

/** Pick sharps/flats for the key a song ends up in after transposing by n. */
export function targetKey(key, body, n = 0) {
  let k = (key || '').trim();
  if (!k) k = firstChord(body) || '';
  const m = k.match(KEY_RE);
  if (!m) {
    // No usable key: keep the accidental style the sheet already uses.
    const flats = countAccidentals(body);
    return { key: '', flats: flats.b > flats.s };
  }
  const idx = (((NOTE_INDEX[m[1]] + n) % 12) + 12) % 12;
  const minor = !!m[2];
  const flats = FLAT_KEYS.has(FLATS[idx] + (minor ? 'm' : ''));
  const shown = (key || '').trim() ? transposeChord(key.trim(), n, flats) : '';
  return { key: shown, flats };
}

function firstChord(body = '') {
  for (const line of body.split('\n')) {
    // a bass note alone (/F#) says nothing about the key: skip it
    const inline = [...line.matchAll(/\[([^\]\s]+)\]/g)].find((m) => isChord(m[1]) && !m[1].startsWith('/'));
    if (inline) return inline[1];
    if (isChordLine(line)) {
      const t = lineTokens(line).find((x) => classify(x.text) === 'chord' && !/^[([|]*\//.test(x.text));
      if (t) return t.text.replace(/^[([|]+/, '');
    }
  }
  return null;
}

function countAccidentals(body = '') {
  let s = 0, b = 0;
  for (const line of body.split('\n')) {
    if (!isChordLine(line)) continue;
    for (const t of lineTokens(line)) {
      if (classify(t.text) !== 'chord') continue;
      for (const m of t.text.matchAll(NOTE_G)) {
        if (m[0].endsWith('#')) s++;
        else if (m[0].endsWith('b')) b++;
      }
    }
  }
  return { s, b };
}

// ---------- sheet source format ----------

// ---------- highlight marks: ==harmony== ++cue++ ~~not sung~~ (zero-width for alignment) ----------
// An owner can follow the opening marker: ==@Meelis Sha la la== belongs to Meelis (shown per the Notes view).
const MARK_RE = /==|\+\+|~~/g;
const MARK_TYPES = { '==': 'hl', '++': 'cue', '~~': 'del' };
export const MARK_TOKENS = MARK_TYPES;
export const MARK_OWNER_RE = /^@([^\s=+~@]+) ?/;

/** Opening/closing a mark at plain-text position `pos`. `open[type]` = { pos, owner } while open. */
function toggleMark(open, marks, type, pos, owner = null) {
  if (open[type]) {
    if (pos > open[type].pos) marks.push({ s: open[type].pos, e: pos, type, owner: open[type].owner });
    open[type] = null;
  } else open[type] = { pos, owner };
}
function closeMarks(open, marks, pos) {
  for (const t of Object.keys(open)) if (open[t] && pos > open[t].pos) marks.push({ s: open[t].pos, e: pos, type: t, owner: open[t].owner });
}
/** After an opening marker at raw index `at`: an `@Owner ` tag? -> { owner, len } */
function readOwner(line, at, isOpening) {
  if (!isOpening) return { owner: null, len: 0 };
  const m = line.slice(at).match(MARK_OWNER_RE);
  return m ? { owner: m[1], len: m[0].length } : { owner: null, len: 0 };
}

/** Remove mark tokens. Returns plain text, marks [{s,e,type,owner}] in plain columns, and map plain->raw index. */
export function stripMarks(line) {
  let text = '';
  const marks = [], open = {}, map = [];
  let last = 0;
  for (const m of line.matchAll(MARK_RE)) {
    if (m.index < last) continue;
    for (let k = last; k < m.index; k++) map.push(k);
    text += line.slice(last, m.index);
    last = m.index + 2;
    const type = MARK_TYPES[m[0]];
    const { owner, len } = readOwner(line, last, !open[type]);
    last += len;
    toggleMark(open, marks, type, text.length, owner);
  }
  for (let k = last; k < line.length; k++) map.push(k);
  text += line.slice(last);
  closeMarks(open, marks, text.length);
  return { text, marks, map };
}

/** If one mark covers every non-space char of `text`, return it (whole-line highlight). */
function wholeLineMark(text, marks) {
  if (!marks.length) return null;
  const first = text.search(/\S/), lastCh = text.trimEnd().length;
  return marks.find((k) => k.s <= first && k.e >= lastCh) || null;
}

export const HEADER_RE = /^\s*\[([^[\]]+)\]\s*$/;
const LABEL_LINE_RE = /^(intro|verse|pre[- ]?chorus|chorus|bridge|outro|solo|interlude|instrumental|refrain|hook|tag|coda|ending|break|riff|middle 8)\b[^:]{0,20}:$/i;
export const DIRECTIVE_RE = /^\s*\{([^:{}]+?)(?::\s*(.*?))?\}\s*$/;

// Real ChordPro directives; any other `{Name: text}` line is a band member's note.
const KNOWN_DIRECTIVES = new Set(('c comment ci comment_italic cb comment_box soc start_of_chorus eoc end_of_chorus sov start_of_verse '
  + 'eov end_of_verse sob start_of_bridge eob end_of_bridge sot start_of_tab eot end_of_tab sog start_of_grid eog end_of_grid '
  + 'title t subtitle st artist composer lyricist arranger album year key capo tempo time duration copyright meta sortartist '
  + 'new_page np new_physical_page npp column_break colb columns col define chord textfont textsize textcolour textcolor '
  + 'chordfont chordsize chordcolour chordcolor titles grid g no_grid ng highlight image tag').split(' '));

/** `{Meelis: bass enters here}` -> { who: 'Meelis', text: 'bass enters here' }, else null. */
export function memberNote(line) {
  const d = line.match(DIRECTIVE_RE);
  if (!d || d[2] === undefined) return null;
  const who = d[1].trim();
  const key = who.toLowerCase();
  if (KNOWN_DIRECTIVES.has(key) || /^(x_|start_of|end_of)/.test(key)) return null;
  return { who, text: d[2] };
}

const foldName = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
/** Does a note tag ("Meelis") belong to a member name ("Meelis" or "Meelis Pihlap")? */
export function noteIsFor(tag, memberName) {
  const t = foldName(tag), m = foldName(memberName);
  return !!t && !!m && (t === m || t === m.split(/\s+/)[0]);
}
const INLINE_RE = /\[([^[\]\s]+)\]/g;

/** Strip Ultimate Guitar's raw [ch]..[/ch] / [tab]..[/tab] markup and normalise whitespace. */
export function cleanSource(text) {
  return String(text || '')
    .replace(/\r\n?/g, '\n')
    .replace(/\[\/?(?:ch|tab)\]/g, '')
    .replace(/\t/g, '    ')
    .replace(/\u00a0/g, ' ')
    .replace(/[\u200b-\u200d\ufeff]/g, '');
}

const BARE_LABEL_RE = /^(intro|outro|verse|pre[- ]?chorus|chorus|bridge|solo|interlude|instrumental|refrain|hook|coda|ending|link|riff|middle 8)(\s*\d+)?(\s*\(?x\d+\)?)?$/i;
const LEAD_LABEL_RE = /^\s*\[([^[\]]+)\]\s*(.*)$/;

/** Section header parts: { label, note, chords } or null. "[Intro] BASS IN" -> label Intro, note "BASS IN". */
export function headerParts(line) {
  const m = line.match(LEAD_LABEL_RE);
  if (m && !isChord(m[1].trim())) {
    const rest = m[2].trim();
    if (!rest) return { label: m[1].trim(), note: '', chords: '' };
    if (/\[[^[\]\s]+\]/.test(rest)) return null; // inline chords follow: treat line as lyrics
    if (isChordLine(rest)) return { label: m[1].trim(), note: '', chords: rest };
    return { label: m[1].trim(), note: rest, chords: '' };
  }
  const t = line.trim();
  if (LABEL_LINE_RE.test(t) || BARE_LABEL_RE.test(t)) return { label: t.replace(/:$/, ''), note: '', chords: '' };
  return null;
}

export function headerLabel(line) {
  const p = headerParts(line);
  return p ? [p.label, p.note].filter(Boolean).join(' ') : null;
}

export function hasInlineChords(line) {
  if (HEADER_RE.test(line)) return false;
  const ms = [...line.matchAll(INLINE_RE)];
  return ms.length > 0 && ms.every((m) => isChord(m[1]));
}

/** "[G]Hello [C]world" -> { chords: "G     C", lyric: "Hello world", marks: [] } */
export function splitInline(line) {
  let lyric = '';
  const toks = [], marks = [], open = {};
  let last = 0;
  for (const m of line.matchAll(/\[([^[\]\s]+)\]|==|\+\+|~~/g)) {
    lyric += line.slice(last, m.index);
    last = m.index + m[0].length;
    if (m[1] === undefined) {
      const type = MARK_TYPES[m[0]];
      const { owner, len } = readOwner(line, last, !open[type]);
      last += len;
      toggleMark(open, marks, type, lyric.length, owner);
      continue;
    }
    if (!isChord(m[1])) { lyric += m[0]; continue; }
    const prev = toks[toks.length - 1];
    const minCol = prev ? prev.col + prev.text.length + 1 : 0;
    if (lyric.length < minCol) lyric = lyric.padEnd(minCol);
    toks.push({ col: lyric.length, text: m[1] });
  }
  lyric += line.slice(last);
  lyric = lyric.replace(/\s+$/, '');
  closeMarks(open, marks, lyric.length);
  return { chords: placeTokens(toks), lyric, marks };
}

/**
 * Parse a sheet into sections of display units.
 * Unit kinds: pair (chords over lyric), chords, lyric, comment. `line` = source line index.
 */
export function parseSong(body, { transpose = 0, flats = false } = {}) {
  const lines = cleanSource(body).split('\n');
  const sections = [];
  let cur = null;
  const open = (label = null, note = '') => { cur = { label, note, units: [] }; sections.push(cur); };
  const add = (u) => { if (!cur) open(); cur.units.push(u); };
  const tr = (l) => transposeChordLine(l, transpose, flats);
  // transposed chord line + its marks (a whole-line mark survives transposition, partial ones keep columns)
  const trM = (text, marks) => {
    const out = tr(text);
    const whole = wholeLineMark(text, marks);
    return { chords: out, chordMarks: whole ? [{ s: 0, e: out.length, type: whole.type, owner: whole.owner }] : marks };
  };

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i].replace(/\s+$/, '');
    const { text: raw, marks } = stripMarks(rawLine);
    if (!raw.trim()) {
      if (cur && cur.units.length) cur = null;
      continue;
    }
    const mn = memberNote(raw);
    if (mn) { add({ kind: 'mnote', who: mn.who, text: mn.text, line: i }); continue; }
    const d = raw.match(DIRECTIVE_RE);
    if (d) {
      const name = d[1].trim().toLowerCase();
      if (['c', 'comment', 'ci', 'comment_italic', 'cb', 'comment_box'].includes(name)) add({ kind: 'comment', text: d[2] || '', line: i });
      else if (name === 'soc' || name === 'start_of_chorus') open(d[2] || 'Chorus');
      else if (name === 'sov' || name === 'start_of_verse') open(d[2] || 'Verse');
      else if (name === 'sob' || name === 'start_of_bridge') open(d[2] || 'Bridge');
      else if (name.startsWith('eo') || name.startsWith('end_of')) cur = null;
      continue;
    }
    const hp = headerParts(raw);
    if (hp) {
      open(hp.label, hp.note);
      if (hp.chords) add({ kind: 'chords', chords: tr(hp.chords), chordMarks: [], line: i });
      continue;
    }

    if (hasInlineChords(raw)) {
      const { chords, lyric, marks: lyricMarks } = splitInline(rawLine);
      if (lyric.trim()) add({ kind: 'pair', chords: tr(chords), chordMarks: [], lyric, lyricMarks, line: i });
      else add({ kind: 'chords', chords: tr(chords), chordMarks: [], line: i });
      continue;
    }
    if (isChordLine(raw)) {
      const nextRaw = lines[i + 1];
      const next = nextRaw != null ? stripMarks(nextRaw.replace(/\s+$/, '')) : null;
      const nt = next?.text;
      if (nt && nt.trim() && !isChordLine(nt) && !headerLabel(nt) && !DIRECTIVE_RE.test(nt) && !hasInlineChords(nt)) {
        add({ kind: 'pair', ...trM(raw, marks), lyric: nt, lyricMarks: next.marks, line: i });
        i++;
      } else {
        add({ kind: 'chords', ...trM(raw, marks), line: i });
      }
      continue;
    }
    add({ kind: 'lyric', text: raw, marks, line: i });
  }
  return { sections: sections.filter((s) => s.units.length || s.label) };
}

/** Transpose the source text itself (chord lines and inline chords). */
export function transposeSource(body, n, flats) {
  return cleanSource(body).split('\n').map((line) => {
    const { text, marks } = stripMarks(line);
    if (DIRECTIVE_RE.test(text)) return line;
    const hp = headerParts(text);
    if (hp) {
      if (!hp.chords) return line;
      const m = text.match(/^(\s*\[[^\]]+\]\s*)(.*)$/);
      return m[1] + transposeChordLine(m[2], n, flats);
    }
    if (hasInlineChords(text)) return line.replace(INLINE_RE, (m, c) => (isChord(c) ? `[${transposeChord(c, n, flats)}]` : m));
    if (isChordLine(text)) {
      if (!marks.length) return transposeChordLine(line, n, flats);
      // keep a whole-line mark; partial marks on chord lines are dropped
      const whole = wholeLineMark(text, marks);
      const out = transposeChordLine(text, n, flats);
      if (!whole) return out;
      const tok = Object.keys(MARK_TYPES).find((k) => MARK_TYPES[k] === whole.type);
      const lead = out.match(/^\s*/)[0];
      return `${lead}${tok}${whole.owner ? `@${whole.owner} ` : ''}${out.trimStart()}${tok}`;
    }
    return line;
  }).join('\n');
}

/** Insert a chord above (line, col): edits the chord line above, or creates one. */
export function insertChordAt(text, lineIdx, col, chord) {
  const lines = text.split('\n');
  const above = lineIdx > 0 ? lines[lineIdx - 1] : null;
  if (above != null && isChordLine(above)) {
    const toks = lineTokens(above).filter((t) => !(t.col <= col && col < t.col + t.text.length));
    toks.push({ col, text: chord });
    toks.sort((a, b) => a.col - b.col);
    lines[lineIdx - 1] = placeTokens(toks);
    return { text: lines.join('\n'), lineShift: 0 };
  }
  lines.splice(lineIdx, 0, placeTokens([{ col, text: chord }]));
  return { text: lines.join('\n'), lineShift: 1 };
}
