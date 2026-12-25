// 组装：模拟、三维场景、界面。
import * as THREE from 'three';
import { OrbitControls } from '../vendor/OrbitControls.js';
import { Sim } from './physics/sim.js';
import { sweepSpeeds, drySpeed } from './physics/sweep.js';
import { World3D, heatCss, HEAT_MIN, HEAT_MAX } from './render/world3d.js';
import { defaultUi, toSimConfig, applyFenderPreset, SCHEMA } from './ui/config.js';
import { buildPanel, el } from './ui/panel.js';
import { renderReadout, lineChart, scaled, fmtMl, dot, COL_A, COL_B } from './ui/readout.js';

const $ = (id) => document.getElementById(id);
const STEP = 1 / 120;

const state = {
  uis: [defaultUi(), defaultUi()],
  compare: false, editing: 0,
  playing: true, rate: 0.2, loop: true, hold: 0,
  traces: false, heat: true, mud: false, boost: 3,
  tab: 'params',
};
applyFenderPreset(state.uis[1], 'full');

// 渲染器与镜头
const canvas = $('gl'), stage = $('stage');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
renderer.setClearColor(0x2a3440);
const camera = new THREE.PerspectiveCamera(42, 1, 0.05, 120);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true; controls.dampingFactor = 0.12;
controls.minDistance = 1; controls.maxDistance = 25; controls.maxPolarAngle = Math.PI / 2 - 0.02;

let sims = [], worlds = [];
const VIEWS = {
  side: () => [[0.4, 1.0, 4.8], [0.4, 0.8, 0]],
  rear: () => [[-4.6, 1.35, 0.02], [0.3, 0.85, 0]],
  quarter: () => [[-2.7, 1.6, 3.3], [0.3, 0.75, 0]],
  top: () => [[-0.4, 7, 0.02], [-0.4, 0, 0]],
  follow: () => {
    const s = sims[0], off = s.follower ? s.followerOffset : -3.2;
    return [[off + 0.75, 1.5, 0.02], [0.3, 0.9, 0]];
  },
};
function setView(name) {
  const [p, t] = VIEWS[name]();
  // 竖屏时画面窄，把镜头拉远一些，保证整辆车在画面里
  const [, , vw, vh] = viewports()[0], f = name === 'follow' ? 1 : Math.max(1, 1.3 * vh / vw);
  camera.position.set(t[0] + (p[0] - t[0]) * f, t[1] + (p[1] - t[1]) * f, t[2] + (p[2] - t[2]) * f);
  controls.target.set(...t); controls.update();
  for (const b of $('viewrow').children) b.classList.toggle('on', b.dataset.view === name);
}

function rebuild() {
  const n = state.compare ? 2 : 1;
  sims = state.uis.slice(0, n).map(u => new Sim(toSimConfig(u, n > 1 ? 1.6 : 1)));
  for (let i = 0; i < n; i++) {
    if (worlds[i]) worlds[i].rebuild(sims[i]); else worlds[i] = new World3D(sims[i]);
  }
  state.hold = 0; $('banner').hidden = true;
  layoutLabels();
}
function restart() {
  sims.forEach((s, i) => { s.reset(); worlds[i].link(s); worlds[i].updateHeat(true); });
  state.hold = 0; $('banner').hidden = true;
}

function advance(simT) {
  const n = Math.max(1, Math.ceil(simT / STEP)), dt = simT / n;
  for (const s of sims) for (let k = 0; k < n && !s.done; k++) s.step(dt);
  if (sims.every(s => s.done)) {
    const now = performance.now();
    if (state.hold === 0) { showBanner(); state.hold = now; }
    if (state.loop && now - state.hold > 2500) restart();
  }
}

// 画面分区：对比模式下横屏左右分，竖屏上下分。
function viewports() {
  const w = stage.clientWidth, h = stage.clientHeight;
  if (sims.length < 2) return [[0, 0, w, h]];
  return w >= h * 1.15 ? [[0, 0, w / 2, h], [w / 2, 0, w / 2, h]] : [[0, h / 2, w, h / 2], [0, 0, w, h / 2]];
}
function layoutLabels() {
  const root = $('viewLabels'); root.textContent = '';
  if (sims.length < 2) return;
  const h = stage.clientHeight;
  viewports().forEach(([x, y, w, vh], i) => {
    const d = el('div', { text: i ? 'B' : 'A' });
    // 放在各自画面的右上角；窄屏时上面那格要让开顶栏
    d.style.background = i ? COL_B : COL_A; d.style.left = `${x + w - 10}px`; d.style.top = `${h - y - vh + (stage.clientWidth <= 700 && y + vh >= h ? 44 : 10)}px`;
    root.append(d);
  });
}
function resize() {
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(stage.clientWidth, stage.clientHeight, false);
  layoutLabels();
}
new ResizeObserver(resize).observe(stage);

function render() {
  controls.update();
  const opts = { boost: state.boost, traces: state.traces, heat: state.heat, palette: state.mud ? 'mud' : 'water' };
  const vps = viewports(), pr = renderer.getPixelRatio();
  renderer.setScissorTest(vps.length > 1);
  vps.forEach(([x, y, w, h], i) => {
    renderer.setViewport(x, y, w, h); renderer.setScissor(x, y, w, h);
    camera.aspect = w / h; camera.updateProjectionMatrix();
    const world = worlds[i];
    world.pMat.uniforms.uScale.value = h * pr / (2 * Math.tan(camera.fov * Math.PI / 360));
    world.sync(opts);
    renderer.render(world.scene, camera);
  });
}

// 读数
function summaries() { return sims.map(s => scaled(s.summary(), s.cfg.endless)); }
function tile(k, vals, unit) {
  const v = el('div', { class: 'v' });
  vals.forEach((x, i) => { if (i) v.append(el('span', { class: 'sep', text: '|' })); if (vals.length > 1) v.append(dot(i ? COL_B : COL_A)); v.append(x); });
  v.append(el('small', { text: unit }));
  return el('div', { class: 'tile' }, el('div', { class: 'k', text: k }), v);
}
function updateHud() {
  const sm = summaries(), hud = $('hud'), u = sm[0].unit;
  hud.textContent = '';
  hud.append(tile('骑行者身上', sm.map(s => fmtMl(s.rider)), u));
  hud.append(tile('后背和臀部', sm.map(s => fmtMl(s.cats.back + s.cats.butt)), u));
  hud.append(tile('腿和脚', sm.map(s => fmtMl(s.cats.thigh + s.cats.shin + s.cats.foot)), u));
  if (sims.some(s => s.main.shells.length)) hud.append(tile('挡泥板拦下', sm.map(s => s.fenderPct.toFixed(0)), '%'));
  if (sims.some(s => s.follower)) hud.append(tile('后车骑行者', sm.map(s => fmtMl(s.cats.follower)), u));
  if (sims.some(s => s.ped)) hud.append(tile('路边行人', sm.map(s => fmtMl(s.cats.pedestrian)), u));
  if (state.tab === 'readout') renderReadout($('tab-readout'), sm, { follower: sims.some(s => s.follower), pedestrian: sims.some(s => s.ped) });
}
function showBanner() {
  const sm = summaries(), b = $('banner');
  b.textContent = '';
  const line = (s) => `骑行者身上 ${fmtMl(s.rider)} mL（后背和臀部 ${fmtMl(s.cats.back + s.cats.butt)}，腿和脚 ${fmtMl(s.cats.thigh + s.cats.shin + s.cats.foot)}）`;
  b.append(el('b', { text: '过完了' }));
  sm.forEach((s, i) => b.append(el('p', { text: (sm.length > 1 ? (i ? 'B：' : 'A：') : '') + line(s) })));
  b.hidden = false;
}

// 主循环
let last = performance.now(), hudT = 0;
function frame(now) {
  const real = Math.min(0.05, (now - last) / 1000); last = now;
  if (state.playing) advance(real * state.rate);
  render();
  hudT += real;
  if (hudT > 0.2) { hudT = 0; updateHud(); }
  requestAnimationFrame(frame);
}

// 参数面板
let rebuildTimer = 0;
const panel = buildPanel($('paramRoot'), SCHEMA, () => state.uis[state.editing], (key, commit) => {
  clearTimeout(rebuildTimer);
  if (commit) rebuild(); else rebuildTimer = setTimeout(rebuild, 120);
});

$('chkCompare').addEventListener('change', (e) => {
  state.compare = e.target.checked; $('abPick').hidden = !state.compare;
  if (!state.compare) setEditing(0);
  rebuild();
});
function setEditing(i) {
  state.editing = i;
  for (const b of $('abPick').querySelectorAll('[data-ab]')) b.classList.toggle('on', +b.dataset.ab === i);
  panel.refresh();
}
for (const b of $('abPick').querySelectorAll('[data-ab]')) b.addEventListener('click', () => setEditing(+b.dataset.ab));
$('btnCopyAB').addEventListener('click', () => { state.uis[1] = { ...state.uis[0] }; panel.refresh(); rebuild(); });

$('btnPlay').addEventListener('click', () => { state.playing = !state.playing; $('btnPlay').textContent = state.playing ? '暂停' : '播放'; });
$('btnStep').addEventListener('click', () => { state.playing = false; $('btnPlay').textContent = '播放'; advance(STEP * 2); updateHud(); });
$('btnRestart').addEventListener('click', restart);
$('selRate').addEventListener('change', (e) => { state.rate = parseFloat(e.target.value); });
for (const b of $('viewrow').children) b.addEventListener('click', () => setView(b.dataset.view));
$('chkTraces').addEventListener('change', (e) => { state.traces = e.target.checked; });
$('chkHeat').addEventListener('change', (e) => { state.heat = e.target.checked; });
$('chkMud').addEventListener('change', (e) => { state.mud = e.target.checked; paintLegend(); });
$('chkLoop').addEventListener('change', (e) => { state.loop = e.target.checked; });
$('rngBoost').addEventListener('input', (e) => { state.boost = +e.target.value; $('outBoost').textContent = `${state.boost}×`; });

for (const b of $('tabs').children) b.addEventListener('click', () => {
  state.tab = b.dataset.tab;
  for (const x of $('tabs').children) x.classList.toggle('on', x === b);
  for (const p of document.querySelectorAll('.tabpage')) p.hidden = p.id !== `tab-${state.tab}`;
  updateHud();
});

function paintLegend() {
  const stops = [];
  for (let i = 0; i <= 10; i++) stops.push(heatCss(HEAT_MIN * Math.pow(HEAT_MAX / HEAT_MIN, i / 10) * (i === 0 ? 1.001 : 1), state.mud ? 'mud' : 'water'));
  $('legendBar').style.background = `linear-gradient(90deg, ${stops.join(',')})`;
}

// 保存结果图：当前画面加上读数文字。
$('btnShot').addEventListener('click', () => {
  render();
  const c = document.createElement('canvas'); c.width = canvas.width; c.height = canvas.height;
  const g = c.getContext('2d'), k = canvas.width / stage.clientWidth;
  g.drawImage(canvas, 0, 0);
  const sm = summaries(), lines = ['自行车过水溅水模拟'];
  sims.forEach((s, i) => {
    const u = state.uis[i], x = sm[i];
    lines.push(`${sims.length > 1 ? (i ? 'B  ' : 'A  ') : ''}车速 ${u.speedKmh} km/h，水深 ${u.depthMm} mm，${u.rOn || u.fOn ? '有' : '无'}挡泥板`);
    lines.push(`    骑行者身上 ${fmtMl(x.rider)} ${x.unit}，后背和臀部 ${fmtMl(x.cats.back + x.cats.butt)}，腿和脚 ${fmtMl(x.cats.thigh + x.cats.shin + x.cats.foot)}`);
  });
  g.font = `${15 * k}px system-ui, "PingFang SC", "Microsoft YaHei", sans-serif`;
  const w = Math.max(...lines.map(l => g.measureText(l).width)) + 24 * k;
  g.fillStyle = 'rgba(16,21,27,0.85)'; g.fillRect(10 * k, 10 * k, w, (lines.length * 22 + 14) * k);
  g.fillStyle = '#e6ecf2';
  lines.forEach((l, i) => g.fillText(l, 22 * k, (34 + i * 22) * k));
  c.toBlob((blob) => {
    const a = el('a', { href: URL.createObjectURL(blob), download: 'bike-splash.png' });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  });
});

// 车速扫描
$('btnSweep').addEventListener('click', async () => {
  const out = $('sweepOut'), btn = $('btnSweep'), ui = state.uis[state.editing];
  btn.disabled = true; out.textContent = '';
  const prog = el('progress', { max: 1, value: 0 }); out.append(prog);
  const speeds = []; for (let v = 6; v <= 44; v += 2) speeds.push(v);
  const wasPlaying = state.playing; state.playing = false;
  const rows = await sweepSpeeds({ ...toSimConfig(ui), puddleLen: 4 }, speeds, (f) => { prog.value = f; });
  state.playing = wasPlaying; btn.disabled = false; out.textContent = '';
  const dry = drySpeed(rows, 1);
  out.append(el('p', { text: dry == null ? '在扫描的车速范围内，骑行者身上都超过 1 mL。' : dry >= speeds[speeds.length - 1] ? '在扫描的车速范围内，骑行者身上都不到 1 mL。' : `车速不超过 ${dry} km/h 时，过一次 4 m 的水泊，骑行者身上不到 1 mL。` }));
  lineChart(out, {
    title: '车速与落在骑行者身上的水量', sub: `水深 ${ui.depthMm} mm，水泊 4 m，过一次`, xs: speeds, xLabel: '车速 km/h', yLabel: 'mL',
    markX: speeds.includes(ui.speedKmh) ? ui.speedKmh : null,
    series: [
      { name: '合计', color: '#338ced', values: rows.map(r => r.rider) },
      { name: '后背和臀部', color: '#e76624', values: rows.map(r => r.back) },
      { name: '腿和脚', color: '#00a888', values: rows.map(r => r.legs) },
      { name: '头脸胸和手臂', color: '#d28e05', values: rows.map(r => r.front) },
    ],
  });
  if (ui.follower) lineChart(out, {
    title: '车速与后车骑行者身上的水量', sub: `车距 ${ui.followerGap} m`, xs: speeds, xLabel: '车速 km/h', yLabel: 'mL',
    series: [{ name: '后车骑行者', color: '#338ced', values: rows.map(r => r.follower) }],
  });
});

// 调试与自动化用
window.__app = { state, get sims() { return sims; }, rebuild, restart, setView };

resize(); rebuild(); setView('quarter'); paintLegend();
requestAnimationFrame(frame);
