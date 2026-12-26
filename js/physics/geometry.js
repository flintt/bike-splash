// 车和人的几何。物理碰撞与三维渲染共用这一份数据。
// 车身坐标：后轮接地点为原点，x 向前，y 向上，z 向右。长度单位 m。

const DEG = Math.PI / 180;
const SEAT_ANGLE = 73 * DEG, HEAD_ANGLE = 72 * DEG;
const SADDLE_Y = 0.93, CRANK = 0.17;

function cap(part, a, b, r, zs = 1) { return { part, a, b, r, zs }; }

// 两段连杆的平面逆解：返回中间关节 [x, y]。
function ik2(p0, p1, l1, l2, sign) {
  let dx = p1[0] - p0[0], dy = p1[1] - p0[1];
  let d = Math.hypot(dx, dy);
  const dc = Math.min(l1 + l2 - 1e-4, Math.max(Math.abs(l1 - l2) + 1e-4, d));
  dx /= d; dy /= d;
  const a = (l1 * l1 - l2 * l2 + dc * dc) / (2 * dc);
  const h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
  return [p0[0] + a * dx - sign * h * dy, p0[1] + a * dy + sign * h * dx];
}

// 车架关键点。
export function bikeLayout(cfg) {
  const R = cfg.R, L = cfg.wheelbase;
  const bbY = Math.min(0.28, R + 0.03);
  const cs = Math.max(0.36, R + 0.08);
  const bbX = Math.sqrt(Math.max(0.01, cs * cs - (R - bbY) * (R - bbY)));
  const stx = -Math.cos(SEAT_ANGLE), sty = Math.sin(SEAT_ANGLE);
  const saddle = [bbX + stx * (SADDLE_Y - bbY) / sty, SADDLE_Y];
  const clusterY = Math.max(R + 0.2, 0.8);
  const cluster = [bbX + stx * (clusterY - bbY) / sty, clusterY];
  const hx = -Math.cos(HEAD_ANGLE), hy = Math.sin(HEAD_ANGLE);
  const forkLen = R + 0.05;
  const crown = [L + hx * forkLen, R + hy * forkLen];
  const headTopY = Math.max(crown[1] + 0.12, 0.85);
  const headTop = [crown[0] + hx * (headTopY - crown[1]) / hy, headTopY];
  const u = Math.min(1, Math.max(0, (cfg.lean - 35) / 40)); // 0 趴低，1 直立
  const bar = [headTop[0] + 0.07 - 0.12 * u, headTop[1] + 0.06 + 0.18 * u];
  const hip = [saddle[0] + 0.02, SADDLE_Y + 0.06];
  // 手臂够不到车把时（比如离座站立、坐得很直），把车把往肩膀方向收到够得着的位置
  {
    const la = cfg.lean * DEG, hx0 = hip[0] + (cfg.stand ? 0.07 : 0), hy0 = hip[1] + (cfg.stand ? 0.11 : 0);
    const sx = hx0 + 0.5 * Math.cos(la) - 0.01, sy = hy0 + 0.5 * Math.sin(la) - 0.03;
    const dx = bar[0] - sx, dy = bar[1] + 0.035 - sy, d = Math.hypot(dx, dy), reach = 0.555;
    if (d > reach) { bar[0] = sx + dx * reach / d; bar[1] = sy + dy * reach / d - 0.035; }
  }
  return { R, L, bb: [bbX, bbY], saddle, cluster, crown, headTop, bar, hip, hubs: [[0, R], [L, R]] };
}

// 车架（静态胶囊体）。
export function frameCapsules(cfg) {
  const g = bikeLayout(cfg), t = 0.018;
  const [bbX, bbY] = g.bb, R = g.R, L = g.L;
  const c = [], dark = (cp) => { cp.look = 'dark'; return cp; };
  c.push(cap('frame', [bbX, bbY, 0], [g.saddle[0], g.saddle[1] - 0.04, 0], t));             // 立管与座杆
  c.push(cap('frame', [g.cluster[0], g.cluster[1], 0], [g.headTop[0], g.headTop[1] - 0.03, 0], t)); // 上管
  c.push(cap('frame', [bbX, bbY, 0], [g.crown[0], g.crown[1] + 0.03, 0], 0.022));           // 下管
  c.push(cap('frame', [g.crown[0], g.crown[1], 0], [g.headTop[0], g.headTop[1], 0], 0.022)); // 头管
  c.push(dark(cap('frame', [g.headTop[0], g.headTop[1], 0], [g.bar[0], g.bar[1], 0], 0.015)));    // 把立
  c.push(dark(cap('frame', [g.bar[0], g.bar[1], -0.2], [g.bar[0], g.bar[1], 0.2], 0.014)));       // 车把
  c.push(dark(cap('frame', [g.saddle[0] - 0.12, SADDLE_Y - 0.02, 0], [g.saddle[0] + 0.13, SADDLE_Y - 0.02, 0], 0.025, 2.6))); // 坐垫
  for (const s of [-1, 1]) {
    c.push(cap('frame', [bbX, bbY, 0.03 * s], [0, R, 0.07 * s], 0.011));                    // 后下叉
    c.push(cap('frame', [g.cluster[0], g.cluster[1], 0.025 * s], [0, R, 0.07 * s], 0.009)); // 后上叉
    c.push(cap('frame', [g.crown[0], g.crown[1], 0.055 * s], [L, R, 0.058 * s], 0.014));    // 前叉
  }
  return c;
}

// 骑姿的关键点：髋、肩、上身方向。离座站立时髋抬高前移，离开坐垫。
export function riderPose(cfg) {
  const g = bikeLayout(cfg), a = cfg.lean * DEG, dir = [Math.cos(a), Math.sin(a)];
  const hip = cfg.stand ? [g.hip[0] + 0.07, g.hip[1] + 0.11] : g.hip;
  const sh = [hip[0] + 0.5 * dir[0], hip[1] + 0.5 * dir[1]];
  // 头：脖子的方向比上身更竖，抬头角度可调
  const na = Math.min(95, cfg.lean + (cfg.headUp ?? 25)) * DEG, neck = [Math.cos(na), Math.sin(na)];
  return { g, dir, hip, sh, neck, head: [sh[0] + 0.19 * neck[0] + 0.02, sh[1] + 0.19 * neck[1]] };
}

// 伞：伞面圆心在头的前上方、略偏向举伞的右手一侧；伞柄垂直于伞面，手握在伞面下方 0.48 m 处。
// 返回 null 表示没打伞。nx、ny 是伞面法线（向前倾 tilt 度）。
const UMB_SHAFT = 0.48;
export function umbrellaPose(cfg) {
  const u = cfg.umbrella;
  if (!u || !u.on) return null;
  const { head } = riderPose(cfg), tl = u.tilt * DEG, nx = Math.sin(tl), ny = Math.cos(tl);
  const cx = head[0] + 0.20 + 0.25 * nx, cy = head[1] + 0.36 - 0.10 * nx, cz = 0.14;
  return { hand: [cx - nx * UMB_SHAFT, cy - ny * UMB_SHAFT, cz], shaft: UMB_SHAFT, cx, cy, cz, r: u.dia / 2, nx, ny };
}

// 骑行者（胶囊体，顺序固定，见 RIDER_IDX；腿随曲柄角变化）。crank：右脚曲柄角，弧度。
// shape 和 tone 只影响外观：shape 是沿轴线的粗细比例（碰撞仍用半径 r），
// tone 是 [近端配色, 分界位置(0–1), 远端配色]，用来画袖口、裤脚、袜子。
export const RIDER_IDX = { head: 3, armR: 5, foreR: 6, armL: 7, foreL: 8, legStart: 9 };
export function riderCapsules(cfg, crank = 0.6) {
  const { g, dir, hip, sh, neck, head: hc } = riderPose(cfg);
  const c = [];
  const T = (cp, shape, tone) => { cp.shape = shape; if (tone) cp.tone = tone; return cp; };
  // 躯干分两段，趴得越低背越拱
  const arch = 0.035 * Math.min(1, Math.max(0, (70 - cfg.lean) / 40));
  const mid = [hip[0] + 0.27 * dir[0] - arch * dir[1], hip[1] + 0.27 * dir[1] + arch * dir[0]];
  c.push(T(cap('torso', [mid[0], mid[1], 0], [sh[0] - 0.03 * dir[0], sh[1] - 0.03 * dir[1], 0], 0.105, 1.75), [0.94, 0.99, 1.05, 1.08, 1.02])); // 胸
  c.push(T(cap('torso', [hip[0] + 0.05 * dir[0], hip[1] + 0.05 * dir[1], 0], [mid[0], mid[1], 0], 0.098, 1.5), [1.03, 0.98, 0.94, 0.94, 0.97]));   // 腰腹
  c.push(cap('butt', [hip[0] - 0.02, hip[1] - 0.01, 0], [hip[0] + 0.04, hip[1], 0], 0.105, 1.5));
  const nx = neck[0], ny = neck[1];
  c.push(cap('head', [hc[0] - 0.012, hc[1], 0], [hc[0] + 0.012, hc[1], 0], 0.095));
  c.push(T(cap('head', [sh[0] + 0.03 * nx, sh[1] + 0.03 * ny, 0], [sh[0] + 0.11 * nx + 0.01, sh[1] + 0.11 * ny, 0], 0.048), [1.15, 1.0, 0.95])); // 脖子
  // 手臂：两手扶把；打伞时右手举伞
  const umb = umbrellaPose(cfg);
  for (const s of [1, -1]) {
    const S = [sh[0] - 0.01, sh[1] - 0.03];
    if (s === 1 && umb) {
      const H = umb.hand, E = ik2(S, H, 0.30, 0.28, -1);
      c.push(T(cap('arm', [S[0], S[1], 0.19], [E[0], E[1], 0.21], 0.042), ARM_UP, SLEEVE));
      c.push(T(cap('arm', [E[0], E[1], 0.21], [H[0], H[1], H[2]], 0.034), ARM_LO));
    } else {
      const H = [g.bar[0], g.bar[1] + 0.035], E = ik2(S, H, 0.30, 0.28, -1);
      c.push(T(cap('arm', [S[0], S[1], 0.19 * s], [E[0], E[1], 0.215 * s], 0.042), ARM_UP, SLEEVE));
      c.push(T(cap('arm', [E[0], E[1], 0.215 * s], [H[0], H[1], 0.2 * s], 0.034), ARM_LO));
    }
  }
  for (const s of [1, -1]) {
    const ps = crank + (s < 0 ? Math.PI : 0);
    const ped = [g.bb[0] + CRANK * Math.cos(ps), g.bb[1] + CRANK * Math.sin(ps)];
    const An = [ped[0] - 0.04, ped[1] + 0.10], Hj = [hip[0], hip[1] - 0.03];
    const K = ik2(Hj, An, 0.43, 0.42, 1);
    c.push(T(cap('thigh', [Hj[0], Hj[1], 0.09 * s], [K[0], K[1], 0.11 * s], 0.066), [1.2, 1.17, 1.06, 0.93, 0.84], ['butt', 0.8, 'skin']));
    c.push(T(cap('shin', [K[0], K[1], 0.11 * s], [An[0], An[1], 0.12 * s], 0.045), [0.98, 1.2, 1.12, 0.86, 0.7], ['skin', 0.8, 'sock']));
    c.push(T(cap('foot', [An[0] - 0.055, An[1] - 0.065, 0.12 * s], [An[0] + 0.15, An[1] - 0.09, 0.12 * s], 0.04), [0.95, 1.08, 1.04, 0.95, 0.8]));
  }
  return c;
}
const ARM_UP = [1.16, 1.12, 1.0, 0.9, 0.86], ARM_LO = [1.05, 1.14, 1.0, 0.84, 0.74], SLEEVE = ['torso', 0.5, 'skin'];
export const RIDER_LEG_START = RIDER_IDX.legStart; // 腿部胶囊体的起始下标（之后 6 个）
export const CRANK_LEN = CRANK;

// 骑姿预设：上身角度和抬头角度
export const POSTURES = {
  aero:    { name: '趴低',   lean: 30, headUp: 38 },
  sport:   { name: '运动',   lean: 42, headUp: 25 },
  city:    { name: '通勤',   lean: 60, headUp: 18 },
  upright: { name: '坐直',   lean: 75, headUp: 10 },
  custom:  { name: '自定义' },
};

// 路边行人（站在原点，面朝车道）。look 只影响外观的底色。
export function pedestrianCapsules() {
  const L = (cp, look, k0 = 1, k1 = 1) => { cp.look = look; cp.taper = [k0, k1]; return cp; };
  const c = [];
  for (const s of [1, -1]) {
    c.push(L(cap('ped', [0, 0.5, 0.09 * s], [0, 0.88, 0.09 * s], 0.075), 'butt', 0.82, 1.15));   // 大腿
    c.push(L(cap('ped', [0, 0.1, 0.09 * s], [0, 0.47, 0.09 * s], 0.055), 'butt', 0.8, 1.15));    // 小腿
    c.push(L(cap('ped', [-0.03, 0.045, 0.09 * s], [0.12, 0.04, 0.09 * s], 0.045), 'foot'));       // 脚
    c.push(L(cap('ped', [0, 1.36, 0.2 * s], [0.02, 0.84, 0.22 * s], 0.042), 'arm', 1.15, 0.85)); // 手臂
  }
  c.push(L(cap('ped', [0, 1.0, 0], [0, 1.36, 0], 0.125, 1.45), 'torso', 0.9, 1.05)); // 躯干
  c.push(L(cap('ped', [0, 1.5, 0], [0, 1.55, 0], 0.048), 'head'));                   // 脖子
  c.push(L(cap('ped', [0.005, 1.64, 0], [0.015, 1.66, 0], 0.095), 'head'));          // 头
  return c;
}

// 挡泥板：绕轮轴的一段圆柱面。角度 θ 的约定见 docs/plan.md。
export function fenderShells(cfg) {
  const out = [];
  const add = (f, wheel, hubX) => {
    if (!f || !f.on) return;
    const th0 = Math.min(f.th0, f.th1) * DEG, th1 = Math.max(f.th0, f.th1) * DEG;
    out.push({ wheel, cx: hubX, cy: cfg.R, rf: cfg.R + f.gap, th0, th1, halfW: f.width / 2 });
  };
  add(cfg.fenderRear, 0, 0);
  add(cfg.fenderFront, 1, cfg.wheelbase);
  return out;
}

// 胶囊体的局部坐标架（在 z 方向按 zs 压缩后的空间里）。物理与渲染都用它，热力图格子才对得上。
export function capsuleFrame(c) {
  const zc = (c.a[2] + c.b[2]) / 2, zs = c.zs || 1;
  const ax = c.a[0], ay = c.a[1], az = (c.a[2] - zc) / zs;
  const bx = c.b[0], by = c.b[1], bz = (c.b[2] - zc) / zs;
  let ux = bx - ax, uy = by - ay, uz = bz - az;
  const len = Math.hypot(ux, uy, uz) || 1e-9;
  ux /= len; uy /= len; uz /= len;
  // e1 = u × ẑ（u 平行于 z 时改用 x̂）
  let e1x = uy, e1y = -ux, e1z = 0;
  let n = Math.hypot(e1x, e1y);
  if (n < 1e-6) { e1x = 1; e1y = 0; n = 1; }
  e1x /= n; e1y /= n;
  const e2x = uy * e1z - uz * e1y, e2y = uz * e1x - ux * e1z, e2z = ux * e1y - uy * e1x;
  return { zc, zs, a: [ax, ay, az], b: [bx, by, bz], u: [ux, uy, uz], len, e1: [e1x, e1y, e1z], e2: [e2x, e2y, e2z] };
}

export const BIN_U = 10, BIN_V = 12;

export const BIKE_PRESETS = {
  road:     { name: '公路车', R: 0.340, wheelbase: 1.00, tireW: 0.028, voidDepth: 0,      voidRatio: 0,    lean: 42 },
  commuter: { name: '通勤车', R: 0.350, wheelbase: 1.06, tireW: 0.038, voidDepth: 0.0015, voidRatio: 0.25, lean: 68 },
  mtb:      { name: '山地车', R: 0.370, wheelbase: 1.14, tireW: 0.057, voidDepth: 0.004,  voidRatio: 0.5,  lean: 55 },
  mini:     { name: '小轮车', R: 0.250, wheelbase: 0.98, tireW: 0.038, voidDepth: 0.001,  voidRatio: 0.2,  lean: 70 },
};

export const FENDER_PRESETS = {
  none:  { name: '不装',         rear: { on: false },                                              front: { on: false } },
  saver: { name: '短尾翼',       rear: { on: true, th0: 125, th1: 180, gap: 0.07, width: 0.07 },   front: { on: false } },
  clip:  { name: '快拆半包',     rear: { on: true, th0: 95, th1: 195, gap: 0.025, width: 0.05 },   front: { on: true, th0: 95, th1: 170, gap: 0.03, width: 0.05 } },
  full:  { name: '全包',         rear: { on: true, th0: 75, th1: 250, gap: 0.015, width: 0.045 },  front: { on: true, th0: 70, th1: 215, gap: 0.015, width: 0.045 } },
  flap:  { name: '全包加挡泥皮', rear: { on: true, th0: 50, th1: 250, gap: 0.015, width: 0.05 },   front: { on: true, th0: 35, th1: 215, gap: 0.015, width: 0.05 } },
};
