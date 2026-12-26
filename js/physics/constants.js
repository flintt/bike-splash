// 物性常数（20 °C 左右），国际单位制。
export const RHO_W = 998;       // 水密度 kg/m³
export const SIGMA = 0.0728;    // 水的表面张力 N/m
export const MU_W = 1.0e-3;     // 水的动力粘度 Pa·s
export const RHO_A = 1.2;       // 空气密度 kg/m³
export const MU_A = 1.81e-5;    // 空气动力粘度 Pa·s
export const G = 9.81;          // 重力加速度 m/s²
export const CAP_LEN = Math.sqrt(SIGMA / (RHO_W * G)); // 毛细长度，约 2.7 mm

// 校准系数与经验参数（docs/plan.md 第三节）。
export const CAL = {
  shedN: 4,          // 水膜扰动增长到 e^N 倍才开始脱离（校准量，页面里可调）
  filmSigma: 0.4,    // 胎面水膜厚薄不均的程度（对数正态 σ）
  dripD: 4e-3,       // 伞沿滴下的水滴直径 m
  dripBias: 12,      // 伞面倾斜时水往低处汇集的集中程度（乘以倾角的正弦）
  bowShare: 0.5,     // 被挤开的水里走车头波的比例（其余走侧波）
  bowZeta: 0.2,      // 车头波相对车身的速度占车速的比例
  dropK: 2.0,        // 水滴体积中位直径系数
  dropSigma: 0.5,    // 对数正态分布的 σ
  dropMin: 0.08e-3,  // 直径下限 m
  dropMax: 6e-3,     // 直径上限 m
  filmSplit: 0.5,    // 水膜分裂时轮胎最多带走的水深比例
  latSigma: 3 * Math.PI / 180,   // 甩出方向横向散布
  tanSigma: 3 * Math.PI / 180,   // 甩出方向面内散布
  crownBias: 0.08,   // 胎冠弧面引起的横向偏角系数
  splashMMD: 3e-3,   // 两侧水花的体积中位直径
};
