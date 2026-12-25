// 车速扫描：不渲染，批量跑多个车速，返回每个车速的读数。
import { Sim, runToEnd } from './sim.js';

export async function sweepSpeeds(cfg, speedsKmh, onProgress) {
  const out = [];
  for (let i = 0; i < speedsKmh.length; i++) {
    const kmh = speedsKmh[i];
    // 粒子粗一些以加快速度；水泊取固定长度，便于不同车速之间比较
    const sim = new Sim({ ...cfg, speed: kmh / 3.6, endless: false, parcel: Math.max(cfg.parcel, 1e-8), maxParticles: 40000 });
    runToEnd(sim);
    const s = sim.summary();
    out.push({ kmh, rider: s.rider, back: s.cats.back + s.cats.butt, legs: s.cats.thigh + s.cats.shin + s.cats.foot,
      front: s.cats.face + s.cats.chest + s.cats.arm, follower: s.cats.follower, fenderPct: s.fenderPct, treadEmit: s.treadEmit });
    if (onProgress) onProgress((i + 1) / speedsKmh.length);
    await new Promise(r => setTimeout(r, 0));
  }
  return out;
}

// 骑行者总落水量不超过 limit（mL）的最高车速；都超过则返回 null。
export function drySpeed(rows, limit = 1) {
  let best = null;
  for (const r of rows) { if (r.rider <= limit) best = r.kmh; else break; }
  return best;
}
