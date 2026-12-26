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
  tab: 'params', view: 'quarter',
};
applyFenderPreset(state.uis[1], 'full');

// 渲染器与镜头
const canvas = $('gl'), stage = $('stage');
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
} catch (e) {
  $('loading').textContent = '这个浏览器打不开三维画面（需要 WebGL）。换一个浏览器，或者打开硬件加速再试。';
  throw e;
}
renderer.setClearColor(0x2a3440);
const camera = new THREE.PerspectiveCamera(42, 1, 0.05, 120);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true; controls.dampingFactor = 0.12;
// 画面没变化时不重画（暂停、放完停住时省电）。任何操作都会把 dirty 置位。
let dirty = true, lastSig = NaN;
const touch = () => { dirty = true; };
controls.addEventListener('change', touch);
for (const ev of ['input', 'change', 'click', 'keydown']) document.addEventListener(ev, touch, true);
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
let camAnim = null;
controls.addEventListener('start', () => { camAnim = null; });
function setView(name, animate = true) {
  const [p, t] = VIEWS[name]();
  // 竖屏时画面窄，把镜头拉远一些，保证整辆车在画面里
  const [, , vw, vh] = viewports()[0], f = name === 'follow' ? 1 : Math.max(1, 1.3 * vh / vw);
  const p1 = new THREE.Vector3(t[0] + (p[0] - t[0]) * f, t[1] + (p[1] - t[1]) * f, t[2] + (p[2] - t[2]) * f), q1 = new THREE.Vector3(...t);
  if (animate) camAnim = { t0: performance.now(), p0: camera.position.clone(), q0: controls.target.clone(), p1, q1 };
  else { camAnim = null; camera.position.copy(p1); controls.target.copy(q1); controls.update(); }
  state.view = name; dirty = true;
  for (const b of $('viewrow').children) b.classList.toggle('on', b.dataset.view === name);
}

function rebuild() {
  const n = state.compare ? 2 : 1;
  sims = state.uis.slice(0, n).map(u => new Sim(toSimConfig(u, n > 1 ? 1.6 : 1)));
  for (let i = 0; i < n; i++) {
    if (worlds[i]) worlds[i].rebuild(sims[i]); else worlds[i] = new World3D(sims[i]);
  }
  state.hold = 0; $('banner').hidden = true; dirty = true;
  // 进度条：估算过完水泊、水滴基本落完的时间（连续路面没有终点，不显示）
  seekTotal = sims.some(s => s.cfg.endless) ? 0 : Math.max(...sims.map(s => (s.cfg.puddleLen + 0.3 + s.cfg.R - s.x) / s.cfg.speed + 1.2));
  $('seek').hidden = !seekTotal; picked = null; $('tip').hidden = true;
  layoutLabels();
}
let seekTotal = 0;
// 跳到某个时刻：往后直接接着算，往前要从头重算（同一个随机种子，结果可重复）。
function seek(t) {
  t = Math.min(seekTotal, Math.max(0, t));
  if (t < sims[0].t - 1e-6) sims.forEach((s, i) => { s.reset(); worlds[i].link(s); });
  for (const s of sims) while (!s.done && s.t < t) s.step(STEP);
  worlds.forEach(w => w.updateHeat(true));
  state.hold = 0; $('banner').hidden = true; dirty = true;
}
function restart() {
  sims.forEach((s, i) => { s.reset(); worlds[i].link(s); worlds[i].updateHeat(true); });
  state.hold = 0; $('banner').hidden = true; dirty = true;
}

function advance(simT) {
  // 每帧最多算约 20 ms：粒子很多、设备又慢时宁可放慢，也不要卡住界面
  const n = Math.max(1, Math.ceil(simT / STEP)), dt = simT / n, t0 = performance.now();
  for (let k = 0; k < n; k++) {
    for (const s of sims) if (!s.done) s.step(dt);
    if (performance.now() - t0 > 20) break;
  }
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
// 分辨率倍数上限：帧率持续偏低时自动降一档（只降不升，避免来回跳）。
let prCap = 2, slowFrames = 0;
function resize() {
  dirty = true;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, prCap));
  renderer.setSize(stage.clientWidth, stage.clientHeight, false);
  layoutLabels();
}
new ResizeObserver(resize).observe(stage);

function render() {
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
  vals.forEach((x, i) => { if (i) v.append(el('span', { class: 'sep', text: '|' })); if (vals.length > 1) v.append(dot(i ? COL_B : COL_A)); v.append(el('span', { class: 'num', text: x })); });
  v.append(el('small', { text: unit }));
  return el('div', { class: 'tile' }, el('div', { class: 'k', text: k }), v);
}
let hudSig = '';
function updateHud() {
  const sm = summaries(), hud = $('hud'), u = sm[0].unit;
  const tiles = [['骑行者身上', sm.map(s => fmtMl(s.rider)), u],
    ['后背和臀部', sm.map(s => fmtMl(s.cats.back + s.cats.butt)), u],
    ['腿和脚', sm.map(s => fmtMl(s.cats.thigh + s.cats.shin + s.cats.foot)), u]];
  if (sims.some(s => s.cfg.rain.on)) tiles.push(['其中雨淋的', sm.map(s => fmtMl(s.rainOnRider)), u]);
  if (sims.some(s => s.main.shells.length)) tiles.push(['挡泥板拦下', sm.map(s => s.fenderPct.toFixed(0)), '%']);
  if (sims.some(s => s.follower)) tiles.push(['后车骑行者', sm.map(s => fmtMl(s.cats.follower)), u]);
  if (sims.some(s => s.ped)) tiles.push(['路边行人', sm.map(s => fmtMl(s.cats.pedestrian)), u]);
  // 结构没变就只改数字，不重建节点（否则点击会落空）
  const sig = tiles.map(t => t[0] + t[2]).join('|') + sm.length;
  if (sig !== hudSig) { hudSig = sig; hud.textContent = ''; for (const t of tiles) hud.append(tile(...t)); }
  else { const nums = hud.querySelectorAll('.num'); let k = 0; for (const t of tiles) for (const x of t[1]) nums[k++].textContent = x; }
  if (seekTotal) $('seekFill').style.width = `${Math.min(100, 100 * sims[0].t / seekTotal).toFixed(1)}%`;
  if (picked) showTip(sm);
  if (state.tab === 'readout') renderReadout($('tab-readout'), sm, { follower: sims.some(s => s.follower), pedestrian: sims.some(s => s.ped), rain: sims.some(s => s.cfg.rain.on), umbrella: sims.some(s => s.umb) });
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
let last = performance.now(), hudT = 0, hudDirty = true, first = true;
function frame(now) {
  const gap = now - last, real = Math.min(0.05, gap / 1000); last = now;
  if (state.playing) advance(real * state.rate);
  if (camAnim) {
    const u = Math.min(1, (performance.now() - camAnim.t0) / 350), e = u * u * (3 - 2 * u);
    camera.position.lerpVectors(camAnim.p0, camAnim.p1, e); controls.target.lerpVectors(camAnim.q0, camAnim.q1, e);
    if (u >= 1) camAnim = null;
    dirty = true;
  }
  controls.update(); // 有惯性时会触发 change，把 dirty 置位
  let sig = 0; for (const s of sims) sig += s.t * 7 + s.n;
  if (sig !== lastSig) { lastSig = sig; dirty = true; hudDirty = true; }
  if (dirty) {
    dirty = false; hudDirty = true;
    render();
    if (first) { first = false; $('loading').remove(); }
    // 连续渲染时统计帧间隔，持续低于约 30 帧就降分辨率
    if (gap < 500 && (window.devicePixelRatio || 1) > 1 && prCap > 1) {
      slowFrames = gap > 34 ? slowFrames + 1 : Math.max(0, slowFrames - 1);
      if (slowFrames > 45) { slowFrames = 0; prCap = Math.max(1, prCap - 0.5); resize(); }
    }
  }
  hudT += real;
  if (hudT > 0.2 && hudDirty) { hudT = 0; hudDirty = false; updateHud(); }
  requestAnimationFrame(frame);
}

// 参数面板
let rebuildTimer = 0;
const panel = buildPanel($('paramRoot'), SCHEMA, () => state.uis[state.editing], (key, commit) => {
  clearTimeout(rebuildTimer);
  // 手动改了上身或抬头角度，骑姿预设就不再对应
  if ((key === 'lean' || key === 'headUp') && state.uis[state.editing].posture !== 'custom') { state.uis[state.editing].posture = 'custom'; panel.refresh(); }
  if (commit) rebuild(); else rebuildTimer = setTimeout(rebuild, 120);
}, () => baseUi(state.editing));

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

function setPlaying(on) { state.playing = on; $('btnPlay').textContent = on ? '暂停' : '播放'; }
$('btnPlay').addEventListener('click', () => setPlaying(!state.playing));
function stepOnce() { setPlaying(false); advance(STEP * 2); updateHud(); }
$('btnStep').addEventListener('click', stepOnce);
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
    lines.push(`${sims.length > 1 ? (i ? 'B  ' : 'A  ') : ''}车速 ${u.speedKmh} km/h，水深 ${u.depthMm} mm，${u.rOn || u.fOn ? '有' : '无'}挡泥板${u.rainOn ? `，雨 ${u.rainRate} mm/h` : ''}${u.umbOn ? '，打伞' : ''}`);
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

// 键盘：空格 播放/暂停，R 重来，. 单步，1–5 切机位。焦点在控件上时不抢按键。
const VIEW_KEYS = ['side', 'rear', 'quarter', 'top', 'follow'];
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || e.target.closest('input, select, textarea, button, summary, a')) return;
  if (e.key === ' ') { e.preventDefault(); setPlaying(!state.playing); }
  else if (e.key === 'r' || e.key === 'R') restart();
  else if (e.key === '.') stepOnce();
  else if (e.key >= '1' && e.key <= '5') setView(VIEW_KEYS[+e.key - 1]);
  else if (e.key === 'f' || e.key === 'F') setWide(!$('app').classList.contains('wide'));
  else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && seekTotal) { seek(sims[0].t + (e.key === 'ArrowLeft' ? -0.5 : 0.5)); updateHud(); }
});

// 分享链接：把和默认值不同的参数写进地址的 # 后面，打开链接时还原。
// 场景：只改路面和车速，不动车和挡泥板
const SCENES = {
  puddle: { endless: false, speedKmh: 20, depthMm: 10, puddleLen: 4 },
  wet: { endless: true, speedKmh: 25, depthMm: 1.5 },
  deep: { endless: false, speedKmh: 15, depthMm: 30, puddleLen: 6 },
  fast: { endless: false, speedKmh: 35, depthMm: 10, puddleLen: 4 },
  rain: { endless: true, speedKmh: 18, depthMm: 1.5, rainOn: true, rainRate: 10 },
};
for (const b of document.querySelectorAll('[data-scene]')) b.addEventListener('click', () => {
  Object.assign(state.uis[state.editing], SCENES[b.dataset.scene]); panel.refresh(); rebuild();
});
$('btnDefaults').addEventListener('click', () => { state.uis[state.editing] = baseUi(state.editing); panel.refresh(); rebuild(); });

// 收起或展开面板
function setWide(on) { $('app').classList.toggle('wide', on); $('btnWide').textContent = on ? '展开面板' : '收起面板'; }
$('btnWide').addEventListener('click', () => setWide(!$('app').classList.contains('wide')));
// 点读数块跳到读数页
$('hud').addEventListener('click', () => { setWide(false); document.querySelector('[data-tab="readout"]').click(); });

// 进度条拖动
{
  const bar = $('seek'); let dragging = false, want = -1, wasPlaying = false;
  const at = (e) => { const r = bar.getBoundingClientRect(); return seekTotal * (e.clientX - r.left) / r.width; };
  const pump = () => { if (want >= 0) { seek(want); want = -1; updateHud(); } if (dragging) requestAnimationFrame(pump); };
  bar.addEventListener('pointerdown', (e) => { dragging = true; bar.classList.add('drag'); bar.setPointerCapture(e.pointerId); wasPlaying = state.playing; state.playing = false; want = at(e); pump(); });
  bar.addEventListener('pointermove', (e) => { if (dragging) want = at(e); });
  const end = () => { if (!dragging) return; dragging = false; bar.classList.remove('drag'); state.playing = wasPlaying; };
  bar.addEventListener('pointerup', end); bar.addEventListener('pointercancel', end);
}

// 点人身上的部位看落水量（鼠标悬停也行）
const PART_LABEL = { head: ['face'], butt: ['butt'], arm: ['arm'], thigh: ['thigh'], shin: ['shin'], foot: ['foot'], torso: ['back', 'chest'] };
const CAT_LABEL = { face: '头脸', back: '后背', chest: '胸腹', butt: '臀部', arm: '手臂', thigh: '大腿', shin: '小腿', foot: '脚', follower: '后车骑行者', pedestrian: '路边行人' };
const ray = new THREE.Raycaster();
let picked = null; // { vi, who, part, x, y }
function pickAt(cx, cy) {
  const r = stage.getBoundingClientRect(), px = cx - r.left, py = cy - r.top, h = stage.clientHeight;
  const vps = viewports();
  for (let i = 0; i < vps.length; i++) {
    const [x, y, w, vh] = vps[i], top = h - y - vh;
    if (px < x || px > x + w || py < top || py > top + vh) continue;
    camera.aspect = w / vh; camera.updateProjectionMatrix();
    ray.setFromCamera(new THREE.Vector2((px - x) / w * 2 - 1, -((py - top) / vh) * 2 + 1), camera);
    const hit = ray.intersectObjects(worlds[i].heats.map(q => q.mesh), false)[0];
    if (!hit) return null;
    const q = worlds[i].heats[hit.object.userData.heat];
    return { vi: i, who: q.who, part: q.cap.part, x: px, y: py };
  }
  return null;
}
function showTip(sm = summaries()) {
  const tip = $('tip'), s = sm[picked.vi];
  if (!s) { picked = null; tip.hidden = true; return; }
  const cats = picked.who === 'follower' ? ['follower'] : picked.who === 'ped' ? ['pedestrian'] : PART_LABEL[picked.part] || [];
  tip.textContent = '';
  cats.forEach((c, i) => { if (i) tip.append('　'); tip.append(`${CAT_LABEL[c]} `, el('b', { text: fmtMl(s.cats[c]) }), ` ${s.unit}`); });
  tip.style.left = `${picked.x}px`; tip.style.top = `${picked.y}px`; tip.hidden = !cats.length;
}
function setPick(p) { picked = p; if (p) showTip(); else $('tip').hidden = true; canvas.style.cursor = p ? 'pointer' : ''; }
{
  let down = null, hoverXY = null;
  canvas.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
  canvas.addEventListener('pointerup', (e) => {
    if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 6) {
      // 手指点不准：正中没点到时，在周围 12 px 内再找一圈
      let p = pickAt(e.clientX, e.clientY);
      if (!p && e.pointerType !== 'mouse') for (let k = 0; k < 8 && !p; k++) p = pickAt(e.clientX + 12 * Math.cos(k * Math.PI / 4), e.clientY + 12 * Math.sin(k * Math.PI / 4));
      setPick(p);
    }
    down = null;
  });
  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse' || e.buttons) { if (e.buttons && picked) setPick(null); return; }
    if (!hoverXY) requestAnimationFrame(() => { const [x, y] = hoverXY; hoverXY = null; setPick(pickAt(x, y)); });
    hoverXY = [e.clientX, e.clientY];
  });
  canvas.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') setPick(null); });
  canvas.addEventListener('wheel', () => setPick(null), { passive: true });
}

const SPEC = {};
for (const g of SCHEMA) for (const it of g.items) SPEC[it.k] = it;
function baseUi(i) { const u = defaultUi(); if (i) applyFenderPreset(u, 'full'); return u; }
const GLOBALS = { cmp: ['compare', false], tr: ['traces', false], heat: ['heat', true], mud: ['mud', false], loop: ['loop', true], boost: ['boost', 3], rate: ['rate', 0.2], view: ['view', 'quarter'] };
function shareUrl() {
  const q = new URLSearchParams();
  const enc = (v) => typeof v === 'boolean' ? (v ? '1' : '0') : String(v);
  state.uis.slice(0, state.compare ? 2 : 1).forEach((u, i) => {
    const b = baseUi(i);
    for (const k in b) if (k !== 'quality' && u[k] !== b[k]) q.set(`${i ? 'b' : 'a'}.${k}`, enc(u[k]));
  });
  for (const k in GLOBALS) { const [sk, d] = GLOBALS[k]; if (state[sk] !== d) q.set(k, enc(state[sk])); }
  const s = q.toString();
  return location.origin + location.pathname + (s ? '#' + s : '');
}
// 只接受认识的参数名；数值夹到滑块范围内，选项必须在列表里。
function applyHash() {
  const q = new URLSearchParams(location.hash.slice(1));
  const coerce = (raw, def, spec) => {
    if (typeof def === 'boolean') return raw === '1' || raw === 'true';
    if (typeof def === 'number') {
      const v = parseFloat(raw);
      if (!Number.isFinite(v)) return def;
      return spec && spec.min != null ? Math.min(spec.max, Math.max(spec.min, v)) : v;
    }
    return spec && spec.options && spec.options.some(o => (o.v ?? o.value ?? o[0] ?? o) === raw) ? raw : def;
  };
  for (const [key, raw] of q) {
    const m = /^([ab])\.(\w+)$/.exec(key);
    if (m) {
      const u = state.uis[m[1] === 'b' ? 1 : 0];
      if (m[2] !== 'quality' && Object.hasOwn(u, m[2])) u[m[2]] = coerce(raw, u[m[2]], SPEC[m[2]]);
    } else if (Object.hasOwn(GLOBALS, key)) {
      const [sk, d] = GLOBALS[key];
      if (key === 'view') { if (VIEW_KEYS.includes(raw)) state.view = raw; }
      else if (key === 'rate') { if (['1', '0.5', '0.2', '0.05'].includes(raw)) state.rate = +raw; }
      else if (key === 'boost') state.boost = Math.min(12, Math.max(1, Math.round(coerce(raw, d))));
      else state[sk] = coerce(raw, d);
    }
  }
  // 把控件摆成和状态一致
  $('chkCompare').checked = state.compare; $('abPick').hidden = !state.compare;
  $('chkTraces').checked = state.traces; $('chkHeat').checked = state.heat; $('chkMud').checked = state.mud; $('chkLoop').checked = state.loop;
  $('rngBoost').value = state.boost; $('outBoost').textContent = `${state.boost}×`;
  $('selRate').value = String(state.rate);
  panel.refresh();
}
let toastTimer = 0;
function toast(text) {
  const t = $('toast'); t.textContent = text; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
}
$('btnShare').addEventListener('click', async () => {
  const url = shareUrl();
  history.replaceState(null, '', url);
  let ok = false;
  try { await navigator.clipboard.writeText(url); ok = true; } catch {
    // 非 https 页面没有剪贴板接口，退回老办法
    const ta = el('textarea'); ta.value = url; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.append(ta); ta.select();
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
  }
  toast(ok ? '链接已复制，打开它会还原当前参数' : '链接已写到地址栏，可以从那里复制');
});

// 调试与自动化用
window.__app = { state, get sims() { return sims; }, get worlds() { return worlds; }, rebuild, restart, setView, touch, shareUrl, seek, pickAt,
  cam(p, t) { camAnim = null; camera.position.set(...p); controls.target.set(...t); controls.update(); dirty = true; } };

applyHash();
resize(); rebuild(); setView(state.view, false); paintLegend();
requestAnimationFrame(frame);

// 第一次打开时提示怎么操作
try {
  if (!localStorage.getItem('bs-hint')) {
    localStorage.setItem('bs-hint', '1');
    setTimeout(() => toast('拖动旋转，滚轮或双指缩放；点人身上的部位看落水量'), 800);
  }
} catch { /* 无痕模式等情况下没有本地存储，不提示也无妨 */ }
