// 公式层：带水、脱离、水滴大小、阻力。全部是纯函数。
import { RHO_W, SIGMA, MU_W, RHO_A, MU_A, G, CAP_LEN, CAL } from './constants.js';

// 可复现的随机数（mulberry32）。
export function makeRng(seed) {
  let a = seed >>> 0;
  const rnd = () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  rnd.normal = () => {
    let u = 0;
    while (u < 1e-12) u = rnd();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rnd());
  };
  return rnd;
}

// 胎面光面部分带起的水膜厚度 m。
export function dragOutFilm(v) {
  if (v <= 0) return 0;
  const ca = MU_W * v / SIGMA;
  const hLL = 0.946 * CAP_LEN * Math.pow(ca, 2 / 3);
  const hD = 0.7 * Math.sqrt(MU_W * v / (RHO_W * G));
  return Math.min(hLL, hD);
}

// 胎面离开水面时的提拉速度。轮胎是滚动的：接地点对地静止，胎面在 θ 处以 v·sinθ 的速度抬起，
// 离开水深 d 的水面时 θ ≈ sqrt(2d/R)。所以提拉速度远小于车速，而且水越浅越小。
export function withdrawSpeed(v, depth, R) {
  return v * Math.min(1, Math.sqrt(2 * Math.min(depth, R) / R));
}

// 离开水面时胎面带起的水，分两部分（m，等效厚度）：
//   film   贴在胎面上的薄水膜（文献里的"毛细附着"），之后靠离心力甩出；
//   groove 胎纹沟槽里装的水（文献里的"胎纹带水"），离地后很快甩出。
// 两者之和不超过水深。tire 需要有 R、voidDepth、voidRatio。
export function pickupParts(v, depth, tire, k = 1) {
  if (depth <= 0 || v <= 0) return { film: 0, groove: 0 };
  let film = Math.min(dragOutFilm(withdrawSpeed(v, depth, tire.R || 0.34)) * k, CAL.filmSplit * depth);
  const vd = tire.voidDepth || 0;
  let groove = vd > 0 ? vd * (tire.voidRatio || 0) * Math.min(1, depth / vd) * k : 0;
  const tot = film + groove;
  if (tot > depth) { film *= depth / tot; groove *= depth / tot; }
  return { film, groove };
}
export function filmPickup(v, depth, tire, k = 1) {
  const p = pickupParts(v, depth, tire, k);
  return p.film + p.groove;
}

// 沟槽里的水甩空所需转过的角度（弧度）：水在离心加速度 v²/R 下走完沟深 g 要 sqrt(2gR)/v 秒，
// 乘以角速度 v/R 得 sqrt(2g/R)，与车速无关。沟越深，水被带得越高。
export function grooveDrainAngle(voidDepth, R) {
  return Math.sqrt(2 * voidDepth / R);
}

// 沾水的胎面宽度 m：胎截面圆弧浸入水中的弧长，不小于接地印痕宽度。
export function wettedWidth(depth, tireWidth) {
  if (depth <= 0) return 0;
  const r = tireWidth / 2;
  const arc = 2 * r * Math.acos(1 - Math.min(depth, r) / r);
  return Math.max(arc, contactWidth(tireWidth));
}
export function contactWidth(tireWidth) { return 0.55 * tireWidth; }

// 轮缘 θ 处把水膜向外拉的加速度：离心 + 重力沿径向的分量。
export function outwardAccel(v, R, theta) {
  return v * v / R + G * Math.cos(theta);
}

// 水膜在向外的加速度 a 下失稳（Rayleigh–Taylor）的增长率 1/s：无粘与薄膜粘性两种极限取小。
export function growthRate(h, a) {
  if (a <= 0 || h <= 0) return 0;
  const k = Math.sqrt(RHO_W * a / (3 * SIGMA));
  const sInv = Math.sqrt((2 / 3) * a * k * Math.tanh(k * h));
  const ra = RHO_W * a;
  const sVis = ra * ra * h * h * h / (12 * MU_W * SIGMA);
  return Math.min(sInv, sVis);
}

// 甩出水滴的体积中位直径 m。
export function dropMMD(a) {
  if (a <= 0) return CAL.dropMax;
  const d = CAL.dropK * Math.sqrt(SIGMA / (RHO_W * a));
  return Math.min(CAL.dropMax, Math.max(0.2e-3, d));
}

export function sampleDiameter(mmd, rnd, sigma = CAL.dropSigma) {
  const d = mmd * Math.exp(sigma * rnd.normal());
  return Math.min(CAL.dropMax, Math.max(CAL.dropMin, d));
}

// 阻力的线性化系数 k（1/s）：dv/dt = −k (v − 风速) + g。
export function dragK(urel, d) {
  if (urel < 1e-9) return 18 * MU_A / (RHO_W * d * d); // Stokes 极限
  const re = RHO_A * urel * d / MU_A;
  const cd = re < 1000 ? (24 / re) * (1 + 0.15 * Math.pow(re, 0.687)) : 0.44;
  return 0.75 * cd * RHO_A * urel / (RHO_W * d);
}

// 终端速度 m/s（用于校验阻力模型）。
export function terminalVelocity(d) {
  let v = 1;
  for (let i = 0; i < 200; i++) v = 0.5 * v + 0.5 * G / dragK(v, d) ;
  return v;
}

// 两侧水花：被挤开的水里飞到空中的比例（经验）。
export function splashAirFraction(v, depth) {
  if (depth <= 0) return 0;
  const fr = v / Math.sqrt(G * depth);
  // 水很浅时被挤开的水进了路面纹理，形不成水幕：按水深再打一个折扣
  const deep = 1 - Math.exp(-(depth / 0.005) * (depth / 0.005));
  return 0.3 * (1 - Math.exp(-fr / 8)) * deep;
}

// 稳定状态下，带起的水从接地点转一圈的甩出分布（确定性版本，用于画理论轨迹和测试）。
// 返回每个角度格甩出的比例（占带起总量）和转回接地点时的残留比例。
// 水膜：扰动累计增长量 A = ∫s dt 达到 N 之后才开始脱离，之后按 dh/dt = −s·h 变薄。
// 胎面水膜厚薄不均，用对数正态的五个分位来平均。
const QUANT = [-1.2816, -0.5244, 0, 0.5244, 1.2816];
export function shedProfile(v, R, parts, tire, N = CAL.shedN, bins = 72) {
  const frac = new Float64Array(bins), tot = parts.film + parts.groove;
  if (tot <= 0 || v <= 0) return { frac, residual: 1 };
  const omega = v / R, sub = 20, n = bins * sub, dth = 2 * Math.PI / n, dt = dth / omega;
  let residual = 0;
  for (const q of QUANT) {
    const f = Math.exp(CAL.filmSigma * q);
    let h = parts.film, A = 0;
    for (let i = 0; i < n; i++) {
      const s = growthRate(h * f, outwardAccel(v, R, (i + 0.5) * dth));
      A += s * dt;
      if (A >= N) { const lost = h * (1 - Math.exp(-s * dt)); h -= lost; frac[Math.floor(i / sub)] += lost / tot / QUANT.length; }
    }
    residual += h / tot / QUANT.length;
  }
  if (parts.groove > 0) {
    const thd = grooveDrainAngle(tire.voidDepth, R);
    let g = parts.groove;
    for (let i = 0; i < n; i++) { const lost = g * (1 - Math.exp(-dth / thd)); g -= lost; frac[Math.floor(i / sub)] += lost / tot; }
    residual += g / tot;
  }
  return { frac, residual };
}

// ---- 雨 ----
// 雨滴粒径按 Marshall–Palmer 分布（1948）：N(D) ∝ exp(−ΛD)，Λ = 4.1·R^−0.21 mm⁻¹，R 为雨强 mm/h。
// 这里按体积抽样（每个粒子代表等量的水），体积分布 ∝ D³·exp(−ΛD)，即形状参数为 4 的伽马分布。返回直径 m。
export function rainLambda(rateMmH) { return 4.1 * Math.pow(Math.max(0.05, rateMmH), -0.21); }
export function sampleRainDiameter(rateMmH, rnd) {
  const g = -Math.log(Math.max(1e-300, rnd() * rnd() * rnd() * rnd()));
  return Math.min(6e-3, Math.max(0.3e-3, g / rainLambda(rateMmH) * 1e-3));
}
// 终端速度查表（0.1 mm 一格，到 6 mm），生成雨滴时用。
const VT_TABLE = new Float32Array(61);
for (let i = 1; i <= 60; i++) VT_TABLE[i] = terminalVelocity(i * 1e-4);
export function terminalVelocityFast(d) {
  const x = Math.min(59.999, Math.max(1, d * 1e4)), i = Math.floor(x);
  return VT_TABLE[i] + (VT_TABLE[i + 1] - VT_TABLE[i]) * (x - i);
}
