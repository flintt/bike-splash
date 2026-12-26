// 界面参数（给人看的单位）与模拟配置（国际单位）之间的转换，以及参数面板的结构。
import { BIKE_PRESETS, FENDER_PRESETS, POSTURES } from '../physics/geometry.js';
import { CAL } from '../physics/constants.js';

export const TREADS = {
  slick: { name: '光头胎', voidDepth: 0, voidRatio: 0 },
  semi:  { name: '浅纹胎', voidDepth: 0.0015, voidRatio: 0.25 },
  knob:  { name: '越野齿胎', voidDepth: 0.004, voidRatio: 0.5 },
};
export const QUALITY = {
  low:  { name: '省电（粒子少）', parcel: 1.5e-8 },
  mid:  { name: '标准', parcel: 6e-9 },
  high: { name: '精细（粒子多）', parcel: 3e-9 },
};

export function defaultUi() {
  const coarse = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;
  return {
    endless: false, speedKmh: 20, depthMm: 10, puddleLen: 4,
    bike: 'road', wheelDiaCm: 68, wheelbase: 1.0, tireWmm: 28, tread: 'slick', lean: 42, cadence: 80,
    fender: 'none',
    rOn: false, rTh0: 75, rTh1: 250, rGapMm: 15, rWidthMm: 45,
    fOn: false, fTh0: 70, fTh1: 215, fGapMm: 15, fWidthMm: 45,
    windHead: 0, windCross: 0, wake: true,
    follower: false, followerGap: 2, ped: false, pedSide: 1.2,
    posture: 'sport', headUp: 25, stand: false,
    rainOn: false, rainRate: 10, umbOn: false, umbDiaCm: 105, umbTilt: 15,
    pickupK: 1, shedN: CAL.shedN, quality: coarse ? 'low' : 'mid',
  };
}

export function applyBikePreset(ui, key) {
  const p = BIKE_PRESETS[key]; if (!p) return;
  ui.bike = key; ui.wheelDiaCm = Math.round(p.R * 200); ui.wheelbase = p.wheelbase; ui.tireWmm = Math.round(p.tireW * 1000);
  ui.tread = p.voidDepth === 0 ? 'slick' : p.voidDepth >= 0.003 ? 'knob' : 'semi'; ui.lean = p.lean;
  ui.posture = 'custom';
  for (const k in POSTURES) if (POSTURES[k].lean === p.lean) applyPosture(ui, k);
}
export function applyPosture(ui, key) {
  const p = POSTURES[key]; if (!p) return;
  ui.posture = key;
  if (p.lean != null) { ui.lean = p.lean; ui.headUp = p.headUp; }
}
export function applyFenderPreset(ui, key) {
  const p = FENDER_PRESETS[key]; if (!p) return;
  ui.fender = key;
  const set = (pre, f) => {
    ui[pre + 'On'] = !!f.on;
    if (f.on) { ui[pre + 'Th0'] = f.th0; ui[pre + 'Th1'] = f.th1; ui[pre + 'GapMm'] = f.gap * 1000; ui[pre + 'WidthMm'] = f.width * 1000; }
  };
  set('r', p.rear); set('f', p.front);
}

export function toSimConfig(ui, parcelScale = 1) {
  const tread = TREADS[ui.tread];
  // 挡泥板不能比轮胎窄
  const fw = (mm) => Math.max(mm, ui.tireWmm + 4) / 1000;
  return {
    speed: ui.speedKmh / 3.6, depth: ui.depthMm / 1000, puddleLen: ui.puddleLen, endless: ui.endless,
    R: ui.wheelDiaCm / 200, wheelbase: Math.max(ui.wheelbase, ui.wheelDiaCm / 100 + 0.3), tireW: ui.tireWmm / 1000,
    voidDepth: tread.voidDepth, voidRatio: tread.voidRatio, lean: ui.lean, cadence: ui.cadence, headUp: ui.headUp, stand: ui.stand,
    fenderRear: { on: ui.rOn, th0: ui.rTh0, th1: ui.rTh1, gap: ui.rGapMm / 1000, width: fw(ui.rWidthMm) },
    fenderFront: { on: ui.fOn, th0: ui.fTh0, th1: ui.fTh1, gap: ui.fGapMm / 1000, width: fw(ui.fWidthMm) },
    windHead: ui.windHead / 3.6, windCross: ui.windCross / 3.6, wake: ui.wake,
    follower: { on: ui.follower, gap: ui.followerGap }, pedestrian: { on: ui.ped, side: ui.pedSide },
    rain: { on: ui.rainOn, rate: ui.rainRate }, umbrella: { on: ui.umbOn, dia: ui.umbDiaCm / 100, tilt: ui.umbTilt },
    pickupK: ui.pickupK, shedN: ui.shedN, parcel: QUALITY[ui.quality].parcel * parcelScale,
  };
}

const opts = (o) => Object.entries(o).map(([v, x]) => [v, x.name]);
export const SCHEMA = [
  { title: '路面与车速', open: true, items: [
    { k: 'speedKmh', type: 'range', label: '车速', min: 5, max: 45, step: 1, unit: 'km/h' },
    { k: 'depthMm', type: 'range', label: '水深', min: 0.5, max: 40, step: 0.5, unit: 'mm' },
    { k: 'endless', type: 'toggle', label: '连续积水路面（读数按每公里算）' },
    { k: 'puddleLen', type: 'range', label: '水泊长度', min: 1, max: 15, step: 0.5, unit: 'm', show: s => !s.endless },
  ] },
  { title: '雨和伞', open: true, items: [
    { k: 'rainOn', type: 'toggle', label: '下雨' },
    { k: 'rainRate', type: 'range', label: '雨强', min: 0.5, max: 60, step: 0.5, unit: 'mm/h', show: s => s.rainOn, hint: '大致：小雨 2.5 以下，中雨 2.5–8，大雨 8–16，暴雨 16 以上' },
    { k: 'umbOn', type: 'toggle', label: '骑行者打伞' },
    { k: 'umbDiaCm', type: 'range', label: '伞面直径', min: 80, max: 140, step: 5, unit: 'cm', show: s => s.umbOn },
    { k: 'umbTilt', type: 'range', label: '伞向前倾', min: 0, max: 45, step: 1, unit: '°', show: s => s.umbOn, hint: '骑得越快，雨越是从前面斜着打过来，伞要往前倾才挡得住' },
  ] },
  { title: '挡泥板', open: true, items: [
    { k: 'fender', type: 'select', label: '预设', options: opts(FENDER_PRESETS), preset: applyFenderPreset },
    { k: 'rOn', type: 'toggle', label: '后挡泥板' },
    { k: 'rTh0', type: 'range', label: '后·尾端位置', min: 30, max: 170, step: 5, unit: '°', show: s => s.rOn, hint: '90° 是轮子正后方，越小垂得越低' },
    { k: 'rTh1', type: 'range', label: '后·前端位置', min: 150, max: 270, step: 5, unit: '°', show: s => s.rOn },
    { k: 'rGapMm', type: 'range', label: '后·离胎间隙', min: 8, max: 120, step: 1, unit: 'mm', show: s => s.rOn },
    { k: 'rWidthMm', type: 'range', label: '后·宽度', min: 25, max: 90, step: 1, unit: 'mm', show: s => s.rOn },
    { k: 'fOn', type: 'toggle', label: '前挡泥板' },
    { k: 'fTh0', type: 'range', label: '前·尾端位置', min: 20, max: 170, step: 5, unit: '°', show: s => s.fOn, hint: '朝向脚的那一端，越小垂得越低' },
    { k: 'fTh1', type: 'range', label: '前·前端位置', min: 150, max: 270, step: 5, unit: '°', show: s => s.fOn },
    { k: 'fGapMm', type: 'range', label: '前·离胎间隙', min: 8, max: 120, step: 1, unit: 'mm', show: s => s.fOn },
    { k: 'fWidthMm', type: 'range', label: '前·宽度', min: 25, max: 90, step: 1, unit: 'mm', show: s => s.fOn },
  ] },
  { title: '车与骑姿', items: [
    { k: 'bike', type: 'select', label: '车型预设', options: opts(BIKE_PRESETS), preset: applyBikePreset },
    { k: 'wheelDiaCm', type: 'range', label: '轮胎外径', min: 40, max: 76, step: 1, unit: 'cm' },
    { k: 'tireWmm', type: 'range', label: '胎宽', min: 23, max: 65, step: 1, unit: 'mm' },
    { k: 'tread', type: 'select', label: '胎纹', options: opts(TREADS) },
    { k: 'posture', type: 'select', label: '骑姿预设', options: opts(POSTURES), preset: applyPosture },
    { k: 'lean', type: 'range', label: '上身角度', min: 25, max: 85, step: 1, unit: '°', hint: '与水平面的夹角：小是趴低，大是坐直' },
    { k: 'headUp', type: 'range', label: '抬头', min: 0, max: 45, step: 1, unit: '°', hint: '脖子比上身多抬起的角度' },
    { k: 'stand', type: 'toggle', label: '离座站立（摇车）' },
    { k: 'cadence', type: 'range', label: '踏频', min: 0, max: 110, step: 5, unit: '转/分' },
  ] },
  { title: '风', items: [
    { k: 'windHead', type: 'range', label: '逆风（负数是顺风）', min: -30, max: 40, step: 1, unit: 'km/h' },
    { k: 'windCross', type: 'range', label: '侧风（正数吹向右侧）', min: -30, max: 30, step: 1, unit: 'km/h' },
    { k: 'wake', type: 'toggle', label: '骑行者身后的尾流' },
  ] },
  { title: '后车与路人', items: [
    { k: 'follower', type: 'toggle', label: '后面跟一辆车' },
    { k: 'followerGap', type: 'range', label: '车距（前车后轮到后车前轮）', min: 0.2, max: 10, step: 0.1, unit: 'm', show: s => s.follower },
    { k: 'ped', type: 'toggle', label: '路边站一个人', show: s => !s.endless },
    { k: 'pedSide', type: 'range', label: '离车的横向距离', min: 0.5, max: 3, step: 0.1, unit: 'm', show: s => s.ped && !s.endless },
  ] },
  { title: '高级', items: [
    { k: 'pickupK', type: 'range', label: '带水量系数', min: 0.3, max: 3, step: 0.1, unit: '×', hint: '整体放大或缩小轮胎带起的水膜厚度' },
    { k: 'shedN', type: 'range', label: '脱离阈值 N', min: 1, max: 10, step: 0.5, unit: '', hint: '水膜上的扰动要增长到 e 的 N 次方倍才开始甩出。越小甩得越早、车速门槛越低；越大水被带得越高。这是校准量' },
    { k: 'quality', type: 'select', label: '粒子精度', options: opts(QUALITY) },
  ] },
];
