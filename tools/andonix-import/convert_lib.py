"""Chord detection (port of chords.js) and geometric chord realignment for proportional-font sheets."""
import re

NOTE = r'[A-G](?:#|b)?'
SUFFIX = r'(?:maj|Maj|min|dim|aug|sus|add|alt|no|m|M|\+|-|°|ø|Δ|\d+|[b#](?=\d)|\(|\)|,)*'
CHORD = re.compile(rf'^{NOTE}{SUFFIX}(?:/{NOTE})?$')
SYMBOL = re.compile(r'^(?:\|\|?|\|:|:\|\|?|-+|/+|%|\.+|x\d+|\d+x|\(x?\d+x?\)|N\.?C\.?|\*+|>|<|~|\(|\)|\[|\]|\d+/\d+)$', re.I)
LABEL_PREFIX = re.compile(r"^\s*[A-Za-z][A-Za-z0-9 '\-]{0,24}:")


def classify(tok):
    t = tok.strip('|')
    if not t:
        return 'sym'
    if CHORD.match(t):
        return 'chord'
    if SYMBOL.match(t):
        return 'sym'
    inner = re.sub(r'^[(\[]+|[)\],*]+$', '', t)
    if inner and CHORD.match(inner):
        return 'chord'
    return 'word'


def is_chord_line(s):
    if not s or not s.strip():
        return False
    m = LABEL_PREFIX.match(s)
    if m:
        s = s[m.end():]
    n = 0
    for t in s.split():
        c = classify(t)
        if c == 'chord':
            n += 1
        elif c != 'sym':
            return False
    return n > 0


def place(tokens):
    out = ''
    for col, text in tokens:
        if out and len(out) >= col:
            out += ' '
        else:
            out = out.ljust(col)
        out += text
    return out


def tokens_with_x(chars):
    toks, cur, x = [], '', None
    for c in chars:
        if c[0].strip():
            if not cur:
                x = c[1]
            cur += c[0]
        elif cur:
            toks.append((cur, x))
            cur = ''
    if cur:
        toks.append((cur, x))
    return toks


def avg_w(l):
    return 6.0 if l['mono'] else 5.2 * (l['size'] or 11) / 11


def align_over(cl, ly):
    """Chord line over lyric line -> chords placed at the lyric character they sit above."""
    lc = ly['chars']
    w = avg_w(ly)
    text = ''.join(c[0] for c in lc)
    end = len(text.rstrip())
    toks = []
    for t, x in tokens_with_x(cl['chars']):
        col = None
        for i, c in enumerate(lc[:end]):
            if c[1] - 0.8 <= x < c[2] - 0.8:
                col = i
                break
        if col is None:
            if x < lc[0][1]:
                col = 0
            else:
                last_x = lc[end - 1][2] if end else lc[0][1]
                col = end + max(1, round((x - last_x) / w))
        toks.append((col, t))
    return place(toks)


def align_alone(cl):
    w = avg_w(cl)
    x0 = cl['chars'][0][1]
    return place([(max(0, round((x - x0) / w)), t) for t, x in tokens_with_x(cl['chars'])])
