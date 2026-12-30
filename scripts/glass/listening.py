# Regenerate after print.ts. Requires Python 3.10+, reportlab and fonttools[woff].
# All the illustrations and timing data come from the native score or mixer.
import io
import json
import math
import os
from pathlib import Path

from fontTools.ttLib import TTFont as OpenType
from fontTools.varLib.instancer import instantiateVariableFont
from reportlab.lib.colors import HexColor
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen.canvas import Canvas

ROOT = Path(__file__).resolve().parents[2]
out = Path(os.environ.get('OUT', ROOT / 'glass-print'))
take = os.environ.get('TAKE', 'glass')
with (out / (take + '.xpectrum')).open('rb') as session:
    assert session.read(8) == b'XPECTR01'
    header = json.loads(session.read(int.from_bytes(session.read(4), 'little')))
score = header['project']
strips = json.loads((out / (take + '.json')).read_text())
levels = {strip['name']: [rms for _, rms in strip['data']] for strip in strips}
master = levels['Master']
returns = list(zip(*(levels[t['name']] for t in score['tracks'] if t['kind'] == 'aux')))
effect = [max(sample) for sample in returns]
clock = score['markers']
length = len(master)
starts = [round(m['time']) for m in clock] + [length]
assert len(clock) == 8 and length == 980, 'Expected the complete extended score'
events = score['clips'] + [n for t in score['tracks'] for n in t.get('instrument', {}).get('notes', [])]
studies = [next(n['start'] for n in events if n['id'].endswith(f'{i:012x}')) for i in range(0x401, 0x409)]


def font(family, weight):
    face = OpenType(ROOT / 'public' / 'launch' / 'type' / (family + '.woff2'), recalcTimestamp=False)
    instantiateVariableFont(face, {'wght': weight}, inplace=True)
    face.flavor = None
    buf = io.BytesIO()
    face.save(buf)
    buf.seek(0)
    name = family + str(weight)
    pdfmetrics.registerFont(TTFont(name, buf))
    return name


title = font('Epilogue', 895)
heavy = font('Epilogue', 765)
body = font('Manrope', 530)
bold = font('Manrope', 775)
W, H = 612, 842
paper, ink, blue = '#f8f7f3', '#171619', '#0733a4'
rule, dim, orange, teal = '#c7c8c7', '#59595e', '#c13b19', '#036860'
home = 'https://xpectrum.xiaotianfanx.com/'
studio = home + 'studio/#demo'
player = home + 'demo/'
c = Canvas(str(out / 'Listening-score.pdf'), pagesize=(W, H), invariant=True, pageCompression=1)
c.setTitle(header['title'] + ' / Listening score')
c.setAuthor('Xpectrum')
c.setSubject('Eight movements, eight variations and three ways to hear the mix')
c.setViewerPreference('DisplayDocTitle', 'true')


def line(points, color=ink, weight=1, fill=None, loop=False):
    c.setLineWidth(weight)
    c.setStrokeColor(HexColor(color))
    if fill:
        c.setFillColor(HexColor(fill))
    p = c.beginPath()
    p.moveTo(points[0][0], H - points[0][1])
    for x, y in points[1:]:
        p.lineTo(x, H - y)
    if loop:
        p.close()
    c.drawPath(p, stroke=bool(weight), fill=bool(fill))


def dot(x, y, r, color=blue):
    c.setFillColor(HexColor(color))
    c.circle(x, H - y, r, stroke=0, fill=1)


def rect(x, y, w, h, color):
    c.setFillColor(HexColor(color))
    c.rect(x, H - y - h, w, h, stroke=0, fill=1)


def text(x, y, s, size=13, face=body, color=ink, align='left', tracking=0):
    width = pdfmetrics.stringWidth(s, face, size) + max(0, len(s) - 1) * tracking
    x -= {'left': 0, 'center': width / 2, 'right': width}[align]
    assert x >= 0 and x + width <= W + 0.1, s
    c.setFillColor(HexColor(color))
    txt = c.beginText(x, H - y)
    txt.setCharSpace(tracking)
    txt.setFont(face, size)
    txt.textOut(s)
    c.drawText(txt)
    return x + width


def wrap(x, y, s, w, size=12.7, lead=17.7, limit=4):
    words = s.split()
    count = 0
    while words:
        row = words.pop(0)
        while words and pdfmetrics.stringWidth(row + ' ' + words[0], body, size) <= w:
            row += ' ' + words.pop(0)
        text(x, y + count * lead, row, size)
        count += 1
    assert count <= limit, s
    return count


def stamp(x, y, s, color=dim, align='left'):
    return text(x, y, s.upper(), 9.3, bold, color, align, 1.15)


def link(x, y, w, h, to):
    c.linkURL(to, (x, H - y - h, x + w, H - y), relative=0, thickness=0)


def arrow(x, y, color, r=7):
    line([(x, y), (x + r, y - r)], color, 1.4)
    line([(x + 1, y - r), (x + r, y - r), (x + r, y - 1)], color, 1.4)


def time(t):
    n = round(t)
    return str(n // 60) + f':{n%60:02d}'


def action(x, y, s, to, color=blue, size=13):
    end = text(x, y, s, size, bold, color)
    arrow(end + 6, y - 1, color, 0.52 * size)
    link(x - 3, y - size - 5, end - x + size + 7, size + 13, to)


def page(n, name):
    c.bookmarkPage(str(n))
    c.addOutlineEntry(name, str(n))
    rect(0, 0, W, H, paper)
    c.setLineJoin(1)
    c.setLineCap(1)
    text(38, 48, 'Xpectrum', 22, title, blue, tracking=-1.05)
    stamp(500, 46, 'Listening score', dim, 'right')
    text(572, 46, f'0{n}  /  04', 11, bold, blue, 'right')
    line([(40, 65), (572, 65)], rule, 0.62)
    line([(40, 780), (572, 780)], rule, 0.62)
    action(40, 808, 'Play the full mix', player)
    action(216, 808, 'Open in Studio', studio)
    text(572, 808, '16:20    /    Stereo', 11, bold, dim, 'right')


def vessel():
    # A family of deformed rings. A quadrupole rim mode alternates
    # between two ellipses, with a weaker third mode at its lip.
    for i in range(89):
        t = i / 88
        h = 307 + 219 * (1 - t)
        r = 11 + 186 * (math.sin(t * 1.91) ** 0.67)
        amplitude = t**2 * 0.17
        pts = []
        for k in range(161):
            a = math.tau * k / 160
            b = r * (1 + amplitude * (math.sin(2 * a + 8 * t) + 0.41 * math.sin(3 * a - 5 * t)))
            x = 302 + b * math.cos(a) + 26 * math.sin((1 - t) * 5.3)
            y = h + 0.238 * b * math.sin(a) - t**2 * 27 * math.cos(a + 0.67) - t**2 * 14 * math.cos(3 * a + 7 * t)
            pts.append((round(x, 1), round(y, 1)))
        line(pts, blue, 0.55 if i != 88 else 1.65)
    for j in range(16):
        a = math.tau * j / 16
        line(
            [
                (280 + 11 * math.cos(a), 526 + 2 * math.sin(a)),
                (279 + 5 * math.cos(a), 549),
                (278 + 6 * math.cos(a), 570),
                (278 + 12 * math.cos(a), 577),
            ],
            blue,
            0.6,
        )
    for j in range(19):
        r = 12 + j * 5
        c.setStrokeColor(HexColor(blue))
        c.setLineWidth(0.61)
        c.ellipse(278 - r, H - (577 + 1.07 * j) - 0.18 * r, 278 + r, H - (577 + 1.07 * j) + 0.18 * r)
    for k in range(5):
        x = 348 + (4 - k) * 1.6
        y = 244 + k * 16
        dot(x, y, 1.2 + (k**1.52) * 0.86, orange)
    for i in range(4):
        r = 16 + i * 12
        c.setStrokeColor(HexColor(orange))
        c.setLineWidth(0.92)
        c.ellipse(347 - r, H - 322 - 0.19 * r, 347 + r, H - 322 + 0.19 * r)


def level(x):
    return max(0, min(1, (20 * math.log10(x + 1e-10) + 57) / 51))


def profile(x, y, w, h, index):
    first, stop = starts[index : index + 2]
    step = w / (stop - first)
    for i in range(first, stop):
        a = x + step * (i - first + 0.5)
        line([(a, y), (a, y - h * level(master[i]))], blue, max(0.55, step * 0.75))
        if effect[i] > 0.00001:
            line([(a, y + 1), (a, y + 1 + h * level(effect[i]))], orange, max(0.55, step * 0.75))
    line([(x, y), (x + w, y)], paper, 1.45)
    p = x + (studies[index] - first) * step
    line([(p, y - h), (p, y + h)], ink, 0.76)
    line([(p - 3, y - h - 5), (p + 3, y - h - 5), (p, y - h - 1)], ink, 0, ink, True)
    text(x, y + h + 11, time(first), 9.5, bold, dim)
    text(x + w, y + h + 11, time(stop), 9.5, bold, dim, 'right')
    link(x, y - h - 6, w, 2 * h + 22, studio + f'/{index+1}/variation')


def artwork():
    text(37, 147, 'The Weather', 72, title, ink, tracking=-2.8)
    text(37, 218, 'Inside Glass', 72, title, blue, tracking=-2.8)
    vessel()


page(1, 'The Weather Inside Glass')
artwork()
text(40, 666, 'A hand taps a glass to see how much water is left.', 18, heavy, ink, tracking=-0.48)
text(40, 690, 'Someone taps back.', 18, heavy, ink, tracking=-0.48)
text(40, 737, 'Eight movements for breath, glass, piano, cello, bass clarinet and electronics.', 13, body)
text(40, 756, 'Choose a time on the following pages to open that passage in the editable score.', 13, body)
c.showPage()
rows = [
    (
        'Filling the glass',
        'Water climbs the neck. Each knock falls a little further in pitch. Follow the wet finger around the rim until it becomes hard to say where the glass ends and a reed begins.',
    ),
    (
        'A third voice',
        'A piano and a cello keep coming home to the same bass. One player leaves a phrase open. From the far side of the room, a bass clarinet answers in the other player’s place.',
    ),
    (
        'Table for two',
        'One hand counts to thirteen. The other counts to five, comes in late and steals a beat. Listen to what takes the place of the snare. For a moment, somebody has to stop to breathe.',
    ),
    (
        'Twenty-one lights',
        'A drawing takes over from the paper motor. Its white specks fall as drops. Each drop has a pitched shadow across the room. The glass traces the outline while the water plays the dots.',
    ),
    (
        'Behind the pane',
        'One breath takes its time. The other keeps arriving too soon. At 9:42 almost everything falls away. How close is the person you can still hear?',
    ),
    (
        'A line in pieces',
        'The clock slows while the players pass a tune between them twice, then three times as fast. Try following only the left side of the room. How much of the line can you still sing?',
    ),
    (
        'Inside the break',
        'Four chords. A glass breaks. A single second opens into a minute. First the fragments ring, then the hands at the table play the rhythm of their fall. Rain takes it from there.',
    ),
    (
        'Meeting on D',
        'The piano remembers the spacing of the fracture. Cello and bass clarinet trade sides and find the same D. Two people finish breathing out together. Stay with the last high A.',
    ),
]
# A lightweight listening copy. Derive every marker, variation and pair
# of display levels from this print. No analysis or session on the listener.
captions = [
    'A hand taps a glass to see how much water is left. Someone taps back.',
    'The piano leaves a phrase open. A bass clarinet answers in the cello’s place.',
    'One hand counts to thirteen, the other to five. A breath steals a beat.',
    'Lights in a drawing fall as drops. Each rings on the far side of the room.',
    'One breath keeps arriving too soon. At 9:42 a single gasp fills the room.',
    'The clock slows as the tune travels between players twice, then three times as fast.',
    'A glass breaks in place of the fifth chord. The rain learns the rhythm of the pieces.',
    'The piano remembers the fracture. Cello and clarinet trade places and meet on D.',
]
cues = [
    dict(name=m['name'], start=starts[i], note=captions[i], variation=rows[i][0], at=round(studies[i], 3))
    for i, m in enumerate(clock)
]
readings = next(s['data'] for s in strips if s['name'] == 'Master')
peak = max(pair[0] for pair in readings)
# One peak and RMS pair per second. A power curve keeps
# quiet attacks visible while preserving the exact location of pauses.
envelope = [round(100 * (v / peak) ** 0.76) for pair in readings for v in pair]
(out / 'album.js').write_text(
    '// Generated by scripts/glass/listening.py from the Console mix.\n'
    'export const cues = ' + json.dumps(cues, ensure_ascii=False, indent=2) + ';\n'
    'export const envelope = ' + json.dumps(envelope, separators=(',', ':')) + ';\n',
    encoding='utf8',
)

for side, name in enumerate(['From a rim to a room', 'Two clocks, one breath']):
    page(2 + side, name)
    text(38, 129, name, 39.5, title, ink, tracking=-1.54)
    dot(44, 157, 3.2, blue)
    text(54, 161, 'Mix', 11, bold, blue)
    dot(97, 157, 3.2, orange)
    text(107, 161, 'Strongest return', 11, bold, orange)
    line([(232, 151), (232, 162)], ink, 0.85)
    text(240, 161, 'Variation', 11, bold)
    text(572, 161, 'Level per second, on the same dB scale', 10.4, body, dim, 'right')
    for row in range(4):
        i = side * 4 + row
        top = 186 + row * 147
        line([(40, top), (572, top)], rule, 0.6)
        numeral, main = clock[i]['name'].split(' · ')
        stage = studio + '/' + str(i + 1)
        stamp(40, top + 27, numeral, dim)
        text(78, top + 29, main, 20.5, heavy, ink, tracking=-0.53)
        action(40, top + 53, time(starts[i]), stage, blue, 12.5)
        action(111, top + 53, time(studies[i]) + '    ' + rows[i][0], stage + '/variation', teal, 12.5)
        wrap(40, top + 77, rows[i][1], 322, 12, 16.1, 4)
        profile(388, top + 70, 184, 43, i)
    c.showPage()

page(4, 'Three listening experiments')
text(38, 129, 'The room is a player', 42, title, ink, tracking=-1.62)
text(40, 159, 'Open a passage, change one thing, then undo it while the music plays.', 13.5)


def experiment(y, tit, i, label, lines):
    line([(40, y), (572, y)], rule, 0.6)
    text(40, y + 37, tit, 22, heavy, ink, tracking=-0.65)
    action(40, y + 62, time(studies[i]) + '    ' + label, studio + '/' + str(i + 1) + '/variation', teal)
    wrap(40, y + 89, lines, 270, 12.6, 17.1, 5)


experiment(
    186,
    'Give the wall a pitch',
    0,
    'Resonator',
    'Mute Singing wall, leaving the water and breath in place. Bring it back. The wall can carry a note across a gap in the playing. In the guide, open Resonator to see where the four modes ring.',
)
experiment(
    380,
    'Count the pieces',
    6,
    'Slow motion',
    'Listen to the first break, then open Slow motion. One fragment now lasts almost seven times as long. Try a faster setting. Listen for these eleven uneven attacks again in the piano after 14:44.',
)
experiment(
    574,
    'Meet in the centre',
    7,
    'Reed pan',
    'Follow the pan of the bass clarinet against the cello. Just after 15:41 both reach the centre on D. Disable the clarinet’s pan curve and listen again. The notes still meet. Do the players?',
)

# The four resonances for an example strike (exactly harmonic vs a wineglass).
x = 349
w = 222
stamp(x, 218, 'One strike, four modes')
for k, ratios in enumerate([[1, 2, 3, 4], [1, 1563 / 630, 2927 / 630, 4640 / 630]]):
    a = 267 + 56 * k
    line([(x, a), (x + w, a)], rule, 0.75)
    text(x, a + 14, ('Harmonic', 'Glass')[k], 10.5, bold, dim)
    for i, f in enumerate(ratios):
        b = x + w * f / 8
        v = a - 26 + 3.6 * i
        col = blue if not k else orange
        line([(b, a), (b, v)], col, 1.9)
        dot(b, v, 3.1, col)
    text(x + w, a + 14, '1× – 8× frequency', 9.8, body, dim, 'right')
# Impact intervals measured from the opening break, in seconds.
stamp(x, 412, 'A fracture in slow motion')
impacts = [0, 0.15, 0.395, 0.505, 0.63, 0.755, 0.845, 0.92, 1.055, 1.15, 1.31]


def strokes(y, dt, label, color):
    line([(x, y), (x + w, y)], rule, 0.65)
    for t in impacts:
        tx = x + w * t * dt / (1.31 * 6.74)
        line([(tx, y), (tx, y - 22)], color, 1.68)
    text(x, y + 14, label, 10.5, bold, dim)


strokes(454, 1, '1.31 s   /   Original impacts', orange)
strokes(508, 6.74, '8.83 s   /   Stretched spacing', blue)

stamp(x, 606, 'Pan    /    14:44 to 15:52')
y = 680
for dy, s in [(-34, 'L'), (0, 'C'), (34, 'R')]:
    text(x, dy + y + 3, s, 10, bold, dim)
    line([(x + 16, y + dy), (x + w, y + dy)], rule, 0.68)


def coords(t):
    return x + 16 + (w - 16) * (t - 884) / 68


for key, color in [('106', blue), ('11e', orange)]:
    strip = next(t['mix'] for t in score['tracks'] if t['id'].endswith('000000000' + key))
    lane = strip['curves']['pan']
    points = [
        (coords(pt['time']), y + (strip['pan'] + pt['value']) * 0.6) for pt in lane if 884 <= pt['time'] <= 952
    ]
    line(points, color, 2)
    for px, py in points:
        dot(px, py, 2.1, color)
px = coords(941)
line([(px, 640), (px, 717)], ink, 0.85)
dot(px, y, 3.3, ink)
text(px, 633, '15:41', 10, bold, ink, 'center')
dot(x + 20, 741, 3, blue)
text(x + 29, 745, 'Cello', 10.8, bold, blue)
dot(x + 91, 741, 3, orange)
text(x + 100, 745, 'Bass clarinet', 10.8, bold, orange)
c.showPage()
c.save()

# Reuse the vector drawing on a square sleeve for the chaptered MP3.
c = Canvas(str(out / 'Sleeve.pdf'), pagesize=(W, W), invariant=True, pageCompression=1)
c.setTitle(header['title'])
c.setAuthor('Xpectrum')
c.setLineJoin(1)
c.setLineCap(1)
c.translate(0, W - H + 49)
rect(0, 0, W, H, paper)
artwork()
c.save()
