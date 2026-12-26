// 一个模拟对应的三维场景。场景以车身为参照：车在原点，路面和水滴向后移动。
import * as THREE from 'three';
import { BIN_U, BIN_V, bikeLayout, CRANK_LEN, RIDER_IDX } from '../physics/geometry.js';
import { shedProfile, pickupParts, dropMMD, outwardAccel } from '../physics/model.js';
import { CATS } from '../physics/sim.js';

const SUB_U = 3, SUB_V = 2;
const VERTS_PER_BIN = SUB_U * SUB_V * 6;

export const PALETTES = {
  water: { dry: [0.80, 0.78, 0.72], stops: [[0.49, 0.77, 0.91], [0.16, 0.44, 0.86], [0.10, 0.16, 0.54]], drop: [0.75, 0.90, 1.0], splash: [0.60, 0.78, 0.95] },
  mud:   { dry: [0.80, 0.78, 0.72], stops: [[0.72, 0.58, 0.40], [0.47, 0.33, 0.18], [0.23, 0.15, 0.08]], drop: [0.72, 0.58, 0.42], splash: [0.62, 0.50, 0.36] },
};
// 热力图量程（mL/m²），对数刻度。
export const HEAT_MIN = 1, HEAT_MAX = 1000;

function heatColor(density, pal, out, o, dry = pal.dry) {
  let t = 0;
  if (density > HEAT_MIN) {
    t = Math.min(1, Math.log(density / HEAT_MIN) / Math.log(HEAT_MAX / HEAT_MIN));
    t = 0.12 + 0.88 * t; // 刚超过量程下限就带一点颜色，看得出"沾到了"
  }
  const x = t * 3, i = Math.min(2, Math.floor(x)), f = x - i;
  const a = i === 0 ? dry : pal.stops[i - 1], b = pal.stops[i];
  out[o] = a[0] + (b[0] - a[0]) * f; out[o + 1] = a[1] + (b[1] - a[1]) * f; out[o + 2] = a[2] + (b[2] - a[2]) * f;
}
export function heatCss(density, palName) {
  const c = [0, 0, 0]; heatColor(density, PALETTES[palName], c, 0);
  return `rgb(${c.map(x => Math.round(x * 255)).join(',')})`;
}

// 带热力图格子的胶囊体。局部坐标：X=e1，Y=轴向，Z=e2。
// shape：沿轴线等距的粗细比例，中间用平滑插值。
function shapeAt(shape, t) {
  const x = Math.min(1, Math.max(0, t)) * (shape.length - 1), i = Math.min(shape.length - 2, Math.floor(x)), f = x - i;
  return shape[i] + (shape[i + 1] - shape[i]) * f * f * (3 - 2 * f);
}
function heatCapsuleGeometry(r, len, shape = [1, 1]) {
  const nu = BIN_U * SUB_U, nv = BIN_V * SUB_V, total = len + 2 * r;
  const pos = new Float32Array(BIN_U * BIN_V * VERTS_PER_BIN * 3), nor = new Float32Array(pos.length), col = new Float32Array(pos.length);
  const pt = (iu, iv, P, N, o) => {
    const s = -r + total * iu / nu, ang = -Math.PI + 2 * Math.PI * iv / nv;
    let rho, ny;
    if (s < 0) { rho = Math.sqrt(Math.max(0, r * r - s * s)); ny = s; }
    else if (s > len) { const d = s - len; rho = Math.sqrt(Math.max(0, r * r - d * d)); ny = d; }
    else { rho = r; ny = 0; }
    const c = Math.cos(ang), sn = Math.sin(ang);
    const kk = shapeAt(shape, s / len);
    rho *= kk;
    P[o] = rho * c; P[o + 1] = s; P[o + 2] = rho * sn;
    rho /= kk;
    N[o] = rho * c / r; N[o + 1] = ny / r; N[o + 2] = rho * sn / r;
  };
  for (let bu = 0; bu < BIN_U; bu++) for (let bv = 0; bv < BIN_V; bv++) {
    let o = (bu * BIN_V + bv) * VERTS_PER_BIN * 3;
    for (let su = 0; su < SUB_U; su++) for (let sv = 0; sv < SUB_V; sv++) {
      const iu = bu * SUB_U + su, iv = bv * SUB_V + sv;
      for (const [du, dv] of [[0, 0], [1, 0], [1, 1], [0, 0], [1, 1], [0, 1]]) { pt(iu + du, iv + dv, pos, nor, o); o += 3; }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

const _B = new THREE.Matrix4(), _Z = new THREE.Matrix4();
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3();
// 把网格放到胶囊体 o（sim 里 prepCap 的结果）所在位置。center=true 时局部原点在轴的中点。
function placeOnCapsule(mesh, o, center) {
  _v1.set(o.e1x, o.e1y, o.e1z); _v2.set(o.ux, o.uy, o.uz); _v3.set(o.e2x, o.e2y, o.e2z);
  _B.makeBasis(_v1, _v2, _v3);
  const h = center ? o.len / 2 : 0;
  _B.setPosition(o.ax + o.ux * h, o.ay + o.uy * h, o.az + o.uz * h);
  _Z.makeScale(1, 1, o.zs).setPosition(0, 0, o.zc);
  mesh.matrix.multiplyMatrices(_Z, _B);
  mesh.matrixAutoUpdate = false;
  mesh.matrixWorldNeedsUpdate = true;
}

// 把一个普通物体（或一组物体）摆到胶囊体 o 上：局部 X = e1，Y = 轴向，Z = e1 × 轴（右手系，不会翻面）。
function placeRH(obj, o) {
  _v1.set(o.e1x, o.e1y, o.e1z); _v2.set(o.ux, o.uy, o.uz); _v3.crossVectors(_v1, _v2);
  obj.matrix.makeBasis(_v1, _v2, _v3).setPosition(o.ax, o.ay, o.az * o.zs + o.zc);
  obj.matrixAutoUpdate = false; obj.matrixWorldNeedsUpdate = true;
}
const _up = new THREE.Vector3(0, 1, 0);
// 两点之间的一根圆管。
function tube(parent, a, b, r, mat, seg = 8) {
  const d = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]), len = d.length();
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, seg), mat);
  m.position.set((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2);
  m.quaternion.setFromUnitVectors(_up, d.divideScalar(len || 1));
  parent.add(m); return m;
}
function box(parent, size, pos, rotZ, mat) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(...size), mat);
  m.position.set(...pos); m.rotation.z = rotZ; parent.add(m); return m;
}

function roadTexture() {
  const c = document.createElement('canvas'); c.width = 512; c.height = 1024;
  const g = c.getContext('2d');
  g.fillStyle = '#2b3036'; g.fillRect(0, 0, 512, 1024);
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 9000; i++) {
    const v = 40 + rnd() * 30 | 0;
    g.fillStyle = `rgba(${v + 10},${v + 14},${v + 20},${0.25 + rnd() * 0.4})`;
    g.fillRect(rnd() * 512, rnd() * 1024, 1 + rnd() * 2, 1 + rnd() * 2);
  }
  // 画布的 u 对应前进方向（4 m 一格），v 对应横向（8 m）
  g.fillStyle = 'rgba(225,225,215,0.75)';
  g.fillRect(0, 1024 * (1.6 / 8), 256, 14);       // 左侧虚线
  g.fillStyle = 'rgba(225,225,215,0.6)';
  g.fillRect(0, 1024 * (6.3 / 8), 512, 12);       // 右侧路缘线
  g.fillStyle = 'rgba(255,255,255,0.10)';
  g.fillRect(0, 0, 3, 1024);                      // 每 4 m 一道细接缝，给速度感
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 4;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

const PARTICLE_VS = `
attribute float size; attribute float src;
uniform float uScale; uniform float uBoost;
varying float vSrc;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  // 雨滴（src = 3）画得小一些、淡一些，不抢溅水的戏
  float rain = step(2.5, src) * step(src, 3.5);
  gl_PointSize = clamp(size * uBoost * uScale / max(0.1, -mv.z) * (1.0 - 0.45 * rain), 1.0, 20.0);
  vSrc = src;
}`;
const PARTICLE_FS = `
uniform vec3 uDrop; uniform vec3 uSplash;
varying float vSrc;
void main() {
  vec2 p = gl_PointCoord - 0.5; float r = dot(p, p);
  if (r > 0.25) discard;
  float rain = step(2.5, vSrc) * step(vSrc, 3.5);
  vec3 c = rain > 0.5 ? vec3(0.78, 0.84, 0.9) : (vSrc > 1.5 && vSrc < 2.5) ? uSplash : uDrop;
  gl_FragColor = vec4(c * (1.0 - r * 1.2), 0.85 - 0.5 * rain);
}`;
// 拖尾：每个水滴画一小段相对车身的运动轨迹（相当于 1/50 秒曝光），看起来是水线而不是雪球。
const STREAK_VS = `
attribute float alpha; attribute float src;
varying float vA; varying float vSrc;
void main() { vA = alpha; vSrc = src; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const STREAK_FS = `
uniform vec3 uDrop; uniform vec3 uSplash;
varying float vA; varying float vSrc;
void main() {
  float rain = step(2.5, vSrc) * step(vSrc, 3.5);
  vec3 c = rain > 0.5 ? vec3(0.78, 0.84, 0.9) : (vSrc > 1.5 && vSrc < 2.5) ? uSplash : uDrop;
  gl_FragColor = vec4(c, vA * (0.75 - 0.45 * rain));
}`;
const STREAK_T = 0.02;

// 各部位干燥时的底色：上衣、短裤、皮肤、鞋。
const PART_DRY = {
  torso: [0.93, 0.91, 0.85], butt: [0.36, 0.39, 0.44], thigh: [0.36, 0.39, 0.44],
  head: [0.86, 0.70, 0.58], arm: [0.86, 0.70, 0.58], shin: [0.86, 0.70, 0.58],
  foot: [0.92, 0.92, 0.90], ped: [0.62, 0.64, 0.60],
  skin: [0.86, 0.70, 0.58], sock: [0.70, 0.73, 0.77],
};
const TRACE_COLORS = { rider: [1.0, 0.45, 0.25], frame: [0.75, 0.75, 0.75], fender: [0.35, 0.9, 0.5], ground: [0.45, 0.7, 1.0], other: [1.0, 0.85, 0.3] };

export class World3D {
  constructor(sim) {
    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.Fog(0x2a3440, 18, 60);
    this.scene.add(new THREE.HemisphereLight(0xcfe0f0, 0x30363d, 1.5));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6); sun.position.set(-3, 6, 4); this.scene.add(sun);

    this.roadTex = roadTexture();
    this.roadTex.repeat.set(80 / 4, 1);
    const road = new THREE.Mesh(new THREE.PlaneGeometry(80, 8), new THREE.MeshStandardMaterial({ map: this.roadTex, roughness: 0.95 }));
    road.rotation.x = -Math.PI / 2; this.scene.add(road);

    this.waterMat = new THREE.MeshStandardMaterial({ color: 0x55809f, roughness: 0.12, metalness: 0.3, transparent: true, opacity: 0.72 });
    this.heatMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 });
    this.helmetMat = new THREE.MeshStandardMaterial({ color: 0xf2f2ee, roughness: 0.35 });
    this.helmetMat2 = new THREE.MeshStandardMaterial({ color: 0x9fb4c4, roughness: 0.35 });
    this.darkMat = new THREE.MeshStandardMaterial({ color: 0x1c1f24, roughness: 0.6, metalness: 0.4 });
    this.metalMat = new THREE.MeshStandardMaterial({ color: 0xb9c0c8, roughness: 0.35, metalness: 0.85 });
    this.rubberMat = new THREE.MeshStandardMaterial({ color: 0x222428, roughness: 0.95 });
    this.skinMat = new THREE.MeshStandardMaterial({ color: new THREE.Color(...PART_DRY.skin), roughness: 0.8 });
    this.jerseyMat = new THREE.MeshStandardMaterial({ color: new THREE.Color(...PART_DRY.torso), roughness: 0.8 });
    this.lensMat = new THREE.MeshStandardMaterial({ color: 0x14181d, roughness: 0.15, metalness: 0.6 });
    this.bottleMat = new THREE.MeshStandardMaterial({ color: 0xd9e3ec, roughness: 0.5 });
    this.tailMat = new THREE.MeshStandardMaterial({ color: 0xff3b30, emissive: 0xaa1510, roughness: 0.4 });
    this.headlightMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xbfc4b0, roughness: 0.3 });
    this.spokeDarkMat = new THREE.LineBasicMaterial({ color: 0x30353b });
    this.shadowMat = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.22, depthWrite: false });
    this.frameMat = new THREE.MeshStandardMaterial({ color: 0xc8402e, roughness: 0.5, metalness: 0.3 });
    this.ghostFrameMat = new THREE.MeshStandardMaterial({ color: 0x5f7f52, roughness: 0.5, metalness: 0.3 });
    this.tireMat = new THREE.MeshStandardMaterial({ color: 0x15171a, roughness: 0.9 });
    this.rimMat = new THREE.MeshStandardMaterial({ color: 0x9aa3ad, roughness: 0.4, metalness: 0.7 });
    this.fenderMat = new THREE.MeshStandardMaterial({ color: 0x8fe0a8, roughness: 0.6, side: THREE.DoubleSide, transparent: true, opacity: 0.9 });
    this.spokeMat = new THREE.LineBasicMaterial({ color: 0xaab2bb, transparent: true, opacity: 0.55 });

    this.dyn = new THREE.Group(); this.scene.add(this.dyn);   // 随配置重建的部分
    this.palette = 'water';
    this.showHeat = true;

    // 水滴
    const cap = sim.cfg.maxParticles;
    this.pPos = new Float32Array(cap * 3);
    const pg = new THREE.BufferGeometry();
    pg.setAttribute('position', new THREE.BufferAttribute(this.pPos, 3).setUsage(THREE.DynamicDrawUsage));
    pg.setAttribute('size', new THREE.BufferAttribute(sim.pd, 1).setUsage(THREE.DynamicDrawUsage));
    pg.setAttribute('src', new THREE.BufferAttribute(sim.psrc, 1).setUsage(THREE.DynamicDrawUsage));
    this.pMat = new THREE.ShaderMaterial({
      vertexShader: PARTICLE_VS, fragmentShader: PARTICLE_FS, transparent: true, depthWrite: false,
      uniforms: { uScale: { value: 800 }, uBoost: { value: 4 }, uDrop: { value: new THREE.Color() }, uSplash: { value: new THREE.Color() } },
    });
    this.points = new THREE.Points(pg, this.pMat); this.points.frustumCulled = false;
    this.scene.add(this.points);
    this.sPos = new Float32Array(cap * 6);
    const sAlpha = new Float32Array(cap * 2); for (let i = 0; i < cap; i++) sAlpha[i * 2] = 1;
    this.sSrc = new Float32Array(cap * 2);
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.BufferAttribute(this.sPos, 3).setUsage(THREE.DynamicDrawUsage));
    sg.setAttribute('alpha', new THREE.BufferAttribute(sAlpha, 1));
    sg.setAttribute('src', new THREE.BufferAttribute(this.sSrc, 1).setUsage(THREE.DynamicDrawUsage));
    this.sMat = new THREE.ShaderMaterial({ vertexShader: STREAK_VS, fragmentShader: STREAK_FS, transparent: true, depthWrite: false,
      uniforms: { uDrop: this.pMat.uniforms.uDrop, uSplash: this.pMat.uniforms.uSplash } });
    this.streaks = new THREE.LineSegments(sg, this.sMat); this.streaks.frustumCulled = false;
    this.scene.add(this.streaks);
    this.frame = 0;
    this.rebuild(sim);
  }

  _clearDyn() {
    this.dyn.traverse(o => { if (o.geometry) o.geometry.dispose(); });
    this.dyn.clear();
  }

  // 配置变了：重建车、人、挡泥板、水泊、轨迹。
  rebuild(sim) {
    this.sim = sim;
    const c = sim.cfg;
    this._clearDyn();
    this.points.geometry.setAttribute('size', new THREE.BufferAttribute(sim.pd, 1).setUsage(THREE.DynamicDrawUsage));
    this.points.geometry.setAttribute('src', new THREE.BufferAttribute(sim.psrc, 1).setUsage(THREE.DynamicDrawUsage));
    this.heats = [];
    this.liveExtras = [];   // 要跟着腿动的外观件

    // 水泊
    if (c.endless) {
      this.puddle = new THREE.Mesh(new THREE.PlaneGeometry(80, 2.4), this.waterMat);
    } else {
      const L = c.puddleLen, w = 1.8, r = Math.min(0.6, L / 2.2), sh = new THREE.Shape();
      sh.moveTo(r, -w / 2); sh.lineTo(L - r, -w / 2); sh.quadraticCurveTo(L, -w / 2, L, 0);
      sh.quadraticCurveTo(L, w / 2, L - r, w / 2); sh.lineTo(r, w / 2); sh.quadraticCurveTo(0, w / 2, 0, 0);
      sh.quadraticCurveTo(0, -w / 2, r, -w / 2);
      this.puddle = new THREE.Mesh(new THREE.ShapeGeometry(sh, 8), this.waterMat);
    }
    this.puddle.rotation.x = -Math.PI / 2; this.puddle.position.y = 0.004;
    this.dyn.add(this.puddle);

    // 主车
    this.bike = new THREE.Group(); this.dyn.add(this.bike);
    this.wheelsMain = this._buildBike(this.bike, sim.main, sim.main.nRider, this.frameMat, c);
    for (const s of sim.main.shells) {
      this.bike.add(this._fenderMesh(s));
      // 支撑杆：从轮轴到挡泥板两侧
      const pts = [];
      for (const th of [s.th0 + 0.15 * (s.th1 - s.th0), s.th0 + 0.85 * (s.th1 - s.th0)]) for (const z of [-1, 1])
        pts.push(s.cx, s.cy, z * 0.07, s.cx - s.rf * Math.sin(th), s.cy - s.rf * Math.cos(th), z * s.halfW);
      const sg = new THREE.BufferGeometry(); sg.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      this.bike.add(new THREE.LineSegments(sg, this.spokeDarkMat));
    }
    if (sim.umb) this._umbrella(this.bike, sim.umb);
    // 后车
    this.followerGroup = null;
    if (sim.follower) {
      this.followerGroup = new THREE.Group(); this.followerGroup.position.x = sim.followerOffset;
      this.dyn.add(this.followerGroup);
      this.wheelsFollower = this._buildBike(this.followerGroup, sim.follower, sim.main.nRider, this.ghostFrameMat, c);
    }
    // 行人
    this.pedGroup = null;
    if (sim.ped) {
      this.pedGroup = new THREE.Group(); this.pedGroup.position.z = sim.ped.z; this.dyn.add(this.pedGroup);
      for (const o of sim.ped.caps) this._heatMesh(this.pedGroup, o, 'ped');
    }
    this._buildTraces();
    this.link(sim);
    this.updateHeat(true);
  }

  _heatMesh(parent, o, who) {
    const m = new THREE.Mesh(heatCapsuleGeometry(o.r, o.len, o.src.shape || o.src.taper), this.heatMat);
    placeOnCapsule(m, o, false);
    parent.add(m);
    m.userData.heat = this.heats.length;
    // 每一圈格子的干燥底色：有 tone 的部件分两段（袖口、裤脚、袜子）
    const base = PART_DRY[o.src.look || o.part] || PALETTES.water.dry, tone = o.src.tone, dryU = [];
    for (let bu = 0; bu < BIN_U; bu++) {
      const t = (-o.r + (o.len + 2 * o.r) * (bu + 0.5) / BIN_U) / (o.len || 1);
      dryU.push(tone ? PART_DRY[t < tone[1] ? tone[0] : tone[2]] : base);
    }
    this.heats.push({ mesh: m, who, cap: o, dryU, area: Math.PI * 2 * o.r * (o.len + 2 * o.r) * Math.sqrt(o.zs) / (BIN_U * BIN_V) });
    return m;
  }

  _buildBike(parent, group, nRider, frameMat, c) {
    for (let i = 0; i < group.caps.length; i++) {
      const o = group.caps[i];
      if (i < nRider) this._heatMesh(parent, o, frameMat === this.frameMat ? 'main' : 'follower');
      else {
        const m = new THREE.Mesh(new THREE.CapsuleGeometry(o.r, o.len, 4, 12), o.src.look === 'dark' ? this.darkMat : frameMat);
        placeOnCapsule(m, o, true); parent.add(m);
      }
    }
    this._riderExtras(parent, group, frameMat === this.frameMat ? this.helmetMat : this.helmetMat2, frameMat === this.frameMat);
    this._bikeExtras(parent, c);
    // 曲柄、脚踏、牙盘（只是外观）
    const lay = bikeLayout(c), crank = new THREE.Group();
    crank.position.set(lay.bb[0], lay.bb[1], 0);
    for (const sgn of [1, -1]) {
      const arm = new THREE.Mesh(new THREE.BoxGeometry(CRANK_LEN, 0.022, 0.012), this.darkMat);
      arm.position.set(sgn * CRANK_LEN / 2, 0, sgn * 0.075); crank.add(arm);
      const ped = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.016, 0.085), this.darkMat);
      ped.position.set(sgn * CRANK_LEN, 0, sgn * 0.125); crank.add(ped);
      ped.userData.pedal = true;
    }
    // 牙盘：齿圈加五爪
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.076, 0.098, 44), new THREE.MeshStandardMaterial({ color: 0x3a4048, roughness: 0.4, metalness: 0.8, side: THREE.DoubleSide }));
    ring.position.z = 0.05; crank.add(ring);
    for (let k = 0; k < 5; k++) { const a = k * Math.PI * 2 / 5 + 0.3; box(crank, [0.08, 0.012, 0.005], [0.04 * Math.cos(a), 0.04 * Math.sin(a), 0.05], a, this.darkMat); }
    tube(crank, [0, 0, -0.085], [0, 0, 0.085], 0.012, this.metalMat);
    parent.add(crank);
    const shadow = new THREE.Mesh(new THREE.CircleGeometry(1, 32), this.shadowMat);
    shadow.rotation.x = -Math.PI / 2; shadow.scale.set(c.wheelbase / 2 + c.R + 0.1, 0.3, 1);
    shadow.position.set(c.wheelbase / 2, 0.007, 0); parent.add(shadow);
    const wheels = [];
    wheels.crank = crank;
    const rt = c.tireW / 2;
    for (const hubX of [0, c.wheelbase]) {
      const rear = hubX === 0, w = new THREE.Group(); w.position.set(hubX, c.R, 0);
      w.add(new THREE.Mesh(new THREE.TorusGeometry(c.R - rt, rt, 12, 64), this.tireMat));
      // 轮圈：有一定深度的截面绕一圈
      const ro = c.R - 2 * rt + 0.003, hw = Math.max(0.009, rt * 0.75);
      const rim = new THREE.Mesh(new THREE.LatheGeometry([[ro - 0.022, -hw * 0.55], [ro, -hw], [ro, hw], [ro - 0.022, hw * 0.55], [ro - 0.022, -hw * 0.55]].map(p => new THREE.Vector2(p[0], p[1])), 64), this.rimMat);
      rim.rotation.x = Math.PI / 2; w.add(rim);
      // 花鼓和辐条：28 根，左右交替，切向编法
      const hl = rear ? 0.065 : 0.05, fr = 0.022, rr = ro - 0.02, sp = [];
      tube(w, [0, 0, -hl], [0, 0, hl], 0.014, this.metalMat);
      for (const zf of [-1, 1]) { const fl = new THREE.Mesh(new THREE.CylinderGeometry(fr, fr, 0.004, 20), this.metalMat); fl.rotation.x = Math.PI / 2; fl.position.z = zf * (hl - 0.02); w.add(fl); }
      for (let k = 0; k < 28; k++) {
        const a = k * Math.PI * 2 / 28, side = k % 2 ? 1 : -1, lead = (k % 4 < 2 ? 1 : -1) * 1.1;
        sp.push(fr * Math.cos(a + lead), fr * Math.sin(a + lead), side * (hl - 0.02), rr * Math.cos(a), rr * Math.sin(a), 0);
      }
      const sg = new THREE.BufferGeometry(); sg.setAttribute('position', new THREE.Float32BufferAttribute(sp, 3));
      w.add(new THREE.LineSegments(sg, this.spokeMat));
      if (rear) for (const [k, cr] of [[0, 0.046], [1, 0.038], [2, 0.03]]) { const cog = new THREE.Mesh(new THREE.CylinderGeometry(cr, cr, 0.004, 28), this.metalMat); cog.rotation.x = Math.PI / 2; cog.position.z = 0.036 + k * 0.007; w.add(cog); }
      // 气门嘴
      box(w, [0.006, 0.035, 0.006], [0, -(ro - 0.035), 0], 0, this.darkMat);
      parent.add(w); wheels.push(w);
    }
    return wheels;
  }

  // 车上的细节：传动、车把、座杆、刹车、水壶、车灯。只是外观，不参与碰撞。
  _bikeExtras(parent, c) {
    const g = bikeLayout(c), R = c.R, dk = this.darkMat, mt = this.metalMat;
    // 链条和后拨
    const zc = 0.047, Rc = 0.097, rc = 0.04;
    tube(parent, [g.bb[0], g.bb[1] + Rc, zc], [0, R + rc, zc], 0.004, dk, 5);
    const dp = [0.035, R - 0.115];
    tube(parent, [g.bb[0], g.bb[1] - Rc, zc], [dp[0], dp[1] - 0.018, zc], 0.004, dk, 5);
    tube(parent, [dp[0] + 0.018, dp[1], zc], [0.012, R - rc, zc], 0.004, dk, 5);
    box(parent, [0.03, 0.085, 0.014], [0.03, R - 0.075, zc + 0.012], 0.25, dk);
    for (const yy of [dp[1], R - 0.07]) { const pu = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.006, 14), mt); pu.rotation.x = Math.PI / 2; pu.position.set(dp[0], yy, zc); parent.add(pu); }
    // 座杆（银色）和坐垫下的尾灯
    const st = [g.saddle[0] - g.cluster[0], g.saddle[1] - 0.04 - g.cluster[1]], sl = Math.hypot(st[0], st[1]) || 1;
    tube(parent, [g.cluster[0] + st[0] / sl * 0.03, g.cluster[1] + st[1] / sl * 0.03, 0], [g.saddle[0], g.saddle[1] - 0.045, 0], 0.0195, mt, 12);
    box(parent, [0.02, 0.045, 0.035], [g.saddle[0] - 0.035, g.saddle[1] - 0.1, 0], 0.28, this.tailMat);
    // 车把：趴得低用弯把，否则用平把
    const bx = g.bar[0], by = g.bar[1];
    if (c.lean < 50) {
      for (const s of [1, -1]) {
        const z = 0.2 * s, pts = [[bx, by, z], [bx + 0.075, by, z], [bx + 0.105, by - 0.04, z], [bx + 0.075, by - 0.115, z], [bx - 0.02, by - 0.13, z]].map(p => new THREE.Vector3(...p));
        parent.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 20, 0.0125, 8), dk));
        tube(parent, [bx + 0.07, by + 0.005, z], [bx + 0.105, by + 0.05, z], 0.017, this.rubberMat, 10);   // 手变头
        tube(parent, [bx + 0.105, by + 0.035, z], [bx + 0.1, by - 0.09, z], 0.006, mt, 6);                // 刹车把
      }
    } else {
      for (const s of [1, -1]) {
        tube(parent, [bx, by, 0.2 * s], [bx, by, 0.3 * s], 0.014, dk, 10);
        tube(parent, [bx, by, 0.215 * s], [bx, by, 0.3 * s], 0.018, this.rubberMat, 12);                   // 握把
        tube(parent, [bx + 0.03, by - 0.01, 0.2 * s], [bx + 0.05, by - 0.025, 0.29 * s], 0.005, mt, 6);    // 刹车把
      }
    }
    // 车头灯
    box(parent, [0.04, 0.03, 0.035], [bx + 0.035, by - 0.03, 0], 0, dk);
    box(parent, [0.006, 0.024, 0.028], [bx + 0.057, by - 0.03, 0], 0, this.headlightMat);
    // 前后刹车夹器
    box(parent, [0.03, 0.05, 0.07], [g.crown[0] + 0.012, g.crown[1] - 0.012, 0], -0.3, dk);
    const sd = [g.cluster[0], g.cluster[1] - R], sn = Math.hypot(sd[0], sd[1]) || 1;
    box(parent, [0.03, 0.045, 0.07], [sd[0] / sn * (R + 0.03), R + sd[1] / sn * (R + 0.03), 0], -0.4, dk);
    // 水壶（车架够大时）
    const dt = [g.crown[0] - g.bb[0], g.crown[1] + 0.03 - g.bb[1]], dl = Math.hypot(dt[0], dt[1]);
    if (dl > 0.5) {
      const ux = dt[0] / dl, uy = dt[1] / dl, px = g.bb[0] + ux * dl * 0.42 - uy * 0.052, py = g.bb[1] + uy * dl * 0.42 + ux * 0.052;
      tube(parent, [px - ux * 0.085, py - uy * 0.085, 0], [px + ux * 0.065, py + uy * 0.065, 0], 0.034, this.bottleMat, 16);
      tube(parent, [px + ux * 0.065, py + uy * 0.065, 0], [px + ux * 0.1, py + uy * 0.1, 0], 0.02, dk, 12);
    }
    // 前后轴的快拆
    for (const hx of [0, c.wheelbase]) tube(parent, [hx, R, -0.075], [hx, R, 0.075], 0.006, dk, 6);
  }

  // 头盔和手（只是外观，不参与碰撞和热力图）。
  _riderExtras(parent, group, helmetMat, live) {
    const caps = group.caps, skin = this.skinMat;
    // 头：头盔（带通风槽和帽檐）、眼镜、鼻子，整体略向前低
    const head = caps[RIDER_IDX.head], hx = head.ax + head.ux * head.len / 2, hy = head.ay + head.uy * head.len / 2, hr = head.r;
    const hg = new THREE.Group(); hg.position.set(hx, hy, 0); hg.rotation.z = -0.2; parent.add(hg);
    const helmet = new THREE.Mesh(new THREE.SphereGeometry(hr * 1.14, 32, 16, 0, Math.PI * 2, 0, Math.PI * 0.53), helmetMat);
    helmet.scale.set(1.22, 1, 1.0); helmet.position.set(-0.016, 0.012, 0); helmet.rotation.z = -0.06; hg.add(helmet);
    for (const z of [-0.042, 0, 0.042]) {
      const vent = new THREE.Mesh(new THREE.CapsuleGeometry(0.007, 0.085 - Math.abs(z) * 0.5, 3, 8), this.darkMat);
      vent.rotation.z = Math.PI / 2 - 0.12; vent.position.set(-0.012, hr * 1.14 + 0.006 - Math.abs(z) * 0.2, z); hg.add(vent);
    }
    box(hg, [0.075, 0.008, 0.135], [0.098, 0.045, 0], -0.18, helmetMat);            // 帽檐
    // 眼镜：绕脸半圈的一条镜片带
    const lens = new THREE.Mesh(new THREE.TorusGeometry(hr * 0.97, 0.012, 8, 28, Math.PI * 0.95), this.lensMat);
    lens.rotation.set(Math.PI / 2, 0, 0); lens.rotation.z = -Math.PI * 0.475; lens.scale.set(1, 1, 1.5); lens.position.set(0.004, -0.014, 0); hg.add(lens);
    const nose = new THREE.Mesh(new THREE.SphereGeometry(0.014, 10, 8), skin); nose.scale.set(1.1, 1.3, 0.9); nose.position.set(hr * 0.98, -0.042, 0); hg.add(nose);
    for (const z of [-hr * 0.98, hr * 0.98]) { const ear = new THREE.Mesh(new THREE.SphereGeometry(0.02, 10, 8), skin); ear.scale.set(0.7, 1, 0.4); ear.position.set(-0.005, -0.012, z); hg.add(ear); }
    // 手：手掌、握着的手指、拇指
    for (const k of [RIDER_IDX.foreR, RIDER_IDX.foreL]) {
      const f = caps[k], gr = new THREE.Group(); placeRH(gr, f); parent.add(gr);
      const palm = new THREE.Mesh(new THREE.SphereGeometry(0.036, 14, 10), skin); palm.scale.set(0.7, 1.15, 1.1); palm.position.set(0, f.len + 0.02, 0); gr.add(palm);
      const fingers = new THREE.Mesh(new THREE.CapsuleGeometry(0.016, 0.05, 3, 8), skin); fingers.rotation.x = Math.PI / 2; fingers.position.set(0.026, f.len + 0.05, 0); gr.add(fingers);
      const thumb = new THREE.Mesh(new THREE.CapsuleGeometry(0.011, 0.028, 3, 8), skin); thumb.rotation.z = 0.9; thumb.position.set(0.012, f.len + 0.022, 0.04 * Math.sign(f.az * f.zs + f.zc || 1)); gr.add(thumb);
    }
    // 肩膀：上臂根部的圆球，把手臂和躯干接顺
    for (const k of [RIDER_IDX.armR, RIDER_IDX.armL]) {
      const a = caps[k], z = a.az * a.zs + a.zc;
      const sh = new THREE.Mesh(new THREE.SphereGeometry(0.06, 16, 12), this.jerseyMat);
      sh.position.set(a.ax, a.ay, z - Math.sign(z) * 0.012); parent.add(sh);
    }
    // 鞋：鞋底和鞋头，跟着脚动
    for (const side of [0, 1]) {
      const idx = RIDER_IDX.legStart + side * 3 + 2, f = caps[idx], gr = new THREE.Group(); placeRH(gr, f); parent.add(gr);
      box(gr, [0.014, f.len + 0.085, 0.082], [f.r * 0.92, f.len / 2 + 0.004, 0], 0, this.rubberMat);
      const toe = new THREE.Mesh(new THREE.SphereGeometry(f.r * 0.86, 12, 8), this.rubberMat); toe.scale.set(0.5, 0.7, 0.95); toe.position.set(f.r * 0.45, f.len + 0.03, 0); gr.add(toe);
      box(gr, [0.004, 0.06, 0.05], [-f.r * 0.98, f.len * 0.45, 0], 0, this.darkMat);   // 鞋带扣
      if (live) this.liveExtras.push({ obj: gr, idx });
    }
  }

  // 伞：八片伞面的浅锥，底面就是碰撞用的圆盘；伞柄只是外观。
  _umbrella(parent, U) {
    const g = new THREE.Group(), depth = 0.28 * U.r;
    const canopy = new THREE.Mesh(new THREE.ConeGeometry(U.r, depth, 8, 1, true),
      new THREE.MeshStandardMaterial({ color: 0xe2574c, roughness: 0.7, side: THREE.DoubleSide, transparent: true, opacity: 0.78, flatShading: true }));
    canopy.position.y = depth / 2; g.add(canopy);
    const sl = U.shaft + 0.07 + depth; // 伞尖到手下方的伞把
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, sl, 6), this.darkMat);
    shaft.position.y = depth - sl / 2; g.add(shaft);
    g.position.set(U.cx, U.cy, U.cz);
    g.rotation.z = -Math.atan2(U.nx, U.ny); // 锥轴从 +y 转到法线方向（向前倾）
    parent.add(g);
  }

  _fenderMesh(s) {
    const n = Math.max(4, Math.ceil((s.th1 - s.th0) / 0.08)), pos = [], idx = [];
    const skirt = 0.028;
    for (let i = 0; i <= n; i++) {
      const th = s.th0 + (s.th1 - s.th0) * i / n, sn = Math.sin(th), cs = Math.cos(th);
      const x = s.cx - s.rf * sn, y = s.cy - s.rf * cs, xi = s.cx - (s.rf - skirt) * sn, yi = s.cy - (s.rf - skirt) * cs;
      pos.push(xi, yi, -s.halfW, x, y, -s.halfW * 0.8, x, y, s.halfW * 0.8, xi, yi, s.halfW);
      if (i < n) { const b = i * 4; for (let k = 0; k < 3; k++) idx.push(b + k, b + k + 1, b + k + 4, b + k + 1, b + k + 5, b + k + 4); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
    return new THREE.Mesh(g, this.fenderMat);
  }

  _buildTraces() {
    const sim = this.sim, c = sim.cfg;
    const prof = shedProfile(c.speed, c.R, pickupParts(c.speed, c.depth, c, c.pickupK), c, c.shedN);
    let peak = 0; for (const f of prof.frac) peak = Math.max(peak, f);
    const pos = [], col = [];
    for (let wi = 0; wi < 2; wi++) for (let b = 1; b < 62; b += 2) {
      const th = (b + 0.5) * 5 * Math.PI / 180;
      const tr = sim.trace(wi, th, dropMMD(outwardAccel(c.speed, c.R, th)));
      const name = CATS[tr.cat];
      const key = tr.cat < 0 ? 'other' : name === 'ground' || name === 'frame' || name === 'fender' ? name : name === 'follower' || name === 'pedestrian' || name === 'umbrella' ? 'other' : 'rider';
      const rgb = TRACE_COLORS[key], a = 0.12 + 0.88 * Math.sqrt(peak > 0 ? prof.frac[b] / peak : 0);
      const p = tr.pts;
      for (let k = 0; k + 5 < p.length; k += 3) {
        pos.push(p[k], p[k + 1], p[k + 2], p[k + 3], p[k + 4], p[k + 5]);
        col.push(...rgb, a, ...rgb, a);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 4));
    this.traces = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false }));
    this.traces.visible = !!this.showTraces;
    this.dyn.add(this.traces);
  }

  // 模拟重置后（胶囊体对象换了新的）重新对应。
  link(sim) {
    this.sim = sim;
    let k = 0;
    const take = (group, n) => { for (let i = 0; i < n; i++) this.heats[k++].cap = group.caps[i]; };
    take(sim.main, sim.main.nRider);
    if (sim.follower) take(sim.follower, sim.main.nRider);
    if (sim.ped) take(sim.ped, sim.ped.caps.length);
  }

  updateHeat(force) {
    const pal = PALETTES[this.palette];
    for (const h of this.heats) {
      const bins = h.cap.bins, attr = h.mesh.geometry.attributes.color, arr = attr.array;
      const tmp = [0, 0, 0];
      for (let b = 0; b < bins.length; b++) {
        heatColor(this.showHeat ? bins[b] * 1e6 / h.area : 0, pal, tmp, 0, h.dryU[(b / BIN_V) | 0]);
        let o = b * VERTS_PER_BIN * 3;
        if (!force && Math.abs(arr[o] - tmp[0]) < 1e-4 && Math.abs(arr[o + 1] - tmp[1]) < 1e-4) continue;
        for (let v = 0; v < VERTS_PER_BIN; v++, o += 3) { arr[o] = tmp[0]; arr[o + 1] = tmp[1]; arr[o + 2] = tmp[2]; }
        attr.needsUpdate = true;
      }
    }
  }

  // 每帧：把模拟状态搬到场景里。
  sync(opts) {
    const sim = this.sim, c = sim.cfg, xb = sim.x, xw = xb + sim.origin;
    this.roadTex.offset.x = (xw / 4) % 1;
    if (c.endless) this.puddle.position.x = Math.max(0, 40 - xw);
    else this.puddle.position.x = -xw;
    // 腿
    const n = sim.main.nRider;
    for (let i = 0; i < n; i++) placeOnCapsule(this.heats[i].mesh, sim.main.caps[i], false);
    for (const e of this.liveExtras) placeRH(e.obj, sim.main.caps[e.idx]);
    const rot = -xw / c.R;
    for (const w of this.wheelsMain) w.rotation.z = rot;
    this.wheelsMain.crank.rotation.z = sim.crank;
    for (const p of this.wheelsMain.crank.children) if (p.userData.pedal) p.rotation.z = -sim.crank;
    if (this.followerGroup) { for (const w of this.wheelsFollower) w.rotation.z = rot; this.wheelsFollower.crank.rotation.z = 2.2; }
    if (this.pedGroup) this.pedGroup.position.x = sim.ped.baseX - xb;
    // 水滴
    const P = this.pPos, np = sim.n;
    for (let i = 0, o = 0; i < np; i++, o += 3) { P[o] = sim.px[i] - xb; P[o + 1] = sim.py[i]; P[o + 2] = sim.pz[i]; }
    const S = this.sPos, SS = this.sSrc, v = c.speed;
    for (let i = 0, o = 0; i < np; i++, o += 6) {
      const x = sim.px[i] - xb, y = sim.py[i], z = sim.pz[i];
      S[o] = x; S[o + 1] = y; S[o + 2] = z;
      S[o + 3] = x - (sim.vx[i] - v) * STREAK_T; S[o + 4] = y - sim.vy[i] * STREAK_T; S[o + 5] = z - sim.vz[i] * STREAK_T;
      SS[i * 2] = SS[i * 2 + 1] = sim.psrc[i];
    }
    const sgm = this.streaks.geometry;
    sgm.setDrawRange(0, np * 2); sgm.attributes.position.needsUpdate = true; sgm.attributes.src.needsUpdate = true;
    const g = this.points.geometry;
    g.setDrawRange(0, np);
    g.attributes.position.needsUpdate = true; g.attributes.size.needsUpdate = true; g.attributes.src.needsUpdate = true;
    const pal = PALETTES[this.palette];
    this.pMat.uniforms.uDrop.value.setRGB(...pal.drop); this.pMat.uniforms.uSplash.value.setRGB(...pal.splash);
    this.pMat.uniforms.uBoost.value = opts.boost;
    this.showTraces = opts.traces; this.traces.visible = opts.traces;
    if (this.showHeat !== opts.heat || this.palette !== opts.palette) { this.showHeat = opts.heat; this.palette = opts.palette; this.updateHeat(true); }
    else if ((this.frame++ & 3) === 0) this.updateHeat(false);
    this.waterMat.color.setHex(opts.palette === 'mud' ? 0x7a6247 : 0x55809f);
  }
}
