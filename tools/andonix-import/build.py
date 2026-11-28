"""Build songbook import data from extracted PDF lines (lines.json) + RTF paragraphs (rtf.json).
Output: import.json {songs:[...], setlists:[...]} and report.txt"""
import json, re, sys, unicodedata
from convert_lib import is_chord_line, align_over, align_alone, CHORD

L = json.load(open('lines.json', encoding='utf8'))
RTF = json.load(open('rtf.json', encoding='utf8'))
ZW = '\u200b\ufeff\u200c\u200d'

def norm_ws(s):
    return re.sub(r'\s+', ' ', ''.join(c for c in s if c not in ZW).replace('\u00a0', ' ')).strip()

PARAS = '\n' + '\n'.join(norm_ws(x) for p in RTF for x in p['text'].split('\n')) + '\n'

for l in L:
    l['chars'] = [c for c in l['chars'] if c[0] not in ZW]
    for c in l['chars']:
        if c[0] in '\u00a0\t': c[0] = ' '
    l['text'] = ''.join(c[0] for c in l['chars'])

SETLIST_PAGES = {67, 84, 106}
NON_SONG = re.compile(r"^(BREAK\b.*|Set I+|END OF SET.*|Elton John – Tiny Dancer/Rocket Man \(medley\))$", re.I)

# ---------- group into blocks ----------
blocks, cur, prev = [], None, None
for l in L:
    if l['page'] in SETLIST_PAGES:
        prev = l; continue
    if l['heading'] and l['text'].strip():
        t = norm_ws(l['text'])
        if cur is not None and not cur['lines'] and prev is not None and prev.get('heading') and prev['page'] == l['page'] \
                and abs(l['y'] - prev['y']) < l['size'] * 2.2 and not NON_SONG.match(cur['heading']):
            cur['heading'] += ' ' + t
        else:
            cur = {'heading': t, 'page': l['page'], 'lines': []}
            blocks.append(cur)
        prev = l; continue
    prev = l
    if cur is None: continue
    cur['lines'].append(l)

# a heading-sized cue inside a song (Black sABBAth "SKIP BAR..." notes) belongs to the previous song as text
fixed = []
for b in blocks:
    if b['heading'].startswith('Dm F Am SKIP BAR'):
        fixed[-1]['cue_tail'] = b['heading']
        continue
    fixed.append(b)
blocks = fixed

# The end of Don't Stop Believin' (p.120) sits on Come on Eileen's 2nd page (p.122, right column) in the source doc.
eileen = next(b for b in blocks if b['heading'] == 'Come on Eileen' and b['page'] == 121)
dsb = next(b for b in blocks if b['heading'].startswith('Don’t Stop Believin') and b['page'] == 120)
for i, l in enumerate(eileen['lines']):
    if "Strangers waitin'" in l['text'] and l['page'] == 122:
        j = i - 1
        while j > 0 and not eileen['lines'][j]['text'].strip(): j -= 1
        while j > 0 and not re.match(r'^\s*\[?(Chorus|[A-G])', eileen['lines'][j]['text']): j -= 1
        if eileen['lines'][j]['text'].strip().startswith('['): pass
        else: j -= 1  # include the label line above the chord line
        dsb['lines'] += [{**x, 'page': 120 if False else x['page']} for x in eileen['lines'][j:]]
        eileen['lines'] = eileen['lines'][:j]
        break
else:
    raise SystemExit('DSB tail not found')

# ---------- join visually wrapped lines (RTF paragraph check) ----------
def join_wrapped(lines):
    out = []
    for l in lines:
        if out:
            p = out[-1]
            a, b = norm_ws(p['text']), norm_ws(l['text'])
            if a and b and p['page'] == l['page'] and p['col'] == l['col'] and 0 < l['y'] - p['y'] < 2 * max(p['size'], 10) \
                    and (f'\n{a} {b}' in PARAS or f'\n{a}{b}' in PARAS) and is_chord_line(p['text']) == is_chord_line(l['text']):
                sep = ' ' if f'\n{a} {b}' in PARAS else ''
                last = p['chars'][-1]
                while p['chars'] and not p['chars'][-1][0].strip():
                    p['chars'].pop()
                last = p['chars'][-1]
                shift = last[2] + (3.0 if sep else 0) - l['chars'][0][1]
                lead = [c for c in l['chars']]
                while lead and not lead[0][0].strip(): lead.pop(0)
                shift = last[2] + (3.0 if sep else 0) - lead[0][1]
                if sep: p['chars'].append([' ', last[2], last[2] + 3.0, None, False])
                p['chars'] += [[c[0], c[1] + shift, c[2] + shift, c[3], c[4]] for c in lead]
                p['text'] = ''.join(c[0] for c in p['chars'])
                p['mono'] = p['mono'] and l['mono']
                p['joined'] = True
                continue
        out.append({**l, 'chars': [list(c) for c in l['chars']]})
    return out

HEADERISH = re.compile(r'^\s*(\[[^\]]+\].*|(intro|verse|chorus|bridge|outro|solo|interlude|instrumental)\b[^:]{0,20}:?)\s*$', re.I)
MARK = {'green': '==', 'yellow': '++', 'pink': '++', 'orange': '++', 'purple': '++', 'red': '++'}

def marked_text(chars):
    """Lyric/text line -> string with ==..== ++..++ ~~..~~ around highlighted/struck runs."""
    text = ''.join(c[0] for c in chars).rstrip()
    n = len(text)
    def runs(key, f):
        res, i = [], 0
        while i < n:
            v = f(chars[i])
            if v and text[i].strip():
                j = i
                while j + 1 < n and (f(chars[j + 1]) == v or (not text[j + 1].strip() and j + 2 < n and f(chars[j + 2]) == v)):
                    j += 1
                e = j + 1
                while e > i and not text[e - 1].strip(): e -= 1
                res.append((i, e, v)); i = j + 1
            else: i += 1
        return res
    ins = []
    for s, e, v in runs(3, lambda c: MARK.get(c[3])):
        ins += [(s, v, 1), (e, v, 0)]
    for s, e, v in runs(4, lambda c: '~~' if c[4] else None):
        ins += [(s, v, 1), (e, v, 0)]
    out, last = '', 0
    for pos, tok, _ in sorted(ins, key=lambda x: (x[0], x[2])):
        out += text[last:pos] + tok; last = pos
    return out + text[last:]

def whole_line_mark(chars):
    vis = [c for c in chars if c[0].strip()]
    if not vis: return None
    cols = [MARK.get(c[3]) for c in vis]
    return cols[0] if cols[0] and cols.count(cols[0]) >= 0.8 * len(cols) else None

def convert(lines):
    lines = join_wrapped(lines)
    out, i = [], 0
    while i < len(lines):
        l = lines[i]
        t = l['text'].rstrip()
        if not t.strip():
            out.append(''); i += 1; continue
        if is_chord_line(t):
            nxt = lines[i + 1] if i + 1 < len(lines) else None
            pair = bool(nxt and nxt['text'].strip() and not is_chord_line(nxt['text']) and nxt['page'] == l['page']
                        and nxt['col'] == l['col'] and 0 < nxt['y'] - l['y'] < 2.2 * max(l['size'], 10))
            if l['mono'] and (not pair or nxt['mono']):
                ct = t
            elif pair:
                ct = align_over(l, nxt)
            else:
                ct = align_alone(l)
            ct = ct.rstrip()
            m = whole_line_mark(l['chars'])
            if m:
                lead = len(ct) - len(ct.lstrip())
                ct = ct[:lead] + m + ct[lead:] + m
            out.append(ct); i += 1; continue
        out.append(marked_text(l['chars']))
        i += 1
    # tidy blank lines
    res = []
    for s in out:
        if not s.strip():
            if res and res[-1] != '' and not HEADERISH.match(res[-1]): res.append('')
        else: res.append(s)
    while res and res[-1] == '': res.pop()
    return '\n'.join(res)

# ---------- metadata ----------
KNOWN_ARTISTS = ['The Doors', 'Johnny Cash', 'Badfinger', 'ELO', 'Jet', 'Jellyfish', 'The Beatles', 'Roy Orbison', 'TOTO',
                 'Whitesnake', 'ABBA', 'The Monkees', 'Paul Mccartney', 'Tenacious D', 'Bonnie Tyler', 'Queen', 'Led Zeppelin',
                 'King Crimson', 'Keane', 'Blue Oyster Cult', 'Bon Jovi', 'George Michael', 'Elton John', 'The Who', 'Survivor',
                 'Chuck Berry', 'Jerry Lee Lewis', 'Kenny Loggins', 'The Blues Brothers', 'Counting Crows', 'David Bowie',
                 'Smash Mouth', 'Oasis', 'Aerosmith', 'Elvis Presley', 'ANDONIX']
ARTIST_FIX = {'ELO': 'Electric Light Orchestra', 'TOTO': 'Toto', 'Paul Mccartney': 'Paul McCartney & Wings'}
ARTIST_FILL = {
    'ballroom blitz': 'Sweet', 'california dreamin': 'The Mamas & the Papas', 'we can work it out': 'The Beatles',
    'god only knows': 'The Beach Boys', 'mystery girl': 'ANDONIX', 'misirlou': 'Dick Dale', 'stand by me': 'Ben E. King',
    'pink pony club': 'Chappell Roan', 'dancing queen': 'ABBA', 'take on me': 'a-ha', 'hammer to fall': 'Queen',
    'teenage dirtbag': 'Wheatus', 'december 1963 oh what a night': 'Frankie Valli & The Four Seasons',
    'suspicious minds': 'Elvis Presley', 'dont stop believin': 'Journey', 'come on eileen': 'Dexys Midnight Runners',
    'have you ever seen the rain': 'Creedence Clearwater Revival', 'dont stop me now': 'Queen', 'hey jude': 'The Beatles',
    'more than a feeling': 'Boston', 'to be with you': 'Mr. Big', 'telephone line': 'Electric Light Orchestra',
    'burning love': 'Elvis Presley', 'all i want for christmas is you': 'Mariah Carey', 'ziggy stardust': 'David Bowie',
    '39': 'Queen', 'ticket to ride': 'The Beatles', 'go your own way': 'Fleetwood Mac', 'i want to break free': 'Queen',
    'ive just seen a face': 'The Beatles', 'the times they are achangin': 'Bob Dylan', 'a whiter shade of pale': 'Procol Harum',
    'dont look back in anger': 'Oasis', 'mamma mia': 'ABBA', 'sos': 'ABBA', 'lay all your love on me': 'ABBA',
    'gimme gimme gimme': 'ABBA', 'alright': 'Electric Light Orchestra', 'stone cold crazy': 'Queen',
    'whiskey in the jar': 'Thin Lizzy', 'oh darling': 'The Beatles', 'cant get it out of my head': 'Electric Light Orchestra',
    'i believe in a thing called love': 'The Darkness', 'rocket man': 'Elton John', 'tiny dancer': 'Elton John',
    'hallelujah': 'Jeff Buckley', 'youll be there': 'ANDONIX', 'black sabbath': 'Black Sabbath', 'if i fell': 'The Beatles',
    'crazy little thing called love': 'Queen', 'innuendo': 'Queen', 'bohemian rhapsody': 'Queen', 'grace': 'Jeff Buckley',
    'johnny b goode': 'Chuck Berry', 'blue moon of kentucky': 'Paul McCartney',
}
TITLE_ALIAS = {'oh what a night': 'december 1963 oh what a night'}
TITLE_FIX = {'december 1963 oh what a night': 'December, 1963 (Oh, What a Night)', 'oh darling': 'Oh! Darling',
             'nyl': 'NYL', 'sos': 'SOS', 'black sabbath': 'Black Sabbath', 'gimme gimme gimme': 'Gimme! Gimme! Gimme! (A Man After Midnight)',
             'are you gonna be my girl': 'Are You Gonna Be My Girl', 'freedom 90': 'Freedom ’90', 'youll be there': 'You’ll Be There'}
SMALL = {'a', 'an', 'the', 'and', 'or', 'of', 'in', 'on', 'to', 'for', 'by', 'at'}

def nkey(title):
    s = unicodedata.normalize('NFKD', title).lower().replace('&', 'and')
    s = re.sub(r"[’‘'`“”\"!?.,()\-—–]", '', s)
    s = re.sub(r'\s+', ' ', s).strip()
    s = re.sub(r'^the (?=beatles)', '', s)
    return TITLE_ALIAS.get(s, s)

def title_case(t):
    words = t.split(' ')
    out = []
    for i, w in enumerate(words):
        if w and w == w.lower() and w[0].isalpha() and (i == 0 or i == len(words) - 1 or w not in SMALL):
            w = w[0].upper() + w[1:]
        out.append(w)
    return ' '.join(out)

KEY_RE = re.compile(r'^[A-G](#|b)?m?$')

def parse_heading(h):
    h = norm_ws(h)
    title, artist, key, tags = h, '', '', []
    if ' — ' in h:
        title, rest = h.split(' — ', 1)
        parts = [p.strip() for p in rest.split('|')]
        artist = parts[0]
        for p in parts[1:]:
            for q in [x.strip() for x in p.split('·')]:
                if not q: continue
                if KEY_RE.match(q) and not key: key = q
                elif q.upper() == 'NEW': tags.append('new')
                else: tags.append(q)
    else:
        if re.search(r'\s+[-–]\s+nope\s*$', h, re.I):
            tags.append('nope'); h = re.sub(r'\s+[-–]\s+nope\s*$', '', h, flags=re.I); title = h
        m = re.match(r'^(.*?)\s+[-–]\s+(.*)$', h)
        if m:
            left, right = m.group(1).strip(), m.group(2).strip()
            if re.search(r'\bnope\b', right, re.I):
                title = left; tags.append('nope')
                m2 = re.match(r'^(.*?)\s+[-–]\s+(.*)$', left)
                if m2 and m2.group(1) in KNOWN_ARTISTS: artist, title = m2.group(1), m2.group(2)
            elif left in KNOWN_ARTISTS or left.upper() == 'ANDONIX':
                artist, title = left, right
            elif 'solo' in right.lower():
                title = left; tags.append(right.replace(':)', '').strip())
            else:
                title = h
    if title.endswith(' (medley)'): title = title[:-9]
    artist = ARTIST_FIX.get(artist, artist)
    k = nkey(title)
    title = TITLE_FIX.get(k, title_case(title.strip()))
    if not artist: artist = ARTIST_FILL.get(k, '')
    return {'k': k, 'title': title, 'artist': artist, 'key': key, 'tags': tags}

# ---------- songs ----------
songs = {}      # k -> song (first non-empty occurrence wins)
occurrences = []  # (block index, k)
report = []
for bi, b in enumerate(blocks):
    if NON_SONG.match(b['heading']):
        occurrences.append((bi, None)); continue
    if b['heading'] == 'Black sABBAth':
        meta = {'k': 'black sabbath', 'title': 'Black Sabbath (intro → Mamma Mia)', 'artist': 'Black Sabbath', 'key': '', 'tags': ['medley']}
    else:
        meta = parse_heading(b['heading'])
    body = convert(b['lines'])
    if b.get('cue_tail'):
        body += '\n\n++' + b['cue_tail'] + '++'
    if b['heading'] == 'Black sABBAth':
        body = re.sub(r'^10\.05\.2025\n', '', body)
    occurrences.append((bi, meta['k']))
    has = bool(body.strip())
    s = songs.get(meta['k'])
    if s is None or (not s['body'].strip() and has):
        if s is not None:
            meta['tags'] = sorted(set(meta['tags']) | set(s['tags']) - {'todo'})
        if not has: meta['tags'].append('todo')
        songs[meta['k']] = {**meta, 'body': body, 'page': b['page'], 'heading': b['heading'], 'copies': (s or {}).get('copies', 0) + 1}
    else:
        s['copies'] += 1
        # merge tags from older copies (e.g. lead singer) without overriding
        for t in meta['tags']:
            if t not in s['tags'] and t not in ('new',): s['tags'].append(t)

def placeholder(title, artist=''):
    k = nkey(title)
    if k not in songs:
        songs[k] = {'k': k, 'title': title, 'artist': artist or ARTIST_FILL.get(k, ''), 'key': '', 'tags': ['todo'],
                    'body': '', 'page': None, 'heading': '(setlist only)', 'copies': 0}
    return k

# ---------- setlists ----------
def S(title): return {'kind': 'song', 'k': nkey(title)}
def B(label): return {'kind': 'break', 'label': label}

for t in ['Innuendo', 'Bohemian Rhapsody', 'Grace']:
    placeholder(t)

block_titles = [k for _, k in occurrences]
def run_from(first_heading_page, until_page):
    items = []
    for (bi, k) in occurrences:
        b = blocks[bi]
        if not (first_heading_page <= b['page'] <= until_page): continue
        h = b['heading']
        if k is None:
            if re.match(r'^BREAK', h, re.I): items.append(B(h.replace('BREAK, ', '').title() if ',' in h else h.title()))
            elif re.match(r'^Set I+$', h): items.append(B(h))
            continue
        if not items or items[-1].get('k') != k: items.append({'kind': 'song', 'k': k})
    return items

setlists = [
    {'name': 'Undated gig (doc p.31)', 'date': '', 'venue': '', 'notes': 'Imported from the song order in Andonix Trio.pdf, pages 31–66.',
     'items': run_from(31, 66)},
    {'name': 'Undated gig (setlist p.67)', 'date': '', 'venue': '',
     'notes': 'From the setlist page (p.67). Sheets in the document after it were in a different order and also included Stone Cold Crazy, Ramble On, A Whiter Shade of Pale and Don’t Fear the Reaper.',
     'items': [B('Set 1'), S('Black Sabbath'), S('Baby Blue'), S('Innuendo'), S('Norwegian Wood'), S('I Talk To The Wind'),
               S('Wanted Dead or Alive'), S('Somewhere Only We Know'), S('Bohemian Rhapsody'),
               B('Set 2'), S('No Matter What'), S('Freedom 90'), S('Alright'), S('Take On Me'), S('Tiny Dancer'), S('Rocket Man'),
               B('Encore'), S('Somebody to Love')]},
    {'name': 'Movie set / Shrek set', 'date': '', 'venue': '', 'notes': 'From the setlist page (p.84). Hallelujah: Andoni solo.',
     'items': [B('Set 1 (Movie set)'), S('Pinball Wizard'), S('Gimme Some Lovin’'), S('Rawhide'), S('Eye Of The Tiger'), S('Tribute'),
               S('Misirlou'), S('Danger Zone'), S('Live and Let Die'), S('Stand by me'),
               B('Set 2 (Shrek set)'), S('All Star'), S('Changes'), S('Holding Out for a hero'), S('Grace'), S('Hallelujah'),
               S('Accidentally In Love'), B('Encore'), S('I’m a Believer')]},
    {'name': 'Barlova – Setlist (22/1)', 'date': '', 'venue': 'Barlova', 'notes': 'From the setlist page (p.106). Telephone Line: Meelis lead.',
     'items': [B('Set 1'), S('Oh what a night'), S('Oh! Darling'), S('Touch me'), S('Brown Eyed Girl'), S('Suspicious minds'), S('Hammer to Fall'),
               B('Set 2'), S('Mystery girl'), S('Telephone Line'), S('Teenage Dirtbag'), S('Tribute'), S('Come on Eileen'),
               B('Encore'), S('Wonderwall'), S('Don’t Stop Believin’')]},
    {'name': 'Black sABBAth', 'date': '2025-05-10', 'venue': '', 'notes': 'Imported from the song order in Andonix Trio.pdf, pages 202–233.',
     'items': run_from(202, 233)},
]

missing = set()
for sl in setlists:
    for it in sl['items']:
        if it['kind'] == 'song' and it['k'] not in songs:
            missing.add(it['k'])

out_songs = []
for s in songs.values():
    out_songs.append({'k': s['k'], 'title': s['title'], 'artist': s['artist'], 'key': s['key'],
                      'tags': ', '.join(dict.fromkeys(s['tags'])), 'body': s['body'],
                      'layout': {'columns': 2, 'fontSize': 10}, 'page': s['page'], 'copies': s['copies'], 'heading': s['heading']})
json.dump({'songs': out_songs, 'setlists': setlists}, open('import.json', 'w', encoding='utf8'), ensure_ascii=False, indent=1)
print(len(out_songs), 'songs;', len(setlists), 'setlists; missing in setlists:', sorted(missing))

