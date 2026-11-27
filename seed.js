// Example song inserted into an empty database.
export const DEMO_BODY = `{c: Edit this text on the left; the PDF preview on the right updates as you type.}

[Intro] BASS LINE INTRO!
| G   D/F# | Em   C | x2

[Verse 1]
G                 D/F#
Chords go on their own line,
Em                    C
right above the word they belong to.
G                   D/F#
Paste a sheet from a chord site
Em            C           D
and it keeps all of its spacing.

[Pre-Chorus]
Am7              C
Section names in square brackets
Am7              D    Dsus4  D
turn into bold labels.

[Chorus]
Inline [G]chords work as [D]well,
the [Em]ChordPro way of [C]writing them.
G               D
==Harmony lines are highlighted green== (select text, click Harmony)
C                    D
++Cues for the band are yellow++ and ~~skipped words are struck~~

[Bridge]
Em                     C                       G                    D
A really long line wraps inside the column, and its chords travel along with the words.

[Outro]
| G  D/F# | Em  C | G |
`;

export const SEED_SONGS = [
  { title: 'Format Demo', artist: 'Songbook', key: 'G', tempo: '96', duration: '3:30', tags: 'demo', body: DEMO_BODY },
];
