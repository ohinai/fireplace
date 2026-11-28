import type { Detail } from '../config';
import { add, cross, normalize, scale, sub, type Vec3 } from '../math';
import { arcTube, disc } from './furniture';
import { MAT, type MeshBuilder, type UV } from './geometry';
import { frustum, random } from './props';

// Christmas in the sitting room: a fir tree hung with fairy lights and glass baubles, a star on
// top and presents under it; a garland of fir along the mantel, with lights, berries and bows;
// stockings hung from it; a poinsettia on the hearth.
//
// The fir is built of sprays: each branch a strip (two, crossed, on the tree) on which the shader
// draws the branch, its twigs and every needle (MAT.fir), so that close up it is needles and not
// polygons. The fairy lights' glow on the needles round them is worked out here, once, and kept
// in the vertices: it costs nothing to draw.

/** A fairy light: where its bulb is, how bright (1 as usual), and where it is in its twinkling (0..1). */
interface Bulb {
  pos: Vec3;
  bright: number;
  phase: number;
}

const WARM_WHITE: Vec3 = [1, 0.7, 0.36];
const BULB_RADIUS = 0.0065;
const RED: Vec3 = [0.46, 0.025, 0.035];
const GOLD: Vec3 = [0.62, 0.43, 0.13];
const PEARL: Vec3 = [0.66, 0.62, 0.55];

// A spray's twigs (as firSpray in furnishings.wgsl, which draws them): they leave the branch at
// this slant, the longest of them this share of the branch's length; and a needle's length (m).
const TWIG = { cos: 0.64, sin: 0.77, reach: 0.4 };
const NEEDLE = 0.016;
const twigLength = (q: number) => TWIG.reach * Math.min(1, 3 * q + 0.3) * Math.pow(Math.max(1 - q, 0), 0.85);

/** How far a spray's twigs reach to either side, a share `t` of the way along it (as a share of its length). */
const SPRAY_WIDTH = Array.from({ length: 13 }, (_, i) => {
  const t = i / 12;
  let w = 0;
  for (let q = 0; q <= t; q += 0.01) if (q + twigLength(q) * TWIG.cos >= t) w = Math.max(w, ((t - q) * TWIG.sin) / TWIG.cos);
  return w;
});
function sprayWidth(t: number): number {
  const x = Math.min(Math.max(t, 0), 1) * 12;
  const i = Math.min(Math.floor(x), 11);
  return SPRAY_WIDTH[i] + (SPRAY_WIDTH[i + 1] - SPRAY_WIDTH[i]) * (x - i);
}

/**
 * The light the fairy lights near a point throw on it (about 1 right beside one): needles are
 * thin, and glow whichever side of them the bulb is.
 */
function fairyGlow(bulbs: Bulb[], p: Vec3, n: Vec3): number {
  const R2 = 0.032 * 0.032;
  let g = 0;
  for (const b of bulbs) {
    const dx = b.pos[0] - p[0], dy = b.pos[1] - p[1], dz = b.pos[2] - p[2];
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 > 0.07) continue;
    const facing = 0.55 + 0.45 * (Math.abs(n[0] * dx + n[1] * dy + n[2] * dz) / Math.sqrt(d2 + 1e-9));
    g += (b.bright * facing * R2) / (d2 + R2);
  }
  return g;
}

/** A branch: from `base` it sets out along `f` (level), rising at angle `e0`, at `e1` by its tip, `len` long. */
interface Branch {
  base: Vec3;
  f: Vec3;
  up: Vec3;
  len: number;
  e0: number;
  e1: number;
}

/** The point a share `t` of the way along a branch, and which way the branch runs there. */
function along(b: Branch, t: number): { p: Vec3; d: Vec3; n: Vec3 } {
  const steps = 8;
  let p = b.base;
  const dir = (s: number): Vec3 => {
    const e = b.e0 + (b.e1 - b.e0) * Math.min(s, 1);
    return add(scale(b.f, Math.cos(e)), scale(b.up, Math.sin(e)));
  };
  for (let i = 0; i < steps; i++) p = add(p, scale(dir(((i + 0.5) / steps) * t), (b.len * t) / steps));
  const e = b.e0 + (b.e1 - b.e0) * Math.min(t, 1);
  return { p, d: dir(t), n: add(scale(b.f, -Math.sin(e)), scale(b.up, Math.cos(e))) };
}

/**
 * A spray of fir along a branch: a strip as wide as its twigs reach (lying flat, or turned by
 * `roll` about the branch), for the shader to draw the needles on (uv: across and along, in m; extra: the fairy
 * lights' glow there, how deep in the tree it is (0 at the trunk, 1 out in the open), the
 * branch's length).
 */
function spray(m: MeshBuilder, b: Branch, segments: number, roll: number, glow: (p: Vec3, n: Vec3) => number, depth: (p: Vec3) => number) {
  const side = normalize(cross(b.f, b.up));
  const [cr, sr] = [Math.cos(roll), Math.sin(roll)];
  const total = b.len + NEEDLE * 0.8;
  const rows: { p: Vec3[]; n: Vec3; u: number[]; v: number; extra: Vec3[] }[] = [];
  for (let i = 0; i <= segments; i++) {
    const t = ((i / segments) * total) / b.len;
    const { p, n } = along(b, t);
    const across = add(scale(side, cr), scale(n, sr));
    const face = add(scale(side, -sr), scale(n, cr));
    const hw = Math.max(b.len * sprayWidth(t), 0.002) + NEEDLE;
    const pts = [add(p, scale(across, -hw)), p, add(p, scale(across, hw))];
    rows.push({ p: pts, n: face, u: [-hw, 0, hw], v: t * b.len, extra: pts.map((q) => [glow(q, face), depth(q), b.len]) });
  }
  const before = m.extra;
  for (let i = 0; i < segments; i++) {
    for (let j = 0; j < 2; j++) {
      const corners: [number, number][] = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j], [i + 1, j + 1], [i, j + 1]];
      for (const [r, c] of corners) {
        const row = rows[r];
        m.extra = row.extra[c];
        m.vertex(row.p[c], row.n, [row.u[c], row.v], MAT.fir);
      }
    }
  }
  m.extra = before;
}

/** A glass bauble hanging at `at` (its middle), with a little gilt cap: `glow` is the fairy lights' light on it. */
function bauble(m: MeshBuilder, at: Vec3, r: number, colour: Vec3, glow: number, seed: number, fine: boolean) {
  m.with(colour, () => m.ellipsoid(at, [r, r, r], MAT.bauble, fine ? 10 : 7, fine ? 16 : 11, [glow, seed]));
  m.cylinder([at[0], at[1] + r * 0.93, at[2]], [at[0], at[1] + r * 0.93 + 0.009, at[2]], r * 0.24, MAT.brass, { segments: 8, capMat: MAT.brass });
}

/** A five-pointed star, faceted, facing +z and -z, in gold. */
function star(m: MeshBuilder, centre: Vec3, outer: number, inner: number, thick: number) {
  const rim: Vec3[] = [];
  for (let i = 0; i < 10; i++) {
    const a = Math.PI / 2 + (i / 10) * Math.PI * 2;
    const r = i % 2 === 0 ? outer : inner;
    rim.push([centre[0] + Math.cos(a) * r, centre[1] + Math.sin(a) * r, centre[2]]);
  }
  m.with(GOLD, () => {
    for (const z of [1, -1]) {
      const hub: Vec3 = [centre[0], centre[1], centre[2] + (z * thick) / 2];
      for (let i = 0; i < 10; i++) {
        const [p, q] = [rim[i], rim[(i + 1) % 10]];
        let n = normalize(cross(sub(p, hub), sub(q, hub)));
        if (n[2] * z < 0) n = scale(n, -1);
        for (const v of [hub, p, q]) m.vertex(v, n, [1.4, i + 3 * z], MAT.bauble);
      }
    }
  });
}

/**
 * A Christmas tree standing at the origin: a fir in a wicker basket, as tall as a tall person,
 * its branches in whorls up the trunk (drooping a little below, their tips turned up; reaching
 * up near the top), fairy lights along them, baubles hanging from them, a star on its leader.
 * Furnished: fewer lights and baubles, coarser sprays.
 */
export function christmasTree(m: MeshBuilder, detail: Detail) {
  const rnd = random(1225);
  const full = detail === 'high';
  const HEIGHT = 1.86; // to the tip of its leader
  const FIRST = 0.4; // its lowest branches
  const REACH = 0.56; // how far they reach
  const reach = (y: number) => REACH * Math.pow(Math.max(0, 1 - (y - FIRST) / (HEIGHT - FIRST)), 0.8);
  const up: Vec3 = [0, 1, 0];

  // The basket it stands in, and its trunk.
  m.lathe([0, 0, 0], [[0, 0], [0.2, 0], [0.215, 0.02], [0.24, 0.2], [0.252, 0.27], [0.262, 0.285], [0.255, 0.3], [0.24, 0.29], [0.23, 0.27], [0, 0.27]], MAT.wicker, 36);
  m.with([0.27, 0.2, 0.15], () => frustum(m, [0, 0.2, 0], [0, HEIGHT - 0.2, 0], 0.036, 0.008, 8, MAT.bark));

  // The branches: whorls of them up the trunk, fewer and shorter toward the top, and shorter
  // ones between the whorls.
  const whorls: Branch[] = [];
  const between: Branch[] = [];
  let y = FIRST;
  let turn = 0;
  while (y < HEIGHT - 0.2) {
    const th = (y - FIRST) / (HEIGHT - FIRST);
    const n = Math.round(10 - 5 * th);
    const gap = 0.15 - 0.05 * th;
    turn += 0.7 + rnd();
    for (let j = 0; j < n; j++) {
      const a = turn + ((j + 0.4 * (rnd() - 0.5)) / n) * Math.PI * 2;
      const f: Vec3 = [Math.cos(a), 0, Math.sin(a)];
      whorls.push({ base: [f[0] * 0.02, y + 0.02 * (rnd() - 0.5), f[2] * 0.02], f, up, len: reach(y) * (0.86 + 0.24 * rnd()), e0: -0.12 + 0.85 * Math.pow(th, 1.3) + 0.1 * (rnd() - 0.5), e1: 0.3 + 0.35 * th });
    }
    const n2 = Math.round(n * (full ? 1 : 0.7));
    for (let j = 0; j < n2; j++) {
      const a = rnd() * Math.PI * 2;
      const f: Vec3 = [Math.cos(a), 0, Math.sin(a)];
      const at = y + gap * (0.3 + 0.4 * rnd());
      between.push({ base: [f[0] * 0.02, at, f[2] * 0.02], f, up, len: reach(at) * (0.45 + 0.3 * rnd()), e0: 0.1 + 0.7 * th + 0.2 * (rnd() - 0.5), e1: 0.35 + 0.3 * th });
    }
    y += gap;
  }
  // Deep inside, where the branches thin out and little light gets: sprays hanging down round
  // the trunk, so that the tree is not seen through.
  const inner: Branch[] = [];
  for (let at = FIRST + 0.2; at < HEIGHT - 0.32; at += 0.16) {
    for (let j = 0; j < 8; j++) {
      const a = (j / 8) * Math.PI * 2 + at * 9;
      const f: Vec3 = [Math.cos(a), 0, Math.sin(a)];
      inner.push({ base: [f[0] * 0.02, at + 0.1, f[2] * 0.02], f, up, len: reach(at) * (0.56 + 0.14 * rnd()) + 0.04, e0: -0.7, e1: -1.0 });
    }
  }
  // Its leader, straight up.
  const leader: Branch = { base: [0, HEIGHT - 0.26, 0], f: [1, 0, 0], up, len: 0.26, e0: Math.PI / 2, e1: Math.PI / 2 };

  // Fairy lights along the branches (two on the long ones), each resting on its spray.
  const bulbs: Bulb[] = [];
  const light = (b: Branch, t: number) => {
    const { p } = along(b, t + 0.08 * (rnd() - 0.5));
    bulbs.push({ pos: add(p, [0, 0.012, 0]), bright: 0.8 + 0.4 * rnd(), phase: rnd() });
  };
  for (const b of whorls) {
    if (b.len > 0.3) light(b, 0.5);
    light(b, b.len > 0.3 ? 0.9 : 0.8);
  }
  if (full) for (const b of between) light(b, 0.8);

  const glow = (p: Vec3, n: Vec3) => fairyGlow(bulbs, p, n);
  const depth = (p: Vec3) => Math.min(1, Math.hypot(p[0], p[2]) / (reach(Math.min(p[1], HEIGHT - 0.3)) * 0.9 + 0.05));
  const segments = full ? 6 : 4;
  // (Each branch is three sprays, or two, fanned about it: a fir's needles stand all round its
  // twigs, and from no side is a branch a flat thing seen on edge.)
  for (const b of [...whorls, leader]) for (const roll of [0, 1.05, -1.05]) spray(m, b, segments, roll + 0.3 * (rnd() - 0.5), glow, depth);
  for (const b of between) for (const roll of [0.7, -0.7]) spray(m, b, segments, roll + 0.3 * (rnd() - 0.5), glow, depth);
  for (const b of inner) spray(m, b, 3, 0, glow, depth);
  for (const b of bulbs) m.fairy(b.pos, BULB_RADIUS, b.bright, b.phase, WARM_WHITE);

  // Baubles hanging from the branches' ends: red, gold and pearl, bigger lower down.
  whorls.forEach((b, i) => {
    if (rnd() > (full ? 0.5 : 0.36)) return;
    const { p } = along(b, 0.82 + 0.12 * rnd());
    const th = (p[1] - FIRST) / (HEIGHT - FIRST);
    const r = 0.021 + 0.012 * (1 - th) + 0.004 * rnd();
    const at: Vec3 = [p[0], p[1] - r - 0.016, p[2]];
    const pick = rnd();
    bauble(m, at, r, pick < 0.45 ? RED : pick < 0.8 ? GOLD : PEARL, 0.35 + 0.65 * Math.min(1, fairyGlow(bulbs, at, [0, 1, 0]) * 2.5), i, full);
  });
  star(m, [0, HEIGHT + 0.045, 0], 0.095, 0.04, 0.034);
  m.fairy([0, HEIGHT + 0.045, 0.03], 0.012, 1.3, 0.3, WARM_WHITE);
}

/**
 * A garland of fir along the points `through` (it hangs in a swag between each two, `sag` deep,
 * and bulges `out` toward +z), a tail `tail` long hanging from each end: sprigs of fir all along
 * it, fairy lights among them, red berries in threes.
 */
export function garland(m: MeshBuilder, through: Vec3[], sag: number, out: number, tail: number, detail: Detail) {
  const rnd = random(2512);
  // Its line, a point every few millimetres.
  const line: Vec3[] = [];
  const first = through[0];
  const last = through[through.length - 1];
  const hang = (from: Vec3, side: number, t: number): Vec3 => [from[0] + side * (0.035 * Math.sin(t * 1.6) + 0.02), from[1] - tail * t - 0.02, from[2] + 0.02 * Math.sin(t * 2.4)];
  for (let i = 40; i > 0; i--) line.push(hang(first, -1, i / 40));
  for (let k = 0; k + 1 < through.length; k++) {
    const [a, b] = [through[k], through[k + 1]];
    for (let i = 0; i < 60; i++) {
      const s = i / 60;
      const dip = 4 * s * (1 - s);
      line.push([a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s - sag * dip, a[2] + (b[2] - a[2]) * s + out * dip]);
    }
  }
  line.push(last);
  for (let i = 1; i <= 40; i++) line.push(hang(last, 1, i / 40));
  // The same line, a point every `step` along it.
  const walk = (step: number): { p: Vec3; d: Vec3 }[] => {
    const pts: { p: Vec3; d: Vec3 }[] = [];
    let want = 0;
    let run = 0;
    for (let i = 0; i + 1 < line.length; i++) {
      const seg = sub(line[i + 1], line[i]);
      const len = Math.hypot(...seg);
      while (want <= run + len) {
        pts.push({ p: add(line[i], scale(seg, (want - run) / len)), d: normalize(seg) });
        want += step;
      }
      run += len;
    }
    return pts;
  };
  const round = (d: Vec3, a: number): Vec3 => {
    let u = cross(d, [0, 0, 1]);
    u = Math.hypot(...u) < 0.1 ? [1, 0, 0] : normalize(u);
    const v = cross(d, u);
    return add(scale(u, Math.cos(a)), scale(v, Math.sin(a)));
  };

  const bulbs: Bulb[] = walk(0.062).map(({ p, d }) => ({ pos: add(p, scale(round(d, rnd() * 6.3), 0.022 + 0.012 * rnd())), bright: 0.8 + 0.4 * rnd(), phase: rnd() }));
  const glow = (p: Vec3, n: Vec3) => fairyGlow(bulbs, p, n);
  const sprigs = detail === 'low' ? 2 : 3;
  walk(0.013).forEach(({ p, d }, i) => {
    for (let k = 0; k < sprigs; k++) {
      // Each sprig lies along the garland, one way or the other, standing off from it a little.
      const outward = round(d, rnd() * Math.PI * 2);
      const way = (i + k) % 2 === 0 ? 1 : -1;
      const lean = 0.25 + 0.45 * rnd();
      const f = normalize(add(scale(d, way * Math.cos(lean)), scale(outward, Math.sin(lean))));
      const roll = round(f, rnd() * Math.PI * 2);
      spray(m, { base: add(p, scale(outward, 0.004)), f, up: roll, len: 0.05 + 0.035 * rnd(), e0: 0, e1: 0.25 }, 2, 0, glow, () => 0.75 + 0.25 * rnd());
    }
  });
  for (const b of bulbs) m.fairy(b.pos, BULB_RADIUS, b.bright, b.phase, WARM_WHITE);
  // Berries, in threes.
  m.with([0.5, 0.02, 0.03], () => {
    for (const { p, d } of walk(0.17)) {
      const c = add(p, scale(round(d, rnd() * 6.3), 0.03));
      for (let k = 0; k < 3; k++) {
        const a = (k / 3) * Math.PI * 2 + rnd();
        m.ellipsoid(add(c, [Math.cos(a) * 0.008, Math.sin(a) * 0.008, 0.012 * rnd()]), [0.0065, 0.0065, 0.0065], MAT.ceramic, 5, 8);
      }
    }
  });
}

/**
 * Christmas at the foot of the candles on a hearth: sprigs of fir laid round them (about `at`,
 * on the stone), berries among them, and a few baubles.
 */
export function hearthSprigs(m: MeshBuilder, at: Vec3) {
  const rnd = random(612);
  const up: Vec3 = [0, 1, 0];
  for (let i = 0; i < 18; i++) {
    const a = (i / 18) * Math.PI * 2 + 0.3 * rnd();
    const f: Vec3 = [Math.cos(a), 0, Math.sin(a)];
    const from = 0.05 + 0.04 * rnd();
    const b: Branch = { base: [at[0] + f[0] * from, at[1] + 0.012 + 0.012 * rnd(), at[2] + f[2] * from], f, up, len: 0.085 + 0.05 * rnd(), e0: 0.25 * rnd(), e1: -0.1 };
    spray(m, b, 2, 0.9 * (rnd() - 0.5), () => 0, () => 0.85 + 0.15 * rnd());
  }
  m.with([0.5, 0.02, 0.03], () => {
    for (let i = 0; i < 5; i++) {
      const a = i * 1.3 + rnd();
      const r = 0.09 + 0.05 * rnd();
      for (let k = 0; k < 3; k++) m.ellipsoid([at[0] + Math.cos(a) * r + 0.011 * Math.cos(k * 2.1), at[1] + 0.012 + 0.006 * (k % 2), at[2] + Math.sin(a) * r + 0.011 * Math.sin(k * 2.1)], [0.0065, 0.0065, 0.0065], MAT.ceramic, 5, 8);
    }
  });
  const balls: [number, number, number, Vec3][] = [[-0.125, 0.105, 0.032, GOLD], [0.11, 0.135, 0.027, RED], [0.135, -0.11, 0.024, PEARL]];
  balls.forEach(([x, z, r, colour], i) => bauble(m, [at[0] + x, at[1] + r, at[2] + z], r, colour, 0.3, 40 + i, true));
}

/** An ellipsoid with its axes any way round (each a radius long). */
function blob(m: MeshBuilder, centre: Vec3, axes: [Vec3, Vec3, Vec3], mat: number, rows = 7, cols = 12) {
  const len = axes.map((a) => Math.hypot(...a));
  const unit = axes.map((a, i) => scale(a, 1 / len[i]));
  const point = (i: number, j: number): [Vec3, Vec3] => {
    const lat = (i / rows) * Math.PI - Math.PI / 2;
    const lon = (j / cols) * Math.PI * 2;
    const u = [Math.cos(lat) * Math.cos(lon), Math.sin(lat), Math.cos(lat) * Math.sin(lon)];
    let p = centre;
    let n: Vec3 = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
      p = add(p, scale(axes[k], u[k]));
      n = add(n, scale(unit[k], u[k] / len[k]));
    }
    return [p, normalize(n)];
  };
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < cols; j++) {
      for (const [a, b] of [[i, j], [i + 1, j], [i + 1, j + 1], [i, j], [i + 1, j + 1], [i, j + 1]]) {
        const [p, n] = point(a, b);
        m.vertex(p, n, [b / cols, a / rows], mat);
      }
    }
  }
}

/** A bow of velvet ribbon, `w` across, facing +z, its knot at the origin: two full loops, and two tails hanging. */
export function bow(m: MeshBuilder, w: number, colour: Vec3 = RED) {
  const k = w / 0.16;
  m.with(colour, () => {
    for (const s of [-1, 1]) {
      const tilt = s * 0.3;
      const long: Vec3 = [Math.cos(tilt) * 0.042 * k, Math.sin(tilt) * 0.042 * k, 0];
      const wide: Vec3 = [-Math.sin(tilt) * 0.026 * k, Math.cos(tilt) * 0.026 * k, 0];
      blob(m, [s * 0.046 * k, s * tilt * 0.046 * k, 0], [long, wide, [0, 0, 0.014 * k]], MAT.fabric);
      // A tail: a strip of ribbon hanging out and down, a notch cut in its end.
      const top: Vec3 = [s * 0.006 * k, -0.008 * k, 0.004 * k];
      const end: Vec3 = [s * 0.05 * k, -0.105 * k, 0.008 * k];
      const along = normalize(sub(end, top));
      const across: Vec3 = [along[1], -along[0], 0];
      const at = (t: number, u: number): Vec3 => add(add(top, scale(sub(end, top), t)), scale(across, u * (0.012 + 0.008 * t) * k));
      const n: Vec3 = [0, 0, 1];
      const uv = (p: Vec3): UV => [p[0], p[1]];
      m.quad(at(0, -1), at(0, 1), at(1, 1), at(0.86, 0), n, MAT.fabric, uv);
      m.quad(at(0, -1), at(0.86, 0), at(1, -1), at(0.5, -1), n, MAT.fabric, uv);
    }
    m.ellipsoid([0, 0, 0.006 * k], [0.014 * k, 0.016 * k, 0.014 * k], MAT.fabric, 6, 10);
  });
}

/**
 * A knitted stocking hanging by a loop from the origin, `height` from its cuff to its sole, its
 * toe toward +x: a band of pattern below the cuff, heel and toe of another colour (style 0 red,
 * 1 green, 2 cream; uv: round it, and from cuff to toe; extra: the style, its length).
 */
export function stocking(m: MeshBuilder, height: number, style: number) {
  const k = height / 0.278;
  // Its middle line: down the leg, round the heel, along the foot.
  const line: { p: [number, number]; d: [number, number] }[] = [];
  for (let i = 0; i <= 8; i++) line.push({ p: [0, -0.17 * (i / 8)], d: [0, -1] });
  for (let i = 1; i <= 8; i++) {
    const a = (i / 8) * (Math.PI / 2);
    line.push({ p: [0.06 - 0.06 * Math.cos(a), -0.17 - 0.06 * Math.sin(a)], d: [Math.sin(a), -Math.cos(a)] });
  }
  for (let i = 1; i <= 7; i++) line.push({ p: [0.06 + 0.085 * (i / 7), -0.23], d: [1, 0] });
  const total = 0.17 + 0.06 * (Math.PI / 2) + 0.085;
  const rings = line.map(({ p, d }, i) => {
    const s = i <= 8 ? 0.17 * (i / 8) : i <= 16 ? 0.17 + 0.06 * (((i - 8) / 8) * (Math.PI / 2)) : 0.17 + 0.06 * (Math.PI / 2) + 0.085 * ((i - 16) / 7);
    // Round at the toe.
    const toe = Math.sqrt(Math.max(0, 1 - Math.pow(Math.max(0, (s - (total - 0.045)) / 0.045), 2)));
    return { c: [p[0] * k, p[1] * k] as [number, number], d, t: s / total, a: 0.048 * k * Math.max(toe, 0.02), b: 0.021 * k * Math.max(toe, 0.02) };
  });
  const tube = (from: number, to: number, grow: number, extra: Vec3) => {
    const around = 16;
    const at = (i: number, j: number): [Vec3, Vec3, UV] => {
      const r = rings[i];
      const phi = (j / around) * Math.PI * 2;
      const [a, b] = [r.a + grow, r.b + grow];
      const nx = -r.d[1] * Math.cos(phi), ny = r.d[0] * Math.cos(phi);
      return [[r.c[0] + nx * a, r.c[1] + ny * a, Math.sin(phi) * b], normalize([nx / a, ny / a, Math.sin(phi) / b]), [j / around, r.t]];
    };
    m.with(extra, () => {
      for (let i = from; i < to; i++) {
        for (let j = 0; j < around; j++) {
          for (const [a, b] of [[i, j], [i + 1, j], [i + 1, j + 1], [i, j], [i + 1, j + 1], [i, j + 1]]) {
            const [p, n, uv] = at(a, b);
            m.vertex(p, n, uv, MAT.knit);
          }
        }
      }
      // Closed over at the top.
      const r = rings[from];
      for (let j = 0; j < around; j++) {
        m.vertex([r.c[0], r.c[1] + 0.004 * k, 0], [0, 1, 0], [0.5, r.t], MAT.knit);
        m.vertex(at(from, j + 1)[0], [0, 1, 0], [0.5, r.t], MAT.knit);
        m.vertex(at(from, j)[0], [0, 1, 0], [0.5, r.t], MAT.knit);
      }
    });
  };
  m.at([0, -0.03 * k, 0], 0, () => {
    tube(0, rings.length - 1, 0, [style, total * k, 0]);
    // Its cuff, turned over: thick and white.
    tube(0, 2, 0.007 * k, [3, total * k, 0]);
    m.with([0.75, 0.72, 0.66], () => arcTube(m, [-0.03 * k, 0.012 * k, 0], [1, 0, 0], [0, 1, 0], 0.016 * k, -0.4, Math.PI + 0.4, 0.0025 * k, MAT.fabric, 8));
  });
}

/**
 * A present on the floor at the origin: a box in wrapping paper (`paper`: its pattern, 0 plain,
 * 1 stripes, 2 dots, 3 tartan, 4 stars; and its two colours, from the shader's list), tied with
 * ribbon both ways, a bow on top.
 */
export function present(m: MeshBuilder, size: Vec3, paper: Vec3, ribbon: Vec3) {
  const [w, h, d] = size;
  const e = 0.0015;
  const r = Math.min(w, d) * 0.09 + 0.006;
  m.with(paper, () => m.box([-w / 2, 0, -d / 2], [w / 2, h, d / 2], MAT.wrap));
  m.with(ribbon, () => {
    m.box([-r, 0, -d / 2 - e], [r, h + e, d / 2 + e], MAT.ceramic);
    m.box([-w / 2 - e, 0, -r], [w / 2 + e, h + e, r], MAT.ceramic);
  });
  m.at([0, h + Math.min(w, d) * 0.1, 0], 0.5, () => bow(m, Math.min(w, d) * 0.62, ribbon));
}

/** A pointed leaf from `base` along `dir`, drooping toward its tip (uv as furniture.ts's leaf()). */
function pointedLeaf(m: MeshBuilder, base: Vec3, dir: Vec3, len: number, width: number, colour: Vec3) {
  let side = cross(dir, [0, 1, 0]);
  side = Math.hypot(...side) < 1e-3 ? [1, 0, 0] : normalize(side);
  const up = normalize(cross(side, dir));
  const steps = 5;
  const rows: Vec3[][] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const w = width * Math.pow(Math.sin(Math.PI * Math.min(0.08 + t * 0.92, 1)), 0.8) * (1 - 0.35 * t);
    const c = add(add(base, scale(dir, len * t)), scale(up, -0.3 * len * t * t));
    const fold = scale(up, 0.25 * w);
    rows.push([add(add(c, scale(side, -w)), fold), c, add(add(c, scale(side, w)), fold)]);
  }
  m.with(colour, () => {
    for (let i = 0; i < steps; i++) {
      for (let j = 0; j < 2; j++) {
        const q = [rows[i][j], rows[i + 1][j], rows[i + 1][j + 1], rows[i][j + 1]];
        const d = cross(sub(q[2], q[0]), sub(q[3], q[1]));
        const n = Math.hypot(...d) > 1e-12 ? normalize(d) : up;
        const uv: UV[] = [[j - 1, i / steps], [j - 1, (i + 1) / steps], [j, (i + 1) / steps], [j, i / steps]];
        for (const c of [0, 1, 2, 0, 2, 3]) m.vertex(q[c], n, uv[c], MAT.leaf);
      }
    }
  });
}

/** A poinsettia in a clay pot: dark green leaves, and over them stars of red ones round little yellow flowers. */
export function poinsettia(m: MeshBuilder, seed: number) {
  const rnd = random(seed);
  m.with([0.5, 0.25, 0.14], () => m.lathe([0, 0, 0], [[0, 0], [0.055, 0], [0.075, 0.1], [0.082, 0.1], [0.082, 0.118], [0.072, 0.118], [0.068, 0.105], [0, 0.105]], MAT.ceramic, 24));
  m.with([0.07, 0.045, 0.03], () => disc(m, [0, 0.106, 0], [0, 1, 0], [1, 0, 0], 0.069, MAT.ceramic, 16));
  const heads: Vec3[] = [[0, 0.33, 0.005], [-0.075, 0.27, 0.04], [0.07, 0.28, -0.03], [0.02, 0.26, 0.085], [-0.03, 0.29, -0.07]];
  for (const head of heads) {
    m.with([0.1, 0.16, 0.06], () => frustum(m, [head[0] * 0.25, 0.1, head[2] * 0.25], head, 0.005, 0.003, 5, MAT.finish));
    // Green leaves below, standing out; red ones above, smaller toward the middle.
    for (let i = 0; i < 6; i++) {
      const a = i * 2.4 + rnd();
      pointedLeaf(m, add(head, [0, -0.045 - 0.03 * rnd(), 0]), normalize([Math.cos(a), 0.15, Math.sin(a)]), 0.085 + 0.03 * rnd(), 0.026, [0.045, 0.17 + 0.05 * rnd(), 0.06]);
    }
    for (let i = 0; i < 11; i++) {
      const a = i * 2.4 + rnd() * 0.3;
      const inner = i / 11;
      pointedLeaf(m, add(head, [0, -0.012 * (1 - inner), 0]), normalize([Math.cos(a), 0.25 + 0.9 * inner, Math.sin(a)]), 0.082 - 0.045 * inner + 0.01 * rnd(), 0.024 - 0.008 * inner, [0.68 + 0.12 * rnd(), 0.035, 0.05]);
    }
    m.with([0.55, 0.5, 0.1], () => {
      for (let i = 0; i < 4; i++) m.ellipsoid(add(head, [0.006 * Math.cos(i * 1.7), 0.006, 0.006 * Math.sin(i * 1.7)]), [0.004, 0.004, 0.004], MAT.ceramic, 4, 6);
    });
  }
}
