import { ease, mix, fit, thread } from './thread.js';

// Measure the untransformed panels only on layout changes. No layout reads in
// the animation path. Stage origins align with the canvas below the header.
function box(element) {
  let x = 0,
    y = 0;
  for (let el = element; el && !el.classList.contains('stage'); el = el.offsetParent) {
    x += el.offsetLeft;
    y += el.offsetTop;
  }
  return { x, y, w: element.offsetWidth, h: element.offsetHeight };
}
const $ = (selector) => document.querySelector(selector);

function geometry() {
  const hero = box($('#intro .copy'));
  const band = box($('.band'));
  const tracks = box($('.mix-time'));
  const scope = box($('.scope'));
  const request = box($('.prompt'));
  const review = box($('.review'));
  const screen = box($('.screen'));
  const portrait = getComputedStyle($('#intro .stage')).flexDirection === 'column';
  return { band, tracks, scope, request, review, screen, portrait, heroBottom: hero.y + hero.h };
}

// A rest on each side of a chapter lets visitors stop and work the controls
// without having to hit an exact scroll position.
export function phase(value) {
  const stop = Math.floor(value);
  const local = value - stop;
  return stop + ease(local, stop === 0 ? 0.025 : 0.175, stop === 4 ? 0.96 : 0.825);
}

function pose(node, opacity, x = 0, y = 0, scale = 1, degrees = 0) {
  node.style.opacity = opacity;
  node.style.transform =
    x || y || scale !== 1 || degrees
      ? 'translate3d(' + x + 'px,' + y + 'px,0) rotate(' + degrees + 'deg) scale(' + scale + ')'
      : '';
}

export class Motion {
  constructor(chapters) {
    this.chapters = chapters;
    this.tape = $('#thread');
    this.iris = $('#iris');
    this.copies = chapters.map((el) => el.querySelector('.copy'));
    this.graph = $('.frequency');
    this.tray = $('#editor .controls');
    this.mix = $('.mixer');
    this.rows = [...document.querySelectorAll('.track')];
    this.scope = $('.scope');
    this.request = $('.request');
    this.review = $('.review');
    this.screen = $('.screen');
    this.filmAction = $('.film-action');
  }

  layout(enabled, demos) {
    this.enabled = enabled;
    this.prev = -1;
    this.g = geometry();
    const { band, tracks } = this.g;
    band.head = band.x + (band.w * demos[1].loop.position) / 2.5;
    tracks.head = tracks.x + (tracks.w * demos[2].loop.position) / 8;
    if (enabled) {
      this.surface = fit(this.tape);
    } else {
      this.chapters.forEach((panel, i) => {
        panel.classList.remove('on');
        panel.inert = false;
        panel
          .querySelectorAll('.copy,.frequency,.controls,.mixer,.track,.scope,.request,.review,.screen,.film-action')
          .forEach((el) => {
            for (const key of ['opacity', 'transform', 'clipPath']) el.style[key] = '';
          });
        const still = panel.querySelector('.still');
        if (still) thread(fit(still), this.g, i, 1);
      });
    }
  }

  draw(p, t, px, py, impulse, demos) {
    if (!this.enabled) return;
    const { g, surface } = this;
    if (this.prev !== p) {
      this.compose(p);
      this.prev = p;
    }
    g.band.head = g.band.x + (g.band.w * demos[1].loop.position) / 2.5;
    g.tracks.head = g.tracks.x + (g.tracks.w * demos[2].loop.position) / 8;
    thread(surface, g, p, t, px, py, impulse);
  }

  compose(p) {
    const { w, h } = this.surface;
    const g = this.g;
    const enter = Math.floor(p),
      exit = Math.ceil(p);
    this.chapters.forEach((el, i) => {
      const on = i === enter || i === exit;
      el.classList.toggle('on', on);
      el.inert = Math.abs(i - p) > 0.32;
    });
    const [intro, editor, consoleCopy, meters, agent, film] = this.copies;
    const flow = ease(p, 2.08, 2.76) * (1 - ease(p, 3.18, 3.73));
    if (flow === 0) this.iris.style.clipPath = 'circle(0% at 100% 100%)';
    else if (flow === 1) this.iris.style.clipPath = 'none';
    else {
      const toward = p > 3 ? g.request : g.scope;
      const cx = mix(p > 3 ? w / 2 : w * 0.91, toward.x + toward.w / 2, flow);
      const cy = mix(p > 3 ? h / 2 : h * 0.81, toward.y + toward.h / 2, flow);
      const radius = Math.hypot(Math.max(cx, w - cx), Math.max(cy, h - cy));
      this.iris.style.clipPath = 'circle(' + radius * flow + 'px at ' + cx + 'px ' + cy + 'px)';
    }

    if (p < 1) {
      const fold = ease(p, 0, 0.43);
      pose(intro, 1 - fold, -w * 0.06 * fold, -h * 0.105 * fold, 1 - fold * 0.06);
    }
    if (p > 0 && p < 2) {
      const reveal = ease(p, 0.37, 0.94);
      const fade = ease(p, 1, 1.38);
      const scan = ease(p, 0.49, 1);
      pose(editor, reveal * (1 - fade), 0, h * (0.12 * (1 - reveal) - 0.12 * fade));
      pose(this.tray, scan * (1 - fade), 0, h * (0.11 * (1 - scan) + 0.12 * fade));
      const split = ease(p, 1, 1.55);
      pose(this.graph, (1 - split) * ease(p, 0.35, 0.72), -w * 0.085 * split, 0, 1 - 0.17 * split);
      // Unfurl from the exact frequency the filaments have converged on.
      const cut = (1 - scan) * 100;
      this.graph.style.clipPath = cut ? 'inset(' + cut * 0.796 + '% 0 ' + cut * 0.204 + '% 0)' : '';
    }
    if (p > 1 && p < 3) {
      const rise = ease(p, 1.43, 2);
      const leave = ease(p, 2, 2.36);
      pose(consoleCopy, rise * (1 - leave), w * (0.083 * (1 - rise) + 0.05 * leave), h * 0.11 * leave);
      pose(this.mix, ease(p, 1.36, 1.82) * (1 - leave), -w * 0.08 * leave, 0, 1 - 0.06 * leave);
      this.rows.forEach((row, i) => {
        const r = ease(p, 1.28 + i * 0.065, 1.79 + i * 0.065);
        pose(row, r, -w * 0.075 * (1 - r), h * (1.5 - i) * 0.1 * (1 - r));
      });
    }
    if (p > 2 && p < 4) {
      const grow = ease(p, 2.22, 3),
        fade = ease(p, 3, 3.5);
      const title = ease(p, 2.51, 2.97);
      const out = ease(p, 3, 3.29);
      pose(meters, title * (1 - out), w * 0.065 * (title - 1 - out), h * 0.063 * (1 - title - out));
      pose(
        this.scope,
        ease(p, 2.26, 2.64) * (1 - fade),
        -w * 0.14 * fade,
        h * 0.04 * (1 - grow),
        (0.22 + 0.78 * grow) * (1 - fade * 0.82),
        (grow - 1) * 34 - fade * 32,
      );
    }
    if (p > 3 && p < 5) {
      const grow = ease(p, 3.55, 4),
        exit = ease(p, 4, 4.37);
      pose(agent, grow * (1 - exit), 0, h * (0.07 * (1 - grow) - 0.12 * exit));
      const a = ease(p, 3.44, 3.97),
        b = ease(p, 3.5, 4);
      const collapse = ease(p, 4, 4.55);
      pose(this.request, a * (1 - collapse), w * 0.08 * (1 - a - collapse), 0, 0.91 + 0.09 * a);
      pose(this.review, b * (1 - collapse), -w * 0.08 * (1 - b - collapse), 0, 0.91 + 0.09 * b);
    }
    if (p > 4) {
      const rise = ease(p, 4.37, 4.94);
      const reveal = ease(p, 4.37, 5);
      pose(film, rise, 0, h * 0.1 * (1 - rise));
      pose(this.filmAction, rise, 0, h * 0.08 * (1 - rise));
      pose(this.screen, reveal, 0, h * 0.08 * (1 - reveal), 0.81 + 0.19 * reveal);
      this.screen.style.clipPath = reveal < 1 ? 'inset(' + (1 - reveal) * 45 + '% 0 round 10px)' : '';
    }
  }
}
