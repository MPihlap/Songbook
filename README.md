# Songbook

Local app for chord/lyric sheets: a song library, a setlist builder, and an editor with a live page preview that prints to PDF exactly as shown.

## Run

Needs Node.js 22.13 or newer (it uses the built-in `node:sqlite`; no `npm install`).

- Windows: double-click `start.bat`
- Or: `npm start`, then open http://localhost:3070

Data lives in `data/songbook.db`. *Settings & backup* lets you download or restore a JSON backup.

## Sheet format

Ultimate Guitar style, so pasted sheets just work:

```
[Verse 1]
G              C          G
Amazing grace, how sweet the sound
```

- `[Verse]`, `[Chorus]`, `Chorus:`, `INTRO`: section labels. `[Intro] BASS LINE INTRO!` gives a label plus a note, and `[Intro] | A - - - |` a label plus chords. Blank lines separate blocks; blocks are kept whole across columns/pages when possible.
- `Amazing [G]grace`: inline ChordPro chords, rendered above the lyric.
- `Intro: | G  D/F# | Em  C | x2`: chord-only lines.
- `{c: Band drops out}`: a comment/cue.
- `==Sha la la==` harmony/backing vocal (green), `++CHANGE ON THE HIT++` cue for the band (yellow), `~~skip~~` not sung (struck through). The markers take no space when printed, so chords stay aligned. The editor has Harmony / Cue / Strike buttons for the selection.
- Lines wider than the column wrap automatically, and the chords move with their words.
- UG's raw `[ch]…[/ch]` / `[tab]` markup is stripped on paste.

## Editor

- Left: source with chord highlighting. Right: real paginated A4/Letter preview.
- Transpose −/+ rewrites the chords and the key (sharps/flats chosen from the target key).
- Text size, 1–3 columns, and **Fit to 1 page** (auto-shrinks) are stored per song.
- Wrapped lines are underlined in the editor. Lines that can't be wrapped (one huge word) are marked red.
- Click a line in the preview to jump to it in the source.
- Shortcuts: `Ctrl+K` insert a chord above the cursor · `Ctrl+S` save · `Ctrl+P` print/PDF.
- Changes auto-save.

## Setlists

- Pick songs from the library (click, or type and press Enter). Drag to reorder, and add set breaks.
- Per-gig transpose for each song, without changing the song itself.
- Running total of song lengths.
- Print/PDF: an optional big-print **set list page** (auto-sized to one page, with page numbers), followed by every song sheet with gig-wide page numbering.

PDF: click *Print / PDF*, choose **Save as PDF**. Margins are handled by the app; no browser header/footer is printed.

Direct print links: `/?print=song:ID` and `/?print=setlist:ID`.

## Importing

`node tools/import-json.mjs data.json` loads songs and setlists from JSON into the running server. Songs with an existing title are updated, not duplicated. `tools/andonix-import/` holds the conversion used for the band's Google Doc.

## Files

- `server.js`: HTTP + SQLite API
- `public/js/chords.js`: chord detection, parsing, transposition (unit-tested: `npm test`)
- `public/js/sheet.js`: measuring and pagination (the same HTML is used for preview and print)
- `public/js/app.js`: UI
