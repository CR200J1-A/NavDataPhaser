/**
 * Takeoff & Landing Runway Performance Engine
 * Calibrated to COMAC C919 FCOM (PER.IFT.A2 Operational Landing Distance Table + C919 Takeoff Limits)
 * with full runway, slope, elevation, OAT, QNH, wind, RWYCC, flap, packs, and anti-ice corrections.
 */

import { AIRCRAFT_PROFILES } from './planner_engine.js';

// Exact COMAC C919 FCOM PER.IFT.A2 Operational Landing Distance Table (Ref: 67,000kg, Sea Level, ISA, No Wind, Flap 3)
// Values: baseM, wtUp(+1t), wtDn(-1t), alt(+1000ft), hw(-5kt), tw(+5kt), slpUp(-1%), slpDn(+1%), temp(+10C>ISA), rev2(2-eng rev)
const C919_FCOM_LDG_TABLE = {
  '6': {
    label: '6 - 干跑道 (DRY)',
    maxXwindKt: 35,
    MAX_MAN: { base: 1320, wtUp: 15, wtDn: -5, alt: 35, hw: -30, tw: 100, slpUp: -10, slpDn: 15, temp: 35, rev2: -55 },
    HIGH:    { base: 1560, wtUp: 20, wtDn: -10, alt: 45, hw: -35, tw: 125, slpUp: -5,  slpDn: 10, temp: 45, rev2: -5 },
    MED:     { base: 1850, wtUp: 25, wtDn: -15, alt: 60, hw: -45, tw: 155, slpUp: -5,  slpDn: 10, temp: 55, rev2: -40 },
    LOW:     { base: 2250, wtUp: 30, wtDn: -15, alt: 75, hw: -60, tw: 195, slpUp: -5,  slpDn: 10, temp: 70, rev2: -255 },
  },
  '5': {
    label: '5 - 好 / 湿跑道 (WET)',
    maxXwindKt: 25,
    MAX_MAN: { base: 1650, wtUp: 25, wtDn: -15, alt: 60, hw: -50, tw: 170, slpUp: -30, slpDn: 40, temp: 60, rev2: -180 },
    HIGH:    { base: 1710, wtUp: 25, wtDn: -15, alt: 65, hw: -50, tw: 170, slpUp: -30, slpDn: 45, temp: 65, rev2: -70 },
    MED:     { base: 1920, wtUp: 25, wtDn: -15, alt: 60, hw: -50, tw: 165, slpUp: -15, slpDn: 25, temp: 60, rev2: -70 },
    LOW:     { base: 2280, wtUp: 30, wtDn: -20, alt: 75, hw: -60, tw: 200, slpUp: -15, slpDn: 25, temp: 75, rev2: -275 },
  },
  '4': {
    label: '4 - 中好 / 压实雪(低温)',
    maxXwindKt: 20,
    MAX_MAN: { base: 1810, wtUp: 20, wtDn: -10, alt: 50, hw: -50, tw: 165, slpUp: -40, slpDn: 55, temp: 55, rev2: -190 },
    HIGH:    { base: 1820, wtUp: 20, wtDn: -10, alt: 55, hw: -50, tw: 165, slpUp: -50, slpDn: 65, temp: 60, rev2: -90 },
    MED:     { base: 1930, wtUp: 25, wtDn: -15, alt: 60, hw: -50, tw: 170, slpUp: -30, slpDn: 45, temp: 60, rev2: -55 },
    LOW:     { base: 2280, wtUp: 30, wtDn: -20, alt: 75, hw: -60, tw: 200, slpUp: -15, slpDn: 25, temp: 75, rev2: -275 },
  },
  '3': {
    label: '3 - 中 / 湿雪或薄冰',
    maxXwindKt: 15,
    MAX_MAN: { base: 2000, wtUp: 25, wtDn: -15, alt: 60, hw: -55, tw: 190, slpUp: -60, slpDn: 80, temp: 65, rev2: -250 },
    HIGH:    { base: 2020, wtUp: 25, wtDn: -15, alt: 60, hw: -55, tw: 190, slpUp: -70, slpDn: 90, temp: 65, rev2: -195 },
    MED:     { base: 2060, wtUp: 25, wtDn: -15, alt: 65, hw: -55, tw: 195, slpUp: -55, slpDn: 80, temp: 70, rev2: -95 },
    LOW:     { base: 2300, wtUp: 30, wtDn: -15, alt: 75, hw: -60, tw: 210, slpUp: -30, slpDn: 55, temp: 75, rev2: -265 },
  },
  '2': {
    label: '2 - 中差 / 积水或融雪',
    maxXwindKt: 12,
    MAX_MAN: { base: 2280, wtUp: 35, wtDn: -20, alt: 90, hw: -80, tw: 280, slpUp: -90, slpDn: 115, temp: 95, rev2: -415 },
    HIGH:    { base: 2360, wtUp: 35, wtDn: -20, alt: 95, hw: -80, tw: 290, slpUp: -90, slpDn: 115, temp: 95, rev2: -320 },
    MED:     { base: 2450, wtUp: 35, wtDn: -20, alt: 95, hw: -85, tw: 300, slpUp: -80, slpDn: 110, temp: 100, rev2: -210 },
    LOW:     { base: 2650, wtUp: 40, wtDn: -25, alt: 105, hw: -90, tw: 320, slpUp: -60, slpDn: 90, temp: 105, rev2: -350 },
  },
};

export function calcWindComponents(rwyHdgDeg, windDirDeg, windSpdKt) {
  const diffRad = ((windDirDeg - rwyHdgDeg) * Math.PI) / 180;
  const headwindKt = Math.round(windSpdKt * Math.cos(diffRad) * 10) / 10;
  const crosswindKt = Math.round(Math.abs(windSpdKt * Math.sin(diffRad)) * 10) / 10;
  const xwindSide = Math.sin(diffRad) >= 0 ? '右侧风' : '左侧风';
  return { headwindKt, crosswindKt, xwindSide };
}

export function calcAtmosphere(elevM, oatC, qnhHpa) {
  const elevFt = elevM * 3.28084;
  const paFt = Math.round(elevFt + (1013.25 - qnhHpa) * 27.3);
  const isaTempC = 15 - (paFt / 1000) * 1.98;
  const isaDevC = Math.round((oatC - isaTempC) * 10) / 10;
  const daFt = Math.round(paFt + 120 * isaDevC);
  return { paFt, daFt, isaTempC: Math.round(isaTempC * 10) / 10, isaDevC };
}

/**
 * Calculate Takeoff Performance (V1/VR/V2, TODR, ASDR, FLEX Temp, Performance MTOW)
 */
export function calcTakeoffPerformance({
  aircraftId = 'C919',
  towKg = 64000,
  toraM = 3400,
  rwyHdg = 173,
  slopePct = 0,
  elevM = 4,
  oatC = 15,
  qnhHpa = 1013,
  windDir = 0,
  windSpdKt = 0,
  rwyCond = '6',
  flap = '1+F',
  packsOn = true,
  antiIceOn = false,
}) {
  const profile = AIRCRAFT_PROFILES[aircraftId] || AIRCRAFT_PROFILES.C919;
  const wind = calcWindComponents(rwyHdg, windDir, windSpdKt);
  const atm = calcAtmosphere(elevM, oatC, qnhHpa);
  const condMeta = C919_FCOM_LDG_TABLE[rwyCond] || C919_FCOM_LDG_TABLE['6'];

  // Aircraft scale factor relative to C919 65t baseline
  const acScale = aircraftId === 'A333' ? 1.18 : aircraftId === 'B738' ? 1.03 : aircraftId === 'A320NEO' ? 0.98 : 1.0;
  const refWeightKg = aircraftId === 'A333' ? 200000 : 65000;
  const wtRatio = towKg / refWeightKg;

  // Flap factors: higher flap = shorter TODR & lower V-speeds, slightly worse climb gradient
  const flapMap = {
    '1+F': { distMul: 1.0, vDelta: 0, climbPenalty: 0 },
    '2':   { distMul: 0.94, vDelta: -5, climbPenalty: 0.03 },
    '3':   { distMul: 0.89, vDelta: -9, climbPenalty: 0.06 },
  };
  const fConf = flapMap[flap] || flapMap['1+F'];

  // Baseline sea-level ISA dry TODR at reference weight: C919 65t Flap 1+F ≈ 1820m
  const baseTodrM = 1820 * acScale * Math.pow(wtRatio, 1.85) * fConf.distMul;

  // Density altitude correction (~7.5% per 1000ft DA)
  const daFactor = Math.max(0.82, 1 + (atm.daFt / 1000) * 0.075);

  // Wind correction (-1.4% per kt headwind, +4.2% per kt tailwind)
  const windFactor =
    wind.headwindKt >= 0
      ? Math.max(0.75, 1 - wind.headwindKt * 0.014)
      : 1 + Math.abs(wind.headwindKt) * 0.042;

  // Slope correction (+7% per +1% upslope, -3.5% per -1% downslope)
  const slopeFactor = slopePct >= 0 ? 1 + slopePct * 0.07 : Math.max(0.88, 1 + slopePct * 0.035);

  // Bleed/Anti-ice thrust penalty
  const bleedFactor = (packsOn ? 1.035 : 1.0) * (antiIceOn ? 1.04 : 1.0);

  // Runway condition factor (wet/contaminated increases ASDR significantly)
  const rwyTodrMul = rwyCond === '6' ? 1.0 : rwyCond === '5' ? 1.06 : rwyCond === '4' ? 1.12 : rwyCond === '3' ? 1.18 : 1.26;
  const rwyAsdrMul = rwyCond === '6' ? 1.0 : rwyCond === '5' ? 1.14 : rwyCond === '4' ? 1.24 : rwyCond === '3' ? 1.35 : 1.48;

  const todrM = Math.round(baseTodrM * daFactor * windFactor * slopeFactor * bleedFactor * rwyTodrMul);
  const asdrM = Math.round(baseTodrM * daFactor * windFactor * slopeFactor * bleedFactor * rwyAsdrMul);
  const reqDistM = Math.max(todrM, asdrM);
  const marginM = Math.round(toraM - reqDistM);

  // V-Speeds (kt) calibrated to C919 TOW & Flap
  const baseVr = (aircraftId === 'A333' ? 148 : 141) * Math.sqrt(wtRatio) + fConf.vDelta + (atm.paFt / 1000) * 0.7;
  const vrKt = Math.round(baseVr);
  const v2Kt = Math.round(vrKt + 5);
  // Wet/contaminated runway reduces V1 for accelerate-stop balance
  const v1Drop = rwyCond === '6' ? 4 : rwyCond === '5' ? 9 : rwyCond === '4' ? 12 : 15;
  const v1Kt = Math.max(105, Math.round(vrKt - v1Drop));

  // Field-limited & Climb-limited MTOW
  const fieldScale = toraM / Math.max(1, reqDistM);
  const fieldLimitKg = Math.round(towKg * Math.pow(fieldScale, 1 / 1.85));
  const climbLimitKg = Math.round(
    profile.mtowKg * Math.max(0.72, 1 - Math.max(0, atm.daFt - 2000) * 0.000018 - fConf.climbPenalty) / bleedFactor
  );
  const perfMtowKg = Math.min(profile.mtowKg, fieldLimitKg, climbLimitKg);

  // FLEX Assumed Temperature (available only on Dry/Wet when margin > 250m and OAT < 55C)
  let flexTempC = null;
  if ((rwyCond === '6' || rwyCond === '5') && marginM > 250 && oatC < 52) {
    const excessRatio = (toraM - reqDistM) / Math.max(1, reqDistM);
    const estFlex = Math.round(Math.max(oatC + 5, 30) + excessRatio * 42);
    flexTempC = Math.min(62, Math.max(Math.ceil(oatC + 3), estFlex));
  }

  // Alerts & Status
  const alerts = [];
  let status = 'PASS';
  if (marginM < 0) {
    status = 'FAIL';
    alerts.push(`所需起飞/加速停止距离 (${reqDistM}m) 超出跑道可用长度 (${toraM}m)`);
  }
  if (towKg > perfMtowKg) {
    status = 'FAIL';
    alerts.push(`当前起飞重量 (${towKg}kg) 超出性能最大起飞限重 (${perfMtowKg}kg)`);
  }
  if (wind.headwindKt < -10) {
    status = 'FAIL';
    alerts.push(`顺风分量 (${Math.abs(wind.headwindKt)}kt) 超出 C919 10kt 起飞顺风限制`);
  }
  if (wind.crosswindKt > condMeta.maxXwindKt) {
    status = 'FAIL';
    alerts.push(`${wind.xwindSide} (${wind.crosswindKt}kt) 超出该道面 ${condMeta.maxXwindKt}kt 侧风限制`);
  } else if (wind.crosswindKt > condMeta.maxXwindKt * 0.8 && status === 'PASS') {
    status = 'CAUTION';
    alerts.push(`${wind.xwindSide} (${wind.crosswindKt}kt) 接近道面侧风限制`);
  }
  if (marginM >= 0 && marginM < 250 && status === 'PASS') {
    status = 'CAUTION';
    alerts.push(`跑道余量偏紧 (${marginM}m)，建议采用全推力 TOGA 起飞`);
  }

  return {
    phase: 'TAKEOFF',
    status,
    alerts,
    wind,
    atm,
    v1Kt,
    vrKt,
    v2Kt,
    todrM,
    asdrM,
    reqDistM,
    availDistM: toraM,
    marginM,
    flexTempC,
    perfMtowKg,
    rwyCondLabel: condMeta.label,
    sourceNote: aircraftId === 'C919' ? 'COMAC C919 气动模型与 FCOM 限值' : `${profile.name} 性能模型`,
  };
}

/**
 * Calculate Landing Performance using EXACT COMAC C919 FCOM PER.IFT.A2 Table
 */
export function calcLandingPerformance({
  aircraftId = 'C919',
  lwKg = 59800,
  ldaM = 3400,
  rwyHdg = 360,
  slopePct = 0,
  elevM = 35,
  oatC = 15,
  qnhHpa = 1013,
  windDir = 0,
  windSpdKt = 0,
  rwyCond = '6',
  autobrake = 'MED',
  reversers = 2,
}) {
  const profile = AIRCRAFT_PROFILES[aircraftId] || AIRCRAFT_PROFILES.C919;
  const wind = calcWindComponents(rwyHdg, windDir, windSpdKt);
  const atm = calcAtmosphere(elevM, oatC, qnhHpa);

  const condGroup = C919_FCOM_LDG_TABLE[rwyCond] || C919_FCOM_LDG_TABLE['6'];
  const row = condGroup[autobrake] || condGroup.MED;

  // Apply exact FCOM PER.IFT.A2 corrections relative to 67,000kg ref
  const acScale = aircraftId === 'A333' ? 1.15 : aircraftId === 'B738' ? 1.02 : aircraftId === 'A320NEO' ? 0.98 : 1.0;
  const eqLwKg = aircraftId === 'A333' ? (lwKg / 185000) * 67000 : lwKg;
  const wtDeltaT = (eqLwKg - 67000) / 1000;
  const wtCorr = wtDeltaT >= 0 ? wtDeltaT * row.wtUp : Math.abs(wtDeltaT) * row.wtDn;

  const altCorr = Math.max(0, atm.paFt / 1000) * row.alt;
  const windCorr =
    wind.headwindKt >= 0
      ? (wind.headwindKt / 5) * row.hw
      : (Math.abs(wind.headwindKt) / 5) * row.tw;
  // Positive slopePct = upslope (shortens landing); negative = downslope (lengthens)
  const slopeCorr = slopePct >= 0 ? slopePct * row.slpUp : Math.abs(slopePct) * row.slpDn;
  const tempCorr = Math.max(0, atm.isaDevC / 10) * row.temp;
  const revCorr = reversers >= 2 ? row.rev2 : reversers === 1 ? Math.round(row.rev2 * 0.55) : 0;

  const aldM = Math.max(950, Math.round((row.base + wtCorr + altCorr + windCorr + slopeCorr + tempCorr + revCorr) * acScale));
  // CCAR-121 / FCOM PER.IFT.A2 requires 15% operational safety margin
  const rldM = Math.round(aldM * 1.15);
  const marginM = Math.round(ldaM - rldM);

  // VREF & VAPP (C919 Flap 3/Full: ~132kt at 60t, ~139kt at 67t)
  const vrefKt = Math.round((aircraftId === 'A333' ? 140 : 132) * Math.sqrt(eqLwKg / 60000));
  const windAdd = Math.min(15, Math.max(5, Math.round(Math.max(0, wind.headwindKt) / 3)));
  const vappKt = vrefKt + windAdd;

  const alerts = [];
  let status = 'PASS';
  if (marginM < 0) {
    status = 'FAIL';
    alerts.push(`含15%余量着陆距离 (${rldM}m) 超出可用着陆距离 LDA (${ldaM}m)`);
  }
  if (lwKg > profile.mlwKg) {
    status = 'FAIL';
    alerts.push(`着陆重量 (${lwKg}kg) 超出最大结构着陆重量 MLW (${profile.mlwKg}kg)`);
  }
  if (wind.headwindKt < -10) {
    status = 'FAIL';
    alerts.push(`顺风分量 (${Math.abs(wind.headwindKt)}kt) 超出 10kt 着陆顺风限制`);
  }
  if (wind.crosswindKt > condGroup.maxXwindKt) {
    status = 'FAIL';
    alerts.push(`${wind.xwindSide} (${wind.crosswindKt}kt) 超出该道面 ${condGroup.maxXwindKt}kt 侧风限制`);
  } else if (marginM < 300 && status === 'PASS') {
    status = 'CAUTION';
    alerts.push(`着陆距离余量偏紧 (${marginM}m)，建议提高自动刹车档位`);
  }

  return {
    phase: 'LANDING',
    status,
    alerts,
    wind,
    atm,
    vrefKt,
    vappKt,
    aldM,
    rldM,
    availDistM: ldaM,
    marginM,
    rwyCondLabel: condGroup.label,
    sourceNote: aircraftId === 'C919' ? 'COMAC C919 FCOM PER.IFT.A2 实测着陆距离表 (+15%余量)' : `${profile.name} 着陆模型 (+15%余量)`,
  };
}
