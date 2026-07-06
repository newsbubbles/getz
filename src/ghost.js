// getz ghost limbs — occluded-limb inference that beats mirroring. Three stacked priors:
//   1. GAIT: estimate the walk period from the visible thigh's swing; drive the hidden limb
//      with the OPPOSITE limb's own recorded direction from HALF A PERIOD AGO (true
//      anti-phase is a time shift, not a spatial mirror — mirrors copy jitter and phase-err).
//   2. KINEMATIC: no rhythm? continue the limb's last angular velocity with decay...
//   3. BODY: ...easing into a gravity neutral (arms hang, legs extend under the hips).
// Plus gate hysteresis (two thresholds + dwell) so limbs can't flap between real/synthetic.
// Cost: ring buffers + dot products. Nothing here shows up next to the CNNs.
import * as THREE from 'three';

const HIST = 90;              // ~3s at 30fps, per chain
const VIS_ENTER = 0.45;       // below -> occluded (with dwell)
const VIS_EXIT = 0.6;         // above -> tracked (with dwell)
const DWELL = 4;              // frames before a gate flips
const BLEND = 0.22;           // synthetic-target smoothing
const T_MIN = 0.4, T_MAX = 2.2;   // plausible gait periods (s)

const OPPOSITE = {
  LeftArm: 'RightArm', RightArm: 'LeftArm', LeftForeArm: 'RightForeArm', RightForeArm: 'LeftForeArm',
  LeftUpLeg: 'RightUpLeg', RightUpLeg: 'LeftUpLeg', LeftLeg: 'RightLeg', RightLeg: 'LeftLeg',
};
const NEUTRAL_DOWN = new THREE.Vector3(0, -1, 0);

export function initGhost() {
  const hist = new Map();       // suffix -> [{t, d:Vector3}]
  const gates = new Map();      // suffix -> {occluded, count}
  const smooth = new Map();     // suffix -> Vector3 (last synthetic target)
  const gait = { crossT: 0, periods: [], T: 0, conf: false, lastSign: 0 };

  function reset() { hist.clear(); gates.clear(); smooth.clear(); gait.periods.length = 0; gait.conf = false; gait.lastSign = 0; }

  function gate(suffix, vis) {
    let g = gates.get(suffix);
    if (!g) { g = { occluded: false, count: 0 }; gates.set(suffix, g); }
    const want = g.occluded ? (vis < VIS_EXIT) : (vis < VIS_ENTER);
    if (want === g.occluded) { g.count = 0; }
    else if (++g.count >= DWELL) { g.occluded = want; g.count = 0; }
    return g.occluded;
  }

  function record(suffix, dir, t) {
    let h = hist.get(suffix);
    if (!h) { h = []; hist.set(suffix, h); }
    h.push({ t, d: dir.clone() });
    if (h.length > HIST) h.shift();
  }

  function sampleAt(suffix, t) {
    const h = hist.get(suffix);
    if (!h || h.length < 2 || t < h[0].t) return null;
    for (let i = h.length - 1; i > 0; i--) {
      if (h[i - 1].t <= t) {
        const a = h[i - 1], b = h[i];
        const k = (t - a.t) / Math.max(b.t - a.t, 1e-6);
        return a.d.clone().lerp(b.d, k).normalize();
      }
    }
    return h[0].d.clone();
  }

  // gait period from the visible thigh's forward-swing zero crossings
  function updateGait(dirs, t, bodyFwd) {
    const thigh = dirs.get('LeftUpLeg') || dirs.get('RightUpLeg');
    if (!thigh) return;
    const s = thigh.x * bodyFwd.x + thigh.z * bodyFwd.z;   // horizontal forward component
    const sign = s > 0.02 ? 1 : s < -0.02 ? -1 : 0;
    if (sign !== 0 && gait.lastSign < 0 && sign > 0) {     // rising zero-cross = stride tick
      const T = t - gait.crossT;
      gait.crossT = t;
      if (T > T_MIN && T < T_MAX) {
        gait.periods.push(T);
        if (gait.periods.length > 4) gait.periods.shift();
        const m = gait.periods.reduce((a, b) => a + b, 0) / gait.periods.length;
        const spread = Math.max(...gait.periods) - Math.min(...gait.periods);
        gait.T = m;
        gait.conf = gait.periods.length >= 2 && spread < 0.4 * m;
      }
    }
    if (sign !== 0) gait.lastSign = sign;
    if (t - gait.crossT > T_MAX * 1.5) gait.conf = false;  // rhythm went stale
  }

  /**
   * Fill occluded chains in `dirs`. rawVis: suffix -> visibility [0..1].
   * Call AFTER pass-1 computed dirs for trackable chains. Mutates dirs.
   */
  function fill(chains, dirs, rawVis, t, bodyFwd) {
    // record everything that was genuinely tracked
    for (const [suffix] of chains) {
      if (dirs.has(suffix) && !gate(suffix, rawVis.get(suffix) ?? 1)) record(suffix, dirs.get(suffix), t);
    }
    updateGait(dirs, t, bodyFwd);

    for (const [suffix] of chains) {
      const occluded = gates.get(suffix) ? gates.get(suffix).occluded : false;
      if (!occluded) { smooth.delete(suffix); continue; }

      let target = null;
      // prior 1: opposite limb, half a period ago (its own real motion, time-shifted)
      const opp = OPPOSITE[suffix];
      if (gait.conf && opp) target = sampleAt(opp, t - gait.T / 2);
      // prior 2+3: continue own last motion, decaying into gravity neutral.
      // Clavicles are the exception: "down" is meaningless for a horizontal bone — the sane
      // kinematic solve for a lost shoulder is to HOLD its last pose.
      if (!target) {
        const h = hist.get(suffix);
        const lastD = h && h.length ? h[h.length - 1].d : null;
        const age = h && h.length ? t - h[h.length - 1].t : 99;
        if (suffix.includes('Shoulder')) {
          if (!lastD) continue;                  // nothing known: leave the bone as-is
          target = lastD.clone();
        } else if (lastD) {
          const settle = Math.min(1, Math.max(0, (age - 0.15) / 0.6));   // 150ms hold, 600ms settle
          target = lastD.clone().lerp(NEUTRAL_DOWN, settle).normalize();
        } else {
          target = NEUTRAL_DOWN.clone();
        }
      }
      // blend the synthetic target (no snaps at gate boundaries or prior switches)
      let sm = smooth.get(suffix);
      if (!sm) { sm = (dirs.get(suffix) || target).clone(); smooth.set(suffix, sm); }
      sm.lerp(target, BLEND).normalize();
      dirs.set(suffix, sm.clone());
    }
  }

  return { fill, reset, get gaitInfo() { return { T: gait.T, conf: gait.conf }; } };
}
