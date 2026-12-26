// 运行：npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { G } from '../js/physics/constants.js';
import { makeRng, sampleRainDiameter, rainLambda, terminalVelocity, dragOutFilm, shedProfile, filmPickup, pickupParts, grooveDrainAngle, wettedWidth, withdrawSpeed } from '../js/physics/model.js';
import { Sim, runToEnd, CATS } from '../js/physics/sim.js';
import { FENDER_PRESETS } from '../js/physics/geometry.js';

const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} 得到 ${a}，期望 ${b} ± ${tol}`);

function loneDrop(sim, pos, vel, d) {
  sim.n = 1;
  [sim.px[0], sim.py[0], sim.pz[0]] = pos; [sim.vx[0], sim.vy[0], sim.vz[0]] = vel;
  sim.pd[0] = d; sim.pvol[0] = 0; sim.psrc[0] = 0;
}

test('终端速度与雨滴实测值相符', () => {
  // Gunn & Kinzer (1949) 实测：0.5 mm 2.06，1 mm 4.03，2 mm 6.49 m/s
  close(terminalVelocity(0.5e-3), 2.06, 0.2, '0.5 mm');
  close(terminalVelocity(1e-3), 4.03, 0.35, '1 mm');
  close(terminalVelocity(2e-3), 6.49, 0.65, '2 mm');
});

test('大水滴的飞行接近无阻力抛体', () => {
  const sim = new Sim({ speed: 5, depth: 0 });
  sim.x = 100; sim._syncGroups();   // 车在远处，不干扰
  loneDrop(sim, [0, 1, 0], [3, 4, 0], 1); // 直径 1 m：阻力可忽略
  const dt = 1 / 120; let t = 0;
  while (sim._advance(0, dt, 0, false) < 0) t += dt;
  const tHit = t + dt * sim._hs;
  const exact = (4 + Math.sqrt(16 + 2 * G * 1)) / G;
  close(tHit, exact, 2e-3, '落地时刻');
});

test('时间步长减半，带阻力的落点基本不变', () => {
  const land = (dt) => {
    const sim = new Sim({ speed: 5, depth: 0 });
    sim.x = 100; sim._syncGroups();
    loneDrop(sim, [0, 0.5, 0], [6, 5, 0.5], 1e-3);
    let x0;
    for (;;) { x0 = sim.px[0]; if (sim._advance(0, dt, 0, false) >= 0) break; }
    return x0 + (sim.px[0] - x0) * sim._hs;
  };
  const a = land(1 / 120), b = land(1 / 240), c = land(1 / 960);
  close(a, c, 0.02, '1/120 对 1/960');
  close(b, c, 0.01, '1/240 对 1/960');
});

test('甩出速度：接地点对地为 0，顶部为 2v', () => {
  const v = 6, sim = new Sim({ speed: v, depth: 0 });
  const vel = (th) => { sim.trace(0, th, 2e-3, 0); return [v - v * Math.cos(th), v * Math.sin(th)]; };
  close(vel(0)[0], 0, 1e-9); close(vel(Math.PI)[0], 2 * v, 1e-9); close(vel(Math.PI / 2)[1], v, 1e-9);
  // trace 的起点在轮缘上
  const tr = sim.trace(0, Math.PI / 2, 2e-3, 0.01);
  close(tr.pts[0], -(sim.cfg.R + 0.002), 1e-6); close(tr.pts[1], sim.cfg.R, 1e-6);
});

test('带水量量级合理', () => {
  const h = dragOutFilm(5);
  assert.ok(h > 0.2e-3 && h < 0.8e-3, `5 m/s 水膜 ${h * 1e3} mm`);
  assert.equal(filmPickup(5, 0, { voidDepth: 0 }), 0);
  assert.ok(filmPickup(5, 0.0002, { voidDepth: 0 }) <= 0.0001 + 1e-12, '浅水时最多带走一半');
  assert.ok(wettedWidth(0.005, 0.028) > 0.02 && wettedWidth(0.005, 0.028) < 0.03);
});

test('提拉速度：水越浅带起的水膜越薄，且远小于按车速直接算的值', () => {
  const tire = { R: 0.34, voidDepth: 0 }, v = 20 / 3.6;
  close(withdrawSpeed(v, 0.01, 0.34), v * Math.sqrt(0.02 / 0.34), 1e-9);
  const h10 = filmPickup(v, 0.01, tire), h30 = filmPickup(v, 0.03, tire), h2 = filmPickup(v, 0.002, tire);
  assert.ok(h2 < h10 && h10 < h30 && h30 < dragOutFilm(v), `${h2} ${h10} ${h30}`);
});

test('甩出分布：有车速门槛；车速越高甩得越早、残膜越少', () => {
  const tire = { R: 0.34, voidDepth: 0, voidRatio: 0 };
  const P = (kmh, d = 0.01) => { const v = kmh / 3.6; return shedProfile(v, 0.34, pickupParts(v, d, tire), tire); };
  const early = (p) => { let s = 0; for (let i = 0; i < 9; i++) s += p.frac[i]; return s / (1 - p.residual); };
  assert.ok(P(8).residual > 0.98, `8 km/h 基本甩不出水，残留 ${P(8).residual}`);
  const p20 = P(20), p30 = P(30), p40 = P(40);
  assert.ok(early(p20) < early(p30) && early(p30) < early(p40), `前 45° 占比 ${early(p20)} ${early(p30)} ${early(p40)}`);
  assert.ok(p20.residual > p30.residual && p30.residual > p40.residual);
  // 各格加上残留应等于带起总量
  close(p20.frac.reduce((a, b) => a + b, 0) + p20.residual, 1, 1e-9);
});

test('沟槽里的水离地后很快甩空，沟越深带得越高', () => {
  // 货车胎：沟深 10 mm、半径 0.5 m，排水角约 11°，与文献里"在胎后约 10° 抛出"一致
  close(grooveDrainAngle(0.010, 0.502) * 180 / Math.PI, 11.4, 0.2);
  assert.ok(grooveDrainAngle(0.004, 0.37) > grooveDrainAngle(0.0015, 0.37));
  const tire = { R: 0.37, voidDepth: 0.004, voidRatio: 0.5 }, v = 20 / 3.6;
  const parts = pickupParts(v, 0.01, tire), p = shedProfile(v, 0.37, parts, tire);
  let low = 0; for (let i = 0; i < 6; i++) low += p.frac[i];
  assert.ok(parts.groove > 5 * parts.film, '齿胎带起的水以沟槽为主');
  assert.ok(low > 0.8, `齿胎前 30° 甩出 ${low}`);
});

test('无阻力时水滴能到的最大高度 = R + v²/2g + gR²/2v²（Goodman 1995）', () => {
  const v = 6, sim = new Sim({ speed: v, depth: 0, wake: false, R: 0.34 });
  let best = 0;
  for (let deg = 60; deg <= 180; deg += 0.5) {
    const tr = sim.trace(0, deg * Math.PI / 180, 1, 3); // 直径 1 m：阻力可忽略
    for (let k = 1; k < tr.pts.length; k += 3) best = Math.max(best, tr.pts[k]);
  }
  const R = 0.34 + 0.002; // trace 的起点在轮缘外 2 mm
  close(best, R + v * v / (2 * G) + G * R * R / (2 * v * v), 0.01, '最大高度');
});

function balance(sim) {
  const st = sim.stats;
  const dep = st.dep.reduce((a, b) => a + b, 0);
  const lhs1 = st.pickTread, rhs1 = sim.tireVol() + st.treadEmit + st.toRoad;
  // 伞面接住的水记为一次落点，滴下来时又算一次发射，两边都计入，等式仍成立
  const lhs2 = st.emitSrc.reduce((a, b) => a + b, 0), rhs2 = sim.airborneVol() + dep + st.dropped;
  return { e1: Math.abs(lhs1 - rhs1) / (lhs1 || 1), e2: Math.abs(lhs2 - rhs2) / (lhs2 || 1) };
}

test('水量守恒（途中和结束时）', () => {
  const sim = new Sim({ follower: { on: true, gap: 1.5 }, pedestrian: { on: true, side: 1 }, fenderRear: FENDER_PRESETS.clip.rear });
  for (let i = 0; i < 120; i++) sim.step(1 / 120);
  let b = balance(sim);
  assert.ok(sim.n > 100, '途中应有水滴在空中');
  assert.ok(b.e1 < 1e-9 && b.e2 < 1e-4, `途中 ${b.e1} ${b.e2}`);
  runToEnd(sim);
  b = balance(sim);
  assert.ok(sim.done && sim.n === 0);
  assert.ok(b.e1 < 1e-9 && b.e2 < 1e-4, `结束 ${b.e1} ${b.e2}`);
  assert.equal(sim.stats.dropped, 0);
});

test('相同种子结果可重复', () => {
  const a = runToEnd(new Sim({ seed: 7 })).summary(), b = runToEnd(new Sim({ seed: 7 })).summary();
  assert.deepEqual(a.cats, b.cats);
});

test('挡泥板：全包明显拦水，后背落水大幅下降', () => {
  const run = (f) => runToEnd(new Sim({ fenderRear: f.rear, fenderFront: f.front, puddleLen: 6 })).summary();
  const none = run(FENDER_PRESETS.none), full = run(FENDER_PRESETS.full), flap = run(FENDER_PRESETS.flap);
  console.log('无挡泥板:', fmt(none)); console.log('全包:', fmt(full)); console.log('全包加挡泥皮:', fmt(flap));
  assert.ok(none.cats.back + none.cats.butt > 0.3, '不装挡泥板时后背臀部应明显落水');
  assert.ok(full.fenderPct > 15, `全包拦截 ${full.fenderPct}%`);
  assert.ok(flap.fenderPct > full.fenderPct);
  assert.ok(full.cats.back + full.cats.butt < 0.2 * (none.cats.back + none.cats.butt));
  assert.ok(full.cats.back < 0.02, "全包后背应基本不落水");
});

test('挡泥板不该让脚上的水变多（腿部包围盒随踩踏更新）', () => {
  const foot = (f) => runToEnd(new Sim({ fenderRear: f.rear, fenderFront: f.front, puddleLen: 6 })).summary().bySrc.foot[2];
  const a = foot(FENDER_PRESETS.none), b = foot(FENDER_PRESETS.full);
  assert.ok(a > 0.5, `不装挡泥板时侧波也应打到脚，得到 ${a}`);
  close(a, b, 1e-9, '侧波打到脚的量与挡泥板无关');
});

test('后车：跟得近比跟得远溅得多', () => {
  const run = (gap) => runToEnd(new Sim({ follower: { on: true, gap }, puddleLen: 6 })).summary().cats.follower;
  const near = run(0.5), far = run(6);
  console.log('后车 0.5 m:', near.toFixed(2), 'mL；6 m:', far.toFixed(2), 'mL');
  assert.ok(near > far);
});

function fmt(s) {
  const o = {};
  for (const k of CATS) if (s.cats[k] > 0.005) o[k] = +s.cats[k].toFixed(2);
  return JSON.stringify({ 带起: +s.treadEmit.toFixed(1), 水花: +s.splashEmit.toFixed(0), 骑行者: +s.rider.toFixed(2), 拦截比例: +s.fenderPct.toFixed(0), ...o });
}

test('雨：粒径分布、落到地面的通量、守恒', () => {
  // Marshall–Palmer：按体积抽样的中位直径 ≈ 3.67/Λ
  const rnd = makeRng(3), ds = [];
  for (let i = 0; i < 20000; i++) ds.push(sampleRainDiameter(10, rnd));
  ds.sort((a, b) => a - b);
  close(ds[10000] * 1e3, 3.67 / rainLambda(10), 0.05, '10 mm/h 的体积中位直径 mm');
  assert.ok(sampleRainDiameter(1, makeRng(1)) > 0 && rainLambda(1) > rainLambda(50), '雨越大雨滴越大');
  // 生成量 = 雨强 × 范围面积 × 时间
  const sim = new Sim({ depth: 0, rain: { on: true, rate: 20 }, umbrella: { on: true, dia: 1.05, tilt: 15 }, follower: { on: true, gap: 1.5 } });
  const b = sim.rainBox, pre = sim.stats.emitSrc[3];
  for (let k = 0; k < 480; k++) sim.step(1 / 120);
  close((sim.stats.emitSrc[3] - pre) / sim.t, 20 / 3.6e6 * (b.x1 - b.x0) * (b.z1 - b.z0), 0.01, '雨的体积流量');
  assert.ok(balance(sim).e2 < 1e-9, '下雨加打伞时水量守恒');
  // 伞面接住的 = 滴下去的 + 还挂在伞上的
  close(sim.stats.dep[CATS.indexOf('umbrella')], sim.stats.emitSrc[4] + sim.umbPend, 1e-9, '伞面水量');
});

test('雨：车速越快身前淋得越多；打伞后头和后背基本不淋', () => {
  const run = (c) => { const sim = new Sim({ depth: 0, endless: true, rain: { on: true, rate: 20 }, ...c }); while (sim.t < 6) sim.step(1 / 120); return sim.summary().cats; };
  const slow = run({ speed: 8 / 3.6 }), fast = run({ speed: 30 / 3.6 });
  assert.ok(fast.chest + fast.face > 2 * (slow.chest + slow.face), `身前 ${slow.chest + slow.face} → ${fast.chest + fast.face}`);
  const open = run({ speed: 8 / 3.6 }), umb = run({ speed: 8 / 3.6, umbrella: { on: true, dia: 1.05, tilt: 10 } });
  assert.ok(open.face + open.back > 1, `不打伞时头和后背 ${open.face + open.back}`);
  assert.ok(umb.face + umb.back < 0.1 * (open.face + open.back), `打伞后头和后背 ${umb.face + umb.back}`);
  assert.ok(umb.umbrella > 5, `伞面接住 ${umb.umbrella}`);
});
