// 读数页和车速扫描图表。
import { el } from './panel.js';
import { CAT_NAMES, RIDER_CATS } from '../physics/sim.js';

export const COL_A = '#338ced', COL_B = '#e76624';
export const fmtMl = (v) => (v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2));

// 连续路面模式下换算成每公里。
export function scaled(sum, endless) {
  const k = endless ? (sum.wetDist > 1 ? 1000 / sum.wetDist : 0) : 1;
  const cats = {}; for (const c in sum.cats) cats[c] = sum.cats[c] * k;
  return { ...sum, cats, rider: sum.rider * k, treadEmit: sum.treadEmit * k, splashEmit: sum.splashEmit * k,
    pickTread: sum.pickTread * k, rainOnRider: RIDER_CATS.reduce((a, c) => a + sum.bySrc[c][3] + sum.bySrc[c][4], 0) * k, bySrc: Object.fromEntries(Object.entries(sum.bySrc).map(([c, a]) => [c, a.map(x => x * k)])), unit: endless ? 'mL/km' : 'mL' };
}

function barRow(name, vals, max) {
  const bars = el('div', { class: 'bars' });
  vals.forEach((v, i) => { const b = el('div', { class: 'bar' + (i ? ' b' : '') }); b.style.width = `${max > 0 ? Math.max(v > 0 ? 1 : 0, 100 * v / max) : 0}%`; bars.append(b); });
  const val = el('div', { class: 'val' });
  vals.forEach((v, i) => { if (i) val.append(el('span', { class: 'sep', text: '|' })); val.append(fmtMl(v)); });
  return el('div', { class: 'bar-row' }, el('div', { class: 'name', text: name }), bars, val);
}

export function renderReadout(root, sums, flags) {
  root.textContent = '';
  const unit = sums[0].unit;
  if (sums.length > 1) {
    const lg = el('div', { class: 'ro-legend' });
    lg.append(el('span', {}, dot(COL_A), 'A'), el('span', {}, dot(COL_B), 'B'));
    root.append(lg);
  }
  const section = (title, cats) => {
    root.append(el('div', { class: 'ro-sec', text: `${title}（${unit}）` }));
    let max = 0; for (const c of cats) for (const s of sums) max = Math.max(max, s.cats[c]);
    for (const c of cats) root.append(barRow(CAT_NAMES[c], sums.map(s => s.cats[c]), max));
  };
  section('落在骑行者身上', RIDER_CATS);
  const others = ['frame', 'fender', 'ground'];
  if (flags.follower) others.push('follower');
  if (flags.pedestrian) others.push('pedestrian');
  if (flags.umbrella) others.push('umbrella');
  section('其他去向', others);

  root.append(el('div', { class: 'ro-sec', text: '汇总' }));
  const kv = el('div', { class: 'kv' });
  const pair = (f) => sums.map(f).join(' | ');
  const add = (k, v) => kv.append(el('span', { text: k }), el('span', { text: v }));
  add(`骑行者身上合计（${unit}）`, pair(s => fmtMl(s.rider)));
  const srcs = flags.rain || flags.umbrella ? [0, 1, 2, 3, 4] : [0, 1, 2];
  add(srcs.length > 3 ? '　后轮 / 前轮 / 水花 / 雨 / 伞沿滴水' : '　后轮 / 前轮 / 水花', pair(s => srcs.map(i => fmtMl(RIDER_CATS.reduce((a, c) => a + s.bySrc[c][i], 0))).join(' / ')));
  add(`胎面甩出的水（${unit}）`, pair(s => fmtMl(s.treadEmit)));
  add(`两侧挤出的水花（${unit}）`, pair(s => fmtMl(s.splashEmit)));
  add('挡泥板拦下比例', pair(s => s.fenderPct.toFixed(0) + '%'));
  add('还在空中（mL）', pair(s => fmtMl(s.airborne)));
  add('已用时间（s）', pair(s => s.t.toFixed(2)));
  if (sums.some(s => s.dropped > 0)) add('因粒子数上限丢弃（mL）', pair(s => fmtMl(s.dropped)));
  root.append(kv);
  root.append(el('p', { class: 'note', text: '毫升数是量级估计，适合用来做相对比较。依据和局限见"说明"页。' }));
}
export function dot(color) { const d = el('i', { class: 'dot' }); d.style.background = color; return d; }

// 折线图（SVG）：一个纵轴，图例加末端标注，悬停显示十字线和数值，附数据表。
const SVGNS = 'http://www.w3.org/2000/svg';
function svg(tag, attrs = {}) { const e = document.createElementNS(SVGNS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; }

export function lineChart(root, { title, sub, xs, xLabel, yLabel, series, markX }) {
  const W = 330, H = 240, m = { l: 38, r: 14, t: 22, b: 34 };
  const box = el('div', { class: 'chart' });
  box.append(el('div', { class: 'chart-title', text: title }), el('div', { class: 'chart-sub', text: sub }));
  const lg = el('div', { class: 'chart-legend' });
  for (const s of series) { const i = el('i'); i.style.background = s.color; lg.append(el('span', {}, i, s.name)); }
  box.append(lg);
  const g = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': title });
  let ymax = 0; for (const s of series) for (const v of s.values) ymax = Math.max(ymax, v);
  const nice = (v) => { const p = Math.pow(10, Math.floor(Math.log10(v || 1))); const f = v / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p; };
  ymax = nice(ymax || 1);
  const X = (x) => m.l + (W - m.l - m.r) * (x - xs[0]) / (xs[xs.length - 1] - xs[0]);
  const Y = (y) => H - m.b - (H - m.t - m.b) * y / ymax;
  for (let i = 0; i <= 4; i++) {
    const y = ymax * i / 4;
    g.append(svg('line', { x1: m.l, x2: W - m.r, y1: Y(y), y2: Y(y), stroke: i ? '#303030' : '#474747', 'stroke-width': 1 }));
    const t = svg('text', { x: m.l - 5, y: Y(y) + 3.5, 'text-anchor': 'end', fill: '#9c9c9c', 'font-size': 10 }); t.textContent = +y.toPrecision(3); g.append(t);
  }
  for (let x = Math.ceil(xs[0] / 10) * 10; x <= xs[xs.length - 1]; x += 10) {
    const t = svg('text', { x: X(x), y: H - m.b + 13, 'text-anchor': 'middle', fill: '#9c9c9c', 'font-size': 10 }); t.textContent = x; g.append(t);
  }
  const xl = svg('text', { x: (m.l + W - m.r) / 2, y: H - 5, 'text-anchor': 'middle', fill: '#9c9c9c', 'font-size': 10 }); xl.textContent = xLabel; g.append(xl);
  const yl = svg('text', { x: 4, y: 10, fill: '#9c9c9c', 'font-size': 10 }); yl.textContent = yLabel; g.append(yl);
  if (markX != null) {
    g.append(svg('line', { x1: X(markX), x2: X(markX), y1: m.t, y2: H - m.b, stroke: '#9c9c9c', 'stroke-dasharray': '3 3', 'stroke-width': 1 }));
    const t = svg('text', { x: X(markX), y: m.t - 4, 'text-anchor': 'middle', fill: '#efefef', 'font-size': 10 }); t.textContent = `当前 ${markX}`; g.append(t);
  }
  for (const s of series) {
    const d = s.values.map((v, i) => `${i ? 'L' : 'M'}${X(xs[i]).toFixed(1)},${Y(v).toFixed(1)}`).join('');
    g.append(svg('path', { d, fill: 'none', stroke: s.color, 'stroke-width': 2, 'stroke-linejoin': 'round' }));
  }
  const cross = svg('line', { y1: m.t, y2: H - m.b, stroke: '#efefef', 'stroke-width': 1, opacity: 0 }); g.append(cross);
  const dots = series.map(s => { const c = svg('circle', { r: 4, fill: s.color, stroke: '#191919', 'stroke-width': 2, opacity: 0 }); g.append(c); return c; });
  const tip = el('div', { class: 'chart-tip' }); tip.hidden = true;
  const hit = svg('rect', { x: m.l, y: m.t, width: W - m.l - m.r, height: H - m.t - m.b, fill: 'transparent' }); g.append(hit);
  const show = (ev) => {
    const r = g.getBoundingClientRect(), px = (ev.clientX - r.left) * W / r.width;
    let bi = 0; for (let i = 0; i < xs.length; i++) if (Math.abs(X(xs[i]) - px) < Math.abs(X(xs[bi]) - px)) bi = i;
    cross.setAttribute('x1', X(xs[bi])); cross.setAttribute('x2', X(xs[bi])); cross.setAttribute('opacity', 0.5);
    dots.forEach((c, k) => { c.setAttribute('cx', X(xs[bi])); c.setAttribute('cy', Y(series[k].values[bi])); c.setAttribute('opacity', 1); });
    tip.textContent = ''; tip.append(el('div', { class: 't', text: `${xs[bi]} km/h` }));
    for (const s of series) tip.append(el('div', {}, dot(s.color), `${s.name} ${fmtMl(s.values[bi])} mL`));
    tip.hidden = false;
    const br = box.getBoundingClientRect(), left = (X(xs[bi]) / W) * r.width + (r.left - br.left);
    tip.style.left = `${left > br.width / 2 ? left - tip.offsetWidth - 10 : left + 10}px`; tip.style.top = `${r.top - br.top + 10}px`;
  };
  const hide = () => { tip.hidden = true; cross.setAttribute('opacity', 0); dots.forEach(c => c.setAttribute('opacity', 0)); };
  hit.addEventListener('pointermove', show); hit.addEventListener('pointerdown', show); hit.addEventListener('pointerleave', hide);
  box.append(g, tip);
  // 数据表
  const det = el('details', {}, el('summary', { class: 'chart-sub', text: '数据表' }));
  const tb = el('table', { class: 'data' });
  const hr = el('tr', {}, el('th', { text: 'km/h' })); for (const s of series) hr.append(el('th', { text: s.name })); tb.append(hr);
  xs.forEach((x, i) => { const tr = el('tr', {}, el('td', { text: x })); for (const s of series) tr.append(el('td', { text: fmtMl(s.values[i]) })); tb.append(tr); });
  det.append(tb); box.append(det);
  root.append(box);
}
