# Importing the "Andonix Trio" Google Doc

The one-off conversion used to fill the database from `Andonix Trio.pdf` + `Andonix Trio.rtf` (both exported from the band's Google Doc). It needs Python with PyMuPDF (`pip install pymupdf`).

```
cd <work folder>
python extract.py "../Andonix Trio.pdf" lines.json   # lines with character positions, highlights, strikes
python rtf2json.py "../Andonix Trio.rtf" rtf.json    # paragraphs, used to rejoin wrapped lines
python build.py                                      # -> import.json
node ../tools/import-json.mjs import.json            # server must be running; updates songs by title
```

What `build.py` does:

- **Splits songs** at the doc's headings (Arial 14/16/20pt).
- **Re-aligns chords** in Arial/Calibri sheets: each chord is placed over the lyric character it sat above in the PDF. Roboto Mono sheets are kept as-is.
- **Rejoins lines** that only wrapped visually, when the RTF shows they were one paragraph.
- **Converts highlights:** green → `==harmony==`, yellow/pink/other → `++cue++`, strikethrough → `~~…~~`.
- **Keeps one copy per song:** the first (newest) non-empty one.
- **Builds the setlists:** the pages 67, 84 and 106 lists, the Black sABBAth running order, and the unnamed gig on pages 31–66.
- **Applies fixes specific to this document:** title/artist cleanup, and moving the end of Don't Stop Believin' off Come on Eileen's page.

The setlists and fixes are hard-coded for this document, so check the output again if the doc changes a lot.
