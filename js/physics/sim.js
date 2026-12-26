// 模拟内核：轮胎水膜状态、水滴粒子、碰撞、统计。不依赖渲染，可在 node 里运行。
import { G, CAL } from './constants.js';
import {
  makeRng, pickupParts, grooveDrainAngle, wettedWidth, contactWidth, outwardAccel, growthRate,
  dropMMD, sampleDiameter, dragK, splashAirFraction, sampleRainDiameter, terminalVelocityFast,
} from './model.js';
import {
  frameCapsules, riderCapsules, pedestrianCapsules, fenderShells, capsuleFrame, bikeLayout, umbrellaPose,
  RIDER_LEG_START, BIN_U, BIN_V,
} from './geometry.js';

export const CATS = ['face', 'back', 'chest', 'butt', 'arm', 'thigh', 'shin', 'foot',
  'frame', 'fender', 'ground', 'follower', 'pedestrian', 'umbrella'];
export const CAT_NAMES = {
  face: '头脸', back: '后背', chest: '胸腹', butt: '臀部', arm: '手臂', thigh: '大腿', shin: '小腿', foot: '脚',
  frame: '车架', fender: '挡泥板拦下', ground: '落回地面', follower: '后车骑行者', pedestrian: '路边行人', umbrella: '伞面接住',
};
export const RIDER_CATS = ['face', 'back', 'chest', 'butt', 'arm', 'thigh', 'shin', 'foot'];
export const SRC_NAMES = ['后轮甩出', '前轮甩出', '两侧水花', '雨', '伞沿滴水'];
const NSRC = 5, SRC_RAIN = 3, SRC_DRIP = 4;
const RAIN_H = 2.4;   // 雨滴生成的高度 m（高于伞顶）
const NC = CATS.length;
const CI = Object.fromEntries(CATS.map((c, i) => [c, i]));
const PART_CAT = { head: CI.face, butt: CI.butt, arm: CI.arm, thigh: CI.thigh, shin: CI.shin, foot: CI.foot, frame: CI.frame };
const TWO_PI = 2 * Math.PI;
const NSEG = 180;
// 尾流参数：按风洞里骑行者假人身后的实测速度拟合（Terra 2020；Crouch 等 2014；Jux 等 2018）。
// 下背后方 0.3 m 处气流只剩来流的约 0.35，0.8–1.0 m 处约 0.5–0.6；背后有约 0.17 倍车速的下洗。
export const WAKE = { phi0: 0.8, len: 1.6, sigZ: 0.25, down: 0.17 };
const WAKE_Z = 1 / (2 * WAKE.sigZ * WAKE.sigZ), WAKE_S = 1 / WAKE.len;

export function defaultConfig() {
  return {
    speed: 20 / 3.6,        // 车速 m/s
    depth: 0.01,            // 水深 m
    puddleLen: 4,           // 水泊长度 m
    endless: false,         // 连续积水路面
    R: 0.34, wheelbase: 1.0, tireW: 0.028, voidDepth: 0, voidRatio: 0,
    lean: 42,               // 上身与水平面夹角，度
    cadence: 80,            // 踏频 rpm
    headUp: 25,             // 脖子比上身多抬起的角度，度
    stand: false,           // 离座站立
    fenderRear: { on: false, th0: 75, th1: 250, gap: 0.015, width: 0.045 },
    fenderFront: { on: false, th0: 70, th1: 215, gap: 0.015, width: 0.045 },
    windHead: 0, windCross: 0,
    wake: true,             // 骑行者尾流（经验模型）
    follower: { on: false, gap: 2 },
    pedestrian: { on: false, side: 1.2 },
    rain: { on: false, rate: 10 },                  // 雨强 mm/h
    umbrella: { on: false, dia: 1.05, tilt: 15 },   // 伞面直径 m、向前倾斜的角度
    pickupK: 1,             // 带水量系数
    shedN: CAL.shedN,       // 水膜扰动增长到 e^N 倍才开始脱离
    parcel: 5e-9,           // 每个粒子代表的水量 m³（0.005 mL）
    seed: 1,
    maxParticles: 60000,
  };
}

function prepCap(c, old) {
  const f = capsuleFrame(c);
  const o = old || { bins: new Float32Array(BIN_U * BIN_V) };
  o.part = c.part; o.r = c.r; o.zc = f.zc; o.zs = f.zs; o.len = f.len;
  o.ax = f.a[0]; o.ay = f.a[1]; o.az = f.a[2];
  o.ux = f.u[0]; o.uy = f.u[1]; o.uz = f.u[2];
  o.e1x = f.e1[0]; o.e1y = f.e1[1]; o.e1z = f.e1[2];
  o.e2x = f.e2[0]; o.e2y = f.e2[1]; o.e2z = f.e2[2];
  const rz = c.r * f.zs;
  o.minx = Math.min(c.a[0], c.b[0]) - c.r; o.maxx = Math.max(c.a[0], c.b[0]) + c.r;
  o.miny = Math.min(c.a[1], c.b[1]) - c.r; o.maxy = Math.max(c.a[1], c.b[1]) + c.r;
  o.minz = Math.min(c.a[2], c.b[2]) - rz; o.maxz = Math.max(c.a[2], c.b[2]) + rz;
  o.src = c;
  return o;
}

function groupBounds(g) {
  let b = [1e9, 1e9, 1e9, -1e9, -1e9, -1e9];
  for (const c of g.caps) {
    b[0] = Math.min(b[0], c.minx); b[1] = Math.min(b[1], c.miny); b[2] = Math.min(b[2], c.minz);
    b[3] = Math.max(b[3], c.maxx); b[4] = Math.max(b[4], c.maxy); b[5] = Math.max(b[5], c.maxz);
  }
  for (const s of g.shells) {
    b[0] = Math.min(b[0], s.cx - s.rf); b[1] = Math.min(b[1], s.cy - s.rf); b[2] = Math.min(b[2], -s.halfW);
    b[3] = Math.max(b[3], s.cx + s.rf); b[4] = Math.max(b[4], s.cy + s.rf); b[5] = Math.max(b[5], s.halfW);
  }
  g.minx = b[0]; g.miny = b[1]; g.minz = b[2]; g.maxx = b[3]; g.maxy = b[4]; g.maxz = b[5];
}

export class Sim {
  constructor(cfg) {
    this.cfg = { ...defaultConfig(), ...cfg };
    const cap = this.cfg.maxParticles + 1; // 最后一格留给轨迹计算
    this.px = new Float32Array(cap); this.py = new Float32Array(cap); this.pz = new Float32Array(cap);
    this.vx = new Float32Array(cap); this.vy = new Float32Array(cap); this.vz = new Float32Array(cap);
    this.pd = new Float32Array(cap); this.pvol = new Float32Array(cap); this.psrc = new Uint8Array(cap);
    this.reset();
  }

  reset() {
    const c = this.cfg;
    this.rnd = makeRng(c.seed);
    this.n = 0; this.t = 0; this.done = false; this.exitT = -1;
    this.x = -c.wheelbase - 1.5;      // 后轮接地点的世界坐标
    this.origin = 0;                  // 连续路面模式下坐标平移的累计量
    this.crank = 0.6;
    this.wetDist = 0;
    this.wheels = [0, c.wheelbase].map(hubX => ({
      hubX, phi: 0, vol: new Float64Array(NSEG), grv: new Float64Array(NSEG), wid: new Float32Array(NSEG), pend: new Float64Array(NSEG),
      amp: new Float32Array(NSEG), thr: new Float32Array(NSEG).fill(1e9), hf: new Float32Array(NSEG).fill(1),
    }));
    this.splashPend = [0, 0];
    this.rainAcc = 0; this.umbPend = 0;
    this.stats = {
      pickTread: 0, treadEmit: 0, splashEmit: 0, toRoad: 0, dropped: 0, followerFace: 0,
      dep: new Float64Array(NC), depSrc: new Float64Array(NSRC * NC), emitSrc: new Float64Array(NSRC),
    };
    this._buildGroups();
    this._rainSetup();
  }

  _buildGroups() {
    const c = this.cfg;
    const mk = (caps, shells, extra) => {
      const g = { caps: caps.map(x => prepCap(x)), shells, z: 0, vx: c.speed, baseX: 0, cat: -1, ...extra };
      groupBounds(g); return g;
    };
    const lay = bikeLayout(c);
    this.wakeBox = { hipX: lay.hip[0], barX: lay.bar[0], top: lay.hip[1] + 0.5 * Math.sin(c.lean * Math.PI / 180) + 0.2 };
    const riderCaps = riderCapsules(c, this.crank), frame = frameCapsules(c);
    this.main = mk([...riderCaps, ...frame], fenderShells(c), { nRider: riderCaps.length });
    // 伞：一个圆盘（车身坐标），位置由举伞的手决定，法线向前倾 tilt 度
    this.umb = umbrellaPose(c);
    this.groups = [this.main];
    this.follower = null; this.ped = null;
    if (c.follower.on) {
      this.followerOffset = -(c.follower.gap + c.wheelbase + 2 * c.R);
      this.follower = mk([...riderCapsules({ ...c, umbrella: null }, 2.2), ...frameCapsules(c)], [], { cat: CI.follower }); // 后车不打伞
      this.groups.push(this.follower);
    }
    if (c.pedestrian.on && !c.endless) {
      this.ped = mk(pedestrianCapsules(), [], { cat: CI.pedestrian, vx: 0, z: c.pedestrian.side, fixedX: c.puddleLen / 2 });
      this.groups.push(this.ped);
    }
    this._syncGroups();
  }

  _syncGroups() {
    this.main.baseX = this.x;
    if (this.follower) this.follower.baseX = this.x + this.followerOffset;
    if (this.ped) this.ped.baseX = this.ped.fixedX - this.origin;
  }

  depthAt(x) {
    const c = this.cfg, xw = x + this.origin;
    const e = c.endless ? 0.3 : Math.min(0.3, c.puddleLen / 4);
    let s = xw / e;
    if (!c.endless) s = Math.min(s, (c.puddleLen - xw) / e);
    return c.depth * Math.min(1, Math.max(0, s));
  }

  // 推进一个粒子 dt（从本步内的时刻 tA 起），并做碰撞。返回落点类别下标，仍在空中返回 −1。
  _advance(i, dt, tA, deposit) {
    const c = this.cfg;
    const x0 = this.px[i], y0 = this.py[i], z0 = this.pz[i];
    let vx = this.vx[i], vy = this.vy[i], vz = this.vz[i];
    let wx = -c.windHead, wy = 0;
    const wz = c.windCross;
    if (c.wake) {
      const f = this.wakeAt(x0 - (this.x + c.speed * tA), y0, z0);
      if (f > 0) {
        wx += c.speed * f;
        if (y0 > 0.8) wy = -WAKE.down * c.speed * (f / WAKE.phi0) * Math.min(1, (y0 - 0.8) / 0.3);
      }
    }
    const ux = vx - wx, uy = vy - wy, uz = vz - wz;
    const k = dragK(Math.sqrt(ux * ux + uy * uy + uz * uz), this.pd[i]);
    if (k * dt < 1e-6) {
      this.px[i] = x0 + vx * dt; this.py[i] = y0 + vy * dt - 0.5 * G * dt * dt; this.pz[i] = z0 + vz * dt;
      this.vy[i] = vy - G * dt;
    } else {
      const e = Math.exp(-k * dt), f = (1 - e) / k, ty = wy - G / k;
      this.px[i] = x0 + wx * dt + ux * f;
      this.py[i] = y0 + ty * dt + (vy - ty) * f;
      this.pz[i] = z0 + wz * dt + uz * f;
      this.vx[i] = wx + ux * e; this.vy[i] = ty + (vy - ty) * e; this.vz[i] = wz + uz * e;
    }
    return this._collide(i, x0, y0, z0, tA, tA + dt, deposit);
  }

  // 尾流：骑行者身后被带着走的空气，返回其速度占车速的比例（0–1）。经验模型，见 docs/plan.md。
  wakeAt(xr, y, z) {
    const b = this.wakeBox;
    const s = b.hipX - xr;
    if (s < 0 || s > 4 || z > 0.7 || z < -0.7 || y > b.top + 0.25) return 0;
    let f = WAKE.phi0 * Math.exp(-z * z * WAKE_Z - s * WAKE_S);
    if (y > b.top) f *= 1 - (y - b.top) / 0.25;
    else if (y < 0.45) f *= Math.max(0, (y - 0.2) / 0.25);
    return f;
  }

  _collide(i, x0, y0, z0, tA, tB, deposit) {
    const x1 = this.px[i], y1 = this.py[i], z1 = this.pz[i];
    let best = 2, bestCat = -1, bestCap = null, bestIu = 0, bestIv = 0, bestGroup = null;
    if (y1 <= 0) { best = y0 > 0 ? y0 / (y0 - y1) : 0; bestCat = CI.ground; }
    const U = this.umb;
    if (U && (y0 > y1 ? y0 : y1) > U.cy - U.r) {
      // 线段穿过伞面所在的平面，且交点在圆盘内
      const g = this.main;
      const ax = x0 - (g.baseX + g.vx * tA) - U.cx, bx = x1 - (g.baseX + g.vx * tB) - U.cx;
      const s0 = ax * U.nx + (y0 - U.cy) * U.ny, s1 = bx * U.nx + (y1 - U.cy) * U.ny;
      if (s0 * s1 < 0) {
        const sh = s0 / (s0 - s1);
        if (sh < best) {
          const hx = ax + (bx - ax) * sh, hy = y0 - U.cy + (y1 - y0) * sh, hz = z0 + (z1 - z0) * sh - U.cz;
          if (hx * hx + hy * hy + hz * hz <= U.r * U.r) { best = sh; bestCat = CI.umbrella; }
        }
      }
    }
    for (let gi = 0; gi < this.groups.length; gi++) {
      const g = this.groups[gi];
      const q0x = x0 - (g.baseX + g.vx * tA), q1x = x1 - (g.baseX + g.vx * tB);
      const q0z = z0 - g.z, q1z = z1 - g.z;
      if ((q0x < q1x ? q1x : q0x) < g.minx || (q0x < q1x ? q0x : q1x) > g.maxx) continue;
      if ((y0 < y1 ? y1 : y0) < g.miny || (y0 < y1 ? y0 : y1) > g.maxy) continue;
      if ((q0z < q1z ? q1z : q0z) < g.minz || (q0z < q1z ? q0z : q1z) > g.maxz) continue;
      const dx = q1x - q0x, dy = y1 - y0, dz = q1z - q0z;
      // 挡泥板
      for (let si = 0; si < g.shells.length; si++) {
        const s = g.shells[si];
        const ax = q0x - s.cx, ay = y0 - s.cy, bx = q1x - s.cx, by = y1 - s.cy;
        const c0 = ax * ax + ay * ay - s.rf * s.rf, c1 = bx * bx + by * by - s.rf * s.rf;
        if (c0 * c1 >= 0) continue;
        const qa = dx * dx + dy * dy, qb = ax * dx + ay * dy;
        const disc = qb * qb - qa * c0;
        if (disc < 0 || qa < 1e-18) continue;
        const sq = Math.sqrt(disc);
        const sh = c0 < 0 ? (-qb + sq) / qa : (-qb - sq) / qa;
        if (sh < 0 || sh > 1 || sh >= best) continue;
        const hz = q0z + dz * sh;
        if (hz < -s.halfW || hz > s.halfW) continue;
        let th = Math.atan2(-(ax + dx * sh), -(ay + dy * sh));
        if (th < 0) th += TWO_PI;
        if (th < s.th0 || th > s.th1) continue;
        best = sh; bestCat = CI.fender; bestCap = null; bestGroup = g;
      }
      // 胶囊体
      const minx = q0x < q1x ? q0x : q1x, maxx = q0x < q1x ? q1x : q0x;
      const miny = y0 < y1 ? y0 : y1, maxy = y0 < y1 ? y1 : y0;
      const minz = q0z < q1z ? q0z : q1z, maxz = q0z < q1z ? q1z : q0z;
      for (let ci = 0; ci < g.caps.length; ci++) {
        const o = g.caps[ci];
        if (maxx < o.minx || minx > o.maxx || maxy < o.miny || miny > o.maxy || maxz < o.minz || minz > o.maxz) continue;
        // 压缩空间里的线段—线段最近距离
        const iz = 1 / o.zs;
        const pz0 = (q0z - o.zc) * iz, d1z = dz * iz;
        const rx = q0x - o.ax, ry = y0 - o.ay, rz = pz0 - o.az;
        const d2x = o.ux * o.len, d2y = o.uy * o.len, d2z = o.uz * o.len;
        const A = dx * dx + dy * dy + d1z * d1z, E = o.len * o.len;
        const F = d2x * rx + d2y * ry + d2z * rz;
        let s, t;
        if (A < 1e-18) { s = 0; t = E > 1e-18 ? Math.min(1, Math.max(0, F / E)) : 0; }
        else {
          const C = dx * rx + dy * ry + d1z * rz;
          if (E < 1e-18) { t = 0; s = Math.min(1, Math.max(0, -C / A)); }
          else {
            const B = dx * d2x + dy * d2y + d1z * d2z, den = A * E - B * B;
            s = den > 1e-18 ? Math.min(1, Math.max(0, (B * F - C * E) / den)) : 0;
            t = (B * s + F) / E;
            if (t < 0) { t = 0; s = Math.min(1, Math.max(0, -C / A)); }
            else if (t > 1) { t = 1; s = Math.min(1, Math.max(0, (B - C) / A)); }
          }
        }
        const cx = rx + dx * s - d2x * t, cy = ry + dy * s - d2y * t, cz = rz + d1z * s - d2z * t;
        const dist2 = cx * cx + cy * cy + cz * cz;
        if (dist2 > o.r * o.r) continue;
        // 从最近点沿来路退到表面，作为击中点
        if (A > 1e-18) s = Math.max(0, s - Math.sqrt((o.r * o.r - dist2) / A));
        if (s >= best) continue;
        const hx = rx + dx * s, hy = ry + dy * s, hzz = rz + d1z * s;
        const sAx = hx * o.ux + hy * o.uy + hzz * o.uz;
        const wx = hx - o.ux * sAx, wy = hy - o.uy * sAx, wz = hzz - o.uz * sAx;
        const p1 = wx * o.e1x + wy * o.e1y + wz * o.e1z, p2 = wx * o.e2x + wy * o.e2y + wz * o.e2z;
        let iu = Math.floor((sAx + o.r) / (o.len + 2 * o.r) * BIN_U);
        iu = iu < 0 ? 0 : iu >= BIN_U ? BIN_U - 1 : iu;
        let iv = Math.floor((Math.atan2(p2, p1) + Math.PI) / TWO_PI * BIN_V);
        iv = iv < 0 ? 0 : iv >= BIN_V ? BIN_V - 1 : iv;
        best = s; bestCap = o; bestIu = iu; bestIv = iv; bestGroup = g;
        bestCat = g.cat >= 0 ? g.cat : o.part === 'torso' ? (p1 < 0 ? CI.back : CI.chest) : PART_CAT[o.part];
      }
    }
    this._hs = best;
    if (bestCat >= 0 && deposit) {
      const vol = this.pvol[i], st = this.stats;
      st.dep[bestCat] += vol; st.depSrc[this.psrc[i] * NC + bestCat] += vol;
      if (bestCat === CI.umbrella) this.umbPend += vol;
      if (bestCap) {
        bestCap.bins[bestIu * BIN_V + bestIv] += vol;
        if (bestGroup === this.follower && bestCap.part === 'head') st.followerFace += vol;
      }
    }
    return bestCat;
  }

  _spawn(x, y, z, vx, vy, vz, d, vol, src, dtLeft, tA) {
    const st = this.stats;
    st.emitSrc[src] += vol;
    if (this.n >= this.cfg.maxParticles) { st.dropped += vol; return; }
    const i = this.n++;
    this.px[i] = x; this.py[i] = y; this.pz[i] = z;
    this.vx[i] = vx; this.vy[i] = vy; this.vz[i] = vz;
    this.pd[i] = d; this.pvol[i] = vol; this.psrc[i] = src;
    if (dtLeft > 0 && this._advance(i, dtLeft, tA, true) >= 0) this.n--;
  }

  // 胎面甩出一份水。theta：甩出时的角度；tau：本步内的时刻。
  _emitTread(w, wi, theta, width, tau, dt, vol) {
    const c = this.cfg, rnd = this.rnd, v = c.speed, R = c.R, rt = c.tireW / 2;
    let psi = (rnd() - 0.5) * width / rt;
    psi = Math.max(-1.45, Math.min(1.45, psi));
    const rEff = R - rt * (1 - Math.cos(psi)), spd = v * rEff / R;
    const sn = Math.sin(theta), cs = Math.cos(theta);
    const d1 = Math.abs(rnd.normal()) * CAL.tanSigma, d2 = rnd.normal() * CAL.latSigma + CAL.crownBias * psi;
    const c1 = Math.cos(d1), s1 = Math.sin(d1), c2 = Math.cos(d2), s2 = Math.sin(d2);
    // 切向 (−cos θ, sin θ)，径向朝外 (−sin θ, −cos θ)
    const tx = -cs * c1 - sn * s1, ty = sn * c1 - cs * s1;
    const a = outwardAccel(v, R, theta);
    this._spawn(
      this.x + v * tau + w.hubX - sn * (rEff + 0.002), R - cs * (rEff + 0.002), rt * Math.sin(psi),
      v + spd * tx * c2, spd * ty * c2, spd * s2,
      sampleDiameter(dropMMD(a), rnd), vol, wi, dt - tau, tau);
    this.stats.treadEmit += vol;
  }

  _emitSplash(w, tau, dt, vol, depth) {
    const c = this.cfg, rnd = this.rnd, v = c.speed;
    const side = rnd() < 0.5 ? -1 : 1, D = Math.PI / 180, hw = contactWidth(c.tireW) / 2;
    const x = this.x + v * tau + w.hubX, y = 0.002 + rnd() * depth, d = sampleDiameter(CAL.splashMMD, rnd);
    if (rnd() < CAL.bowShare) {
      // 车头波：相对车身以 ζ·v 向前上方 30°–40° 抛出（Weir 等 1978；FHWA 溅水评估报告）
      const l = (30 + 10 * rnd()) * D, u = CAL.bowZeta * v * (0.6 + 0.8 * rnd());
      this._spawn(x + 0.03, y, side * hw * rnd(), v + u * Math.cos(l), u * Math.sin(l), side * u * 0.3 * rnd(), d, vol, 2, dt - tau, tau);
    } else {
      // 侧波：相对车身向后的分量等于车速（对地基本不前进），横向偏 15°–20°，上仰 10°–15°（同上），各放宽几度
      const n = (12 + 12 * rnd()) * D, l = (8 + 10 * rnd()) * D;
      this._spawn(x + (rnd() - 0.5) * 0.04, y, side * hw, (rnd() - 0.5) * 0.1 * v, v * Math.tan(l), side * v * Math.tan(n), d, vol, 2, dt - tau, tau);
    }
    this.stats.splashEmit += vol;
  }

  _wheelStep(w, wi, dt) {
    const c = this.cfg, v = c.speed, R = c.R, omega = v / R;
    const dphi = omega * dt, dseg = TWO_PI / NSEG, segLen = R * dseg;
    const parcel = c.parcel, splashParcel = parcel * 8;
    const thGroove = Math.max(0.02, grooveDrainAngle(c.voidDepth, R));
    const tire = c;
    for (let i = 0; i < NSEG; i++) {
      let th = (i * dseg + w.phi) % TWO_PI;
      let tStart = 0, crossed = false;
      if (th + dphi >= TWO_PI) {
        // 本步内经过接地点
        crossed = true;
        tStart = (TWO_PI - th) / omega;
        const depth = this.depthAt(this.x + v * tStart + w.hubX);
        if (depth > 0) {
          const pk = pickupParts(v, depth, tire, c.pickupK), wid = wettedWidth(depth, c.tireW);
          const nv = (pk.film + pk.groove) * wid * segLen;
          this.stats.toRoad += w.vol[i] + w.grv[i];
          this.stats.pickTread += nv;
          w.vol[i] = pk.film * wid * segLen; w.grv[i] = pk.groove * wid * segLen; w.wid[i] = wid;
          // 新水膜：扰动从头增长；阈值和局部厚度带随机性（胎面水膜厚薄不均）
          w.amp[i] = 0;
          w.thr[i] = c.shedN * Math.exp(0.25 * this.rnd.normal());
          w.hf[i] = Math.exp(CAL.filmSigma * this.rnd.normal());
          const disp = Math.max(0, contactWidth(c.tireW) * depth * segLen - nv) * splashAirFraction(v, depth);
          this.splashPend[wi] += disp;
          while (this.splashPend[wi] >= splashParcel) {
            this.splashPend[wi] -= splashParcel;
            this._emitSplash(w, tStart, dt, splashParcel, depth);
          }
        } else if (w.vol[i] + w.grv[i] > 0) {
          const tr = w.vol[i] * CAL.filmSplit + w.grv[i];
          w.vol[i] -= w.vol[i] * CAL.filmSplit; w.grv[i] = 0; this.stats.toRoad += tr;
        }
        th = 0;
      }
      const vol = w.vol[i], tAvail = dt - tStart;
      if (vol > 1e-14) {
        const thMid = th + omega * tAvail / 2;
        const h = vol / (w.wid[i] * segLen) * w.hf[i];
        const s = growthRate(h, outwardAccel(v, R, thMid));
        w.amp[i] += s * tAvail;
        if (w.amp[i] >= w.thr[i]) {
          const lost = vol * (1 - Math.exp(-s * tAvail));
          w.vol[i] = vol - lost; w.pend[i] += lost;
        }
      }
      if (w.grv[i] > 1e-14) {
        const lost = w.grv[i] * (1 - Math.exp(-omega * tAvail / thGroove));
        w.grv[i] -= lost; w.pend[i] += lost;
      }
      while (w.pend[i] >= parcel) {
        w.pend[i] -= parcel;
        const tau = tStart + this.rnd() * (dt - tStart);
        const thE = th + omega * (tau - tStart) + (this.rnd() - 0.5) * dseg;
        this._emitTread(w, wi, thE, w.wid[i], tau, dt, parcel);
      }
    }
    w.phi = (w.phi + dphi) % TWO_PI;
  }

  step(dt) {
    if (this.done) return;
    const c = this.cfg;
    // 腿随曲柄转动
    this.crank -= TWO_PI * c.cadence / 60 * dt;
    const rc = riderCapsules(c, this.crank);
    for (let k = RIDER_LEG_START; k < RIDER_LEG_START + 6; k++) prepCap(rc[k], this.main.caps[k]);
    groupBounds(this.main); // 腿动了，包围盒要跟着更新，否则踩到低处的脚会被漏检
    this._syncGroups();
    for (let i = this.n - 1; i >= 0; i--) {
      if (this._advance(i, dt, 0, true) >= 0) this._remove(i);
    }
    for (let wi = 0; wi < 2; wi++) this._wheelStep(this.wheels[wi], wi, dt);
    if (c.rain.on) this._rainStep(dt);
    if (this.umb) this._dripStep(dt);
    if (this.depthAt(this.x) > 0) this.wetDist += c.speed * dt;
    this.x += c.speed * dt; this.t += dt;
    if (c.endless) {
      if (this.x > 60) {
        this.x -= 50; this.origin += 50;
        for (let i = 0; i < this.n; i++) this.px[i] -= 50;
      }
    } else {
      if (this.exitT < 0 && this.x - c.R > c.puddleLen + 0.3) this.exitT = this.t;
      if (this.exitT >= 0 && (this.n === 0 || this.t > this.exitT + 4)) this.done = true;
    }
    this._syncGroups();
  }

  _remove(i) {
    const j = --this.n;
    if (i === j) return;
    this.px[i] = this.px[j]; this.py[i] = this.py[j]; this.pz[i] = this.pz[j];
    this.vx[i] = this.vx[j]; this.vy[i] = this.vy[j]; this.vz[i] = this.vz[j];
    this.pd[i] = this.pd[j]; this.pvol[i] = this.pvol[j]; this.psrc[i] = this.psrc[j];
  }

  // 理论轨迹：某个轮子在 θ 处甩出一颗直径 d 的水滴（无随机散布），返回相对车身的轨迹点和落点类别。
  trace(wi, theta, d, maxT = 2.5) {
    const c = this.cfg, v = c.speed, R = c.R, i = this.n, dt = 1 / 240;
    const sn = Math.sin(theta), cs = Math.cos(theta);
    this.px[i] = this.x + this.wheels[wi].hubX - sn * (R + 0.002); this.py[i] = R - cs * (R + 0.002); this.pz[i] = 0;
    this.vx[i] = v - v * cs; this.vy[i] = v * sn; this.vz[i] = 0;
    this.pd[i] = d; this.pvol[i] = 0; this.psrc[i] = wi;
    const pts = [this.px[i] - this.x, this.py[i], 0];
    let cat = -1;
    for (let t = 0; t < maxT && cat < 0; t += dt) {
      const x0 = this.px[i], y0 = this.py[i], z0 = this.pz[i];
      cat = this._advance(i, dt, t, false);
      const s = cat >= 0 ? Math.min(1, this._hs) : 1;
      const bx0 = this.x + v * t, bx1 = this.x + v * (t + dt);
      pts.push((x0 - bx0) + ((this.px[i] - bx1) - (x0 - bx0)) * s, y0 + (this.py[i] - y0) * s, z0 + (this.pz[i] - z0) * s);
    }
    return { pts, cat };
  }

  // ---- 雨 ----
  // 只在能落到车和人附近的范围里生成雨滴：按落地点（车身坐标）均匀取，再沿雨滴的来路退回到生成高度。
  // 雨滴以终端速度下落并随风平移；单位地面面积上的水量通量就是雨强，与风无关。
  _rainSetup() {
    const c = this.cfg;
    if (!c.rain.on) return;
    const T = RAIN_H / terminalVelocityFast(0.7e-3);             // 较小雨滴的下落时间，用来定范围
    const vrel = c.speed + c.windHead, cw = Math.abs(c.windCross) * T;
    const back = this.follower ? this.followerOffset - 0.8 : -0.8;
    this.rainBox = {
      x0: back - Math.max(0, vrel) * T, x1: c.wheelbase + 0.9 + Math.max(0, -vrel) * T,
      z0: -0.8 - cw, z1: Math.max(0.8, this.ped ? c.pedestrian.side + 0.6 : 0) + cw,
    };
    const b = this.rainBox;
    this.rainFlux = c.rain.rate / 3.6e6 * (b.x1 - b.x0) * (b.z1 - b.z0);   // m³/s
    this.rainParcel = Math.fround(c.parcel * Math.max(1, c.rain.rate / 10)); // 粒子水量按单精度存，这里先取整，账才对得上
    // 开场时空中应该已经有雨：补上最近 0.8 秒内生成的雨滴
    const n = Math.round(this.rainFlux * 0.8 / this.rainParcel);
    for (let k = 0; k < n; k++) { const age = this.rnd() * 0.8; this._rainDrop(-age, age); }
  }
  _rainDrop(tau, dtLeft) {
    const c = this.cfg, b = this.rainBox, rnd = this.rnd;
    const d = sampleRainDiameter(c.rain.rate, rnd), vt = terminalVelocityFast(d), T = RAIN_H / vt;
    const u = b.x0 + (b.x1 - b.x0) * rnd(), zt = b.z0 + (b.z1 - b.z0) * rnd();
    const wx = -c.windHead, wz = c.windCross;
    this._spawn(this.x + c.speed * (tau + T) + u - wx * T, RAIN_H, zt - wz * T, wx, -vt, wz, d, this.rainParcel, SRC_RAIN, dtLeft, tau);
  }
  _rainStep(dt) {
    this.rainAcc += this.rainFlux * dt;
    const n = Math.floor(this.rainAcc / this.rainParcel);
    this.rainAcc -= n * this.rainParcel;
    for (let k = 0; k < n; k++) { const tau = this.rnd() * dt; this._rainDrop(tau, dt - tau); }
  }
  // 伞面接住的水从伞沿滴下。伞向前倾时水往低的一侧（前沿）汇集；平放时四周均匀。
  _dripStep(dt) {
    const c = this.cfg, U = this.umb, rnd = this.rnd;
    const vol = Math.fround(Math.PI / 6 * CAL.dripD ** 3), kap = CAL.dripBias * U.nx;
    while (this.umbPend >= vol) {
      this.umbPend -= vol;
      let phi;
      do { phi = TWO_PI * rnd(); } while (rnd() > Math.exp(kap * (Math.cos(phi) - 1)));
      // 伞面内的两个方向：e1 = (ny, −nx, 0) 指向前下方，e2 = z
      const rr = U.r + 0.005, tau = rnd() * dt;
      this._spawn(this.x + c.speed * tau + U.cx + rr * Math.cos(phi) * U.ny, U.cy - rr * Math.cos(phi) * U.nx - 0.01, U.cz + rr * Math.sin(phi),
        c.speed, 0, 0, CAL.dripD, vol, SRC_DRIP, dt - tau, tau);
    }
  }

  airborneVol() { let s = 0; for (let i = 0; i < this.n; i++) s += this.pvol[i]; return s; }
  tireVol() {
    let s = 0;
    for (const w of this.wheels) for (let i = 0; i < NSEG; i++) s += w.vol[i] + w.grv[i] + w.pend[i];
    return s;
  }

  // 读数，单位 mL。
  summary() {
    const st = this.stats, ML = 1e6, out = { cats: {}, bySrc: {} };
    for (let i = 0; i < NC; i++) {
      out.cats[CATS[i]] = st.dep[i] * ML;
      out.bySrc[CATS[i]] = [0, 1, 2, 3, 4].map(s => st.depSrc[s * NC + i] * ML);
    }
    out.rider = RIDER_CATS.reduce((s, k) => s + out.cats[k], 0);
    out.treadEmit = st.treadEmit * ML; out.splashEmit = st.splashEmit * ML;
    out.rainEmit = st.emitSrc[SRC_RAIN] * ML; out.dripEmit = st.emitSrc[SRC_DRIP] * ML;
    out.pickTread = st.pickTread * ML;
    out.airborne = this.airborneVol() * ML;
    out.fenderPct = st.treadEmit > 0 ? 100 * st.dep[CI.fender] / st.treadEmit : 0;
    out.followerFace = st.followerFace * ML;
    out.dropped = st.dropped * ML;
    out.wetDist = this.wetDist;
    out.t = this.t;
    return out;
  }
}

export function runToEnd(sim, dt = 1 / 120, maxT = 40) {
  while (!sim.done && sim.t < maxT) sim.step(dt);
  return sim;
}
