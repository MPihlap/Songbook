"""Minimal RTF reader: paragraphs with style id, bold, font size, and page-break markers.
Usage: python rtf2json.py in.rtf out.json"""
import json, re, sys

data = open(sys.argv[1], 'rb').read().decode('latin-1')
SKIP_DEST = {'fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'listtable', 'listoverridetable',
             'rsidtbl', 'generator', 'xmlnstbl', 'mmathPr', 'themedata', 'colorschememapping',
             'latentstyles', 'datastore', 'shppict', 'nonshppict', 'object', 'header', 'footer',
             'headerl', 'headerr', 'footerl', 'footerr', 'fldinst', 'pgdsctbl', 'bkmkstart', 'bkmkend'}
tok = re.compile(r'\\([a-zA-Z]+)(-?\d+)? ?|\\\'([0-9a-fA-F]{2})|\\(.)|([{}])|(\r?\n)|([^\\{}\r\n]+)')

paras = []
cur = {'text': '', 'style': 0, 'bold': False, 'fs': 22, 'pagebreak': False}
stack = []
st = {'skip': False, 'bold': False, 'fs': 22, 'uc': 1}
pending_skip = 0
style = 0
page_before = False
star = False

def end_para():
    global cur, page_before
    cur['style'] = style
    paras.append(cur)
    cur = {'text': '', 'style': style, 'bold': st['bold'], 'fs': st['fs'], 'pagebreak': False}

def emit(s):
    global page_before
    if st['skip']:
        return
    if not cur['text'] and page_before:
        cur['pagebreak'] = True
        page_before = False
    if not cur['text'].strip():
        cur['bold'] = st['bold']; cur['fs'] = st['fs']
    cur['text'] += s

i = 0
for m in tok.finditer(data):
    word, num, hexc, sym, brace, nl, text = m.groups()
    if brace == '{':
        stack.append(dict(st)); star = False
        continue
    if brace == '}':
        st = stack.pop() if stack else st
        continue
    if nl:
        continue
    if text is not None:
        if pending_skip:
            n = min(pending_skip, len(text)); text = text[n:]; pending_skip -= n
        emit(text); continue
    if hexc:
        if pending_skip:
            pending_skip -= 1; continue
        emit(bytes([int(hexc, 16)]).decode('cp1252', errors='replace')); continue
    if sym:
        if sym == '*': star = True; st['skip'] = st['skip'] or False
        elif sym in '\\{}': emit(sym)
        elif sym == '~': emit('\u00a0')
        elif sym == '-': pass
        elif sym == '_': emit('-')
        continue
    # control word
    if star or word in SKIP_DEST:
        if star and word not in ('pn',):
            st['skip'] = True
        if word in SKIP_DEST:
            st['skip'] = True
        star = False
        continue
    n = int(num) if num is not None else None
    if word == 'par':
        if not st['skip']: end_para()
    elif word == 'line': emit('\n')
    elif word == 'tab': emit('\t')
    elif word == 'page':
        if not st['skip']: page_before = True
    elif word == 'pagebb': page_before = True
    elif word == 'pard': style = 0
    elif word == 's' and n is not None: style = n
    elif word == 'b': st['bold'] = (n is None or n != 0)
    elif word == 'fs' and n is not None: st['fs'] = n
    elif word == 'uc' and n is not None: st['uc'] = n
    elif word == 'u' and n is not None:
        emit(chr(n % 65536)); pending_skip = st['uc']
    elif word in ('emdash',): emit('\u2014')
    elif word in ('endash',): emit('\u2013')
    elif word in ('lquote',): emit('\u2018')
    elif word in ('rquote',): emit('\u2019')
    elif word in ('ldblquote',): emit('\u201c')
    elif word in ('rdblquote',): emit('\u201d')
    elif word == 'bullet': emit('\u2022')
    elif word in ('cell', 'row'): emit(' | ' if word == 'cell' else '\n')
if cur['text']:
    end_para()
json.dump(paras, open(sys.argv[2], 'w', encoding='utf8'), ensure_ascii=False, indent=0)
print(len(paras), 'paragraphs;', sum(p['pagebreak'] for p in paras), 'page breaks;',
      'styles:', sorted({p['style'] for p in paras}))
