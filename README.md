# Songbook

Local app for chord/lyric sheets: a song library, a setlist builder, and an editor with a live page preview that prints to PDF exactly as shown.

## Run

Needs Node.js 22.13 or newer (it uses the built-in `node:sqlite`; no `npm install`).

- Windows: double-click `start.bat`
- Or: `npm start`, then open http://localhost:3070 (with one band it opens that band, e.g. http://localhost:3070/andonix/)

Data lives in `data/`: `data/bands/<band>.db` per band, `data/admin.db` for the list of bands. *Settings & backup* lets you download or restore a JSON backup.

## Several bands

One site can hold several bands. Each band has:
- **its own address**, e.g. `songbook.melism.ee/andonix/`
- **its own password**
- **its own data**: songs, setlists, members, private notes and Planner, in a separate database file. Bands can't see each other's data.

**Admin page** (`/admin`): create bands, rename them, set or change their passwords, and download a backup of any band. On the hosted site it asks for the admin password (`SONGBOOK_ADMIN_PASSWORD`, set by `deploy.ps1`). Locally it's open. Changing a band's password signs that band's devices out.

**Copy to another band:** the song editor has a **Copy to…** button when this device is also signed into another band. The other band gets an independent copy of the sheet; private notes and Planner readiness stay behind.

**Start page** (`/`): with one band it goes straight to it; otherwise it lists the bands this device is signed into.

**Upgrading from the single-band version:** on the first start, the old `data/songbook.db` moves into the first band (`SONGBOOK_FIRST_BAND`, default `andonix:Andonix`, as `address:Name`), and its old password (`SONGBOOK_PASSWORD`) becomes that band's password. The old file is kept as `songbook.db.migrated`. Everyone signs in once more; the old `/#/…` links work from the start page on devices that know one band.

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
- `==@Meelis Sha la la==` is a highlight that belongs to Meelis. Like personal cues, it follows the **Notes** switch: you see your own highlights; *Everyone's* shows all of them. The Harmony / Cue / Strike buttons add your name automatically. Highlights without a name are shown to everyone. `node tools/own-highlights.mjs <Name> [server-url]` gives every highlight without an owner to one member.
- `{Meelis: bass enters with the riff}` is a band member's own cue. Each person sees only their own cues; the **Notes** switch (Mine / Everyone's / None) changes that, on screen and in print. The editor's **+ My cue** button adds one.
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

## Rehearsal mode

**Starting it**
- **▶ Rehearse** in a setlist starts from its first song.
- **▶ Play** in the song editor starts at that song: within its setlist if you opened it from one, otherwise within the whole library (A–Z).
- It goes fullscreen and keeps the screen awake.

**What you see**
- Each song looks exactly as it prints: setlist transposes, your Notes setting, and page margins cropped away so the text is as large as possible.
- 2-page songs sit side by side when the screen allows it (landscape); otherwise they stack and scroll.
- Set breaks show as their own cards.

**Moving between songs**
- Swipe left/right, or tap the left/right edge.
- Keys and Bluetooth page-turner pedals: ←/→ change songs. ↓, PageDown and Space scroll a long song first, then move to the next one; ↑ and PageUp work the same way backwards.
- Tap the middle to show the controls.

**Exiting:** ✕ Edit, Esc, or leaving fullscreen opens the editor on the song you were looking at; ▶ Play there takes you back to the same spot.

Fullscreen needs a browser that supports it (iPad, Android, desktop). On iPhone, add Songbook to the Home Screen for the same effect.

## Tablets

The layout adapts to the screen:

**Song editor**
- Wide screens show source and preview side by side.
- Below 1100px (tablets in portrait), *Edit* and *Preview* become tabs. Tapping a line in the preview jumps to it in the editor.
- Capo, BPM, length and tags sit under *Details*.

**Setlists**
- Three columns on wide screens.
- On tablets in landscape, the song list and the setlist sit side by side, with *Preview* as a tab.
- In portrait, *Add songs*, *Setlist* and *Preview* are tabs.
- Drag songs by the ⋮⋮ handle to reorder them. This works with a finger, a mouse or a pen.

**On touchscreens**
- Buttons are larger, and fields use 16px text so iPad Safari doesn't zoom in when you tap them.
- Opening a song doesn't pop up the keyboard.
- The app shrinks to stay above the on-screen keyboard.

**Home Screen:** in Safari, *Share → Add to Home Screen* opens Songbook full-screen like an app.

## Band members & private notes

- **Picking your name:** on first visit each device asks who you are. Pick your name or add yourself; the 👤 button in the top bar switches it. Members are managed under *Settings & backup*.
- **My notes:** each song has a **My notes** box under the editor. It's stored separately per member, and it prints under the song title on your PDF when Notes is set to Mine or Everyone's.
- **Trust-based:** the name choice keeps notes apart; it's not a security boundary. The band password is what keeps outsiders out.
- **Backups:** members and private notes are included in the JSON backup.

## Setlists

- The list is grouped into **Upcoming** (soonest first), **Past** (greyed out) and **Undated**. Gigs carry a red **Gig** tag and rehearsals a blue **Rehearsal** tag with their time. A past gig or rehearsal that hasn't been marked Performed or Completed in the Planner says so in orange. Printed rehearsal sheets have a REHEARSAL tag on the set list page and in the footers.
- Pick songs from the library (click, or type and press Enter). Drag to reorder, and add set breaks.
- Per-gig transpose for each song, without changing the song itself.
- Running total of song lengths.
- Print/PDF: an optional big-print **set list page** (auto-sized to one page, with page numbers), followed by every song sheet with gig-wide page numbering.

PDF: click *Print / PDF*, choose **Save as PDF**. Margins are handled by the app; no browser header/footer is printed.

Direct print links: `/?print=song:ID` and `/?print=setlist:ID`.

## Planner

Open **Planner** to combine gig setlists. In **Repertoire**, check the gigs and songs to include and choose **Plan rehearsal**. Each chart appears once in the rehearsal. When gigs use different arrangements, the rehearsal item lists their transpositions and notes. Readiness is shared across the band.

**Statistics** counts every gig slot, including repeated encores, and compares distinct charts across gigs. It shows known playing time and flags missing durations. Mark a dated gig **Performed** or a rehearsal **Completed** to add its songs to their history. Mark old or reference setlists **Archived** (no date needed) to hide them from the gig list. Only dated, upcoming gigs start selected.

In **Rehearsals**, each row is a date and each musician has a column. One person can enter everyone's replies from the group chat. Musicians can also edit their own cells. Add the band members once in **Settings & backup**. Choose **Pending** to clear a reply. Changing the time clears replies for the old slot. Rehearsals can be edited, played or printed like other setlists. Planner data travels with the existing JSON backup.

**Planner → Import** accepts a repertoire CSV or a metadata handoff JSON with a `catalog`, `programmes` and `rehearsal_plan`. Select the file, check the chart matches, choose the events, then apply the preview. The import reuses existing songs by ID, creates empty charts for missing titles and skips existing events. Requested versions and keys are recorded in item notes. If a chart needs transposing, check its key and set the transposition in the gig editor. Unverified playlists stay unassigned.

### Converting a repertoire spreadsheet

Start with the [example CSV](public/examples/repertoire.csv). Keep one row per song slot in playing order, including repeated encores. Export the sheet as a comma-separated UTF-8 CSV and open it directly in **Planner → Import**. The same converter runs offline from the repository root.

```sh
node tools/convert-repertoire.mjs public/examples/repertoire.csv handoff.json
```

The example produces [this handoff JSON](public/examples/repertoire.json). Omit the output path to print JSON to standard output.

| CSV columns | How to use them |
| --- | --- |
| `type`, `date`, `title` | Include these headers. Use `gig` or `rehearsal` and a date in `YYYY-MM-DD` format. An empty rehearsal can have a blank title. |
| `name`, `set` | Repeat the gig name and set label on each gig row. A rehearsal name is optional. Consecutive slots with the same set label stay together. |
| `artist`, `version`, `key`, `ref` | Repeat the title and artist to reuse a song. You can give its version and key once. To distinguish arrangements with different metadata for the same title and artist, assign each a distinct `ref` and repeat that identifier on its rows. |
| `venue`, `formation`, `playlist`, `playlist_assignment` | Venue applies to either event type. The other fields describe a gig. To attach a verified playlist, set its assignment to `confirmed`. |
| `start`, `end`, `status`, `readiness` | For rehearsals, use both 24-hour times (`HH:MM`) or leave both blank. Repeat date and times for every song in the session. Status defaults to `proposed`, with `confirmed` and `completed` also supported. Readiness is an optional per-song note. |

## Hosting on Google Cloud Run

The same app runs on Cloud Run. Cloud Run's disk is temporary, so [Litestream](https://litestream.io) keeps the databases in a Cloud Storage bucket:
- `admin.db` (the bands) and `bands/<band>.db` (one per band). The old single-band `songbook.db` stays in the bucket as a copy but is no longer written.
- When the container starts, it restores the band list, then each band's database.
- While it runs, it streams every change back, about once a second. A band created on the admin page is picked up within seconds.

Each band's password protects that band; the admin password protects `/admin`.

**One-time setup:**
1. Create a Google Cloud project with billing enabled.
2. Install the [gcloud CLI](https://cloud.google.com/sdk/docs/install) and run `gcloud auth login`.
3. From this folder, in PowerShell: `.\deploy\deploy.ps1 -ProjectId <your-project-id>`

The script enables the APIs, creates the bucket (with versioning) and a service account, and asks for the first band's password and the admin password (both stored in Secret Manager). It then builds and deploys, and prints the addresses. Run the same command again to deploy updates; add `-NewAdminPassword` to change the admin password. Band passwords are changed on the admin page.

**Move a band's songs over:**
1. Local app: *Settings & backup → Download backup*.
2. Hosted app, in that band: *Settings & backup → Restore from file*.

**Good to know:**
- **One instance only.** It's deployed with `--max-instances 1`, because SQLite needs a single writer. Deploy when nobody is editing: during a rollout the old and new versions overlap briefly.
- **Cost:** with `--no-cpu-throttling`, Litestream can keep syncing between requests. The instance scales to zero after about 15 idle minutes, so a band's use normally stays within Cloud Run's free tier. Storage costs cents.
- **Startup delay:** the first visit after a quiet period takes a few seconds to start up.
- **Backups:** besides the live copy, the bucket keeps overwritten files for 30 days. *Download backup* in the app still gives you a readable JSON copy to keep in git.
- **Files:** `Dockerfile`, `deploy/entrypoint.sh` (restore, then run under Litestream), `deploy/litestream.yml`, `deploy/deploy.ps1`.

## Importing

`node tools/import-json.mjs data.json [http://localhost:3070/<band>]` loads songs and setlists from JSON into the running server. Songs with an existing title are updated, not duplicated. `tools/andonix-import/` holds the conversion used for the band's Google Doc.

## Files

- `server.js`: HTTP server: band addresses, admin page, start page
- `band-app.js`: one band's database and JSON API; `bands.js`: the list of bands; `auth.js`: band and admin sign-in
- `public/js/chords.js`: chord detection, parsing, transposition (unit-tested: `npm test`)
- `public/js/sheet.js`: measuring and pagination (the same HTML is used for preview and print)
- `public/js/app.js`: UI
