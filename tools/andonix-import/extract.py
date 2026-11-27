"""Extract visual lines from the band PDF with per-char geometry, highlight colour and strike.
Output: JSON list of {page, col, y, size, heading, mono, bold, chars:[[c,x0,x1,hl,strike]]}"""
import fitz, json, sys

HL = {(217, 234, 211): 'green', (255, 242, 204): 'yellow', (244, 204, 204): 'pink',
      (252, 229, 205): 'orange', (180, 167, 214): 'purple', (230, 184, 175): 'red'}

doc = fitz.open(sys.argv[1])
out = []
for pn, page in enumerate(doc):
    mid = page.rect.width / 2
    fills, strikes = [], []
    for dr in page.get_drawings():
        r = dr['rect']
        f = dr.get('fill')
        if f and f != (1, 1, 1) and not (r.width > 500 and r.height > 500):
            c = tuple(round(x * 255) for x in f)
            if c in HL:
                fills.append((r, HL[c]))
        elif dr.get('color') and r.height < 1.5 and r.width > 3 and not f:
            strikes.append(r)
    raw = page.get_text('rawdict')
    for b in raw['blocks']:
        for l in b.get('lines', []):
            chars, sizes, fonts, bold = [], [], set(), False
            for s in l['spans']:
                for ch in s['chars']:
                    x0, y0, x1, y1 = ch['bbox']
                    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
                    hl = next((name for r, name in fills if r.x0 <= cx <= r.x1 and r.y0 <= cy <= r.y1), None)
                    st = any(r.x0 <= cx <= r.x1 and y0 + (y1 - y0) * 0.3 < r.y0 < y1 - (y1 - y0) * 0.2 for r in strikes)
                    chars.append([ch['c'], round(x0, 2), round(x1, 2), hl, st])
                    if ch['c'].strip():
                        sizes.append(s['size']); fonts.add(s['font'])
                        if 'Bold' in s['font']:
                            bold = True
            if not chars:
                continue
            text = ''.join(c[0] for c in chars)
            size = max(sizes) if sizes else 0
            heading = bool(sizes) and size >= 13.5 and all(f.startswith('Arial') for f in fonts)
            mono = bool(fonts) and all(f.startswith('RobotoMono') for f in fonts)
            out.append({'page': pn + 1, 'col': 0 if l['bbox'][0] < mid - 20 else 1, 'y': round(l['bbox'][1], 1),
                        'x0': round(l['bbox'][0], 1), 'size': size, 'heading': heading, 'mono': mono, 'bold': bold,
                        'text': text, 'chars': chars})
json.dump(out, open(sys.argv[2], 'w', encoding='utf8'), ensure_ascii=False)
print(len(out), 'lines')
