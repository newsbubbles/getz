// getz hands — finger solving from video. MediaPipe HandLandmarker (21 pts, local model) run on
// WRIST-GUIDED CROPS: full-body footage leaves hands a few dozen pixels tall, so we crop around
// each wrist (position known from the pose tracker) and detect per-crop. World landmarks are
// wrist-relative meters = crop-invariant, so directions retarget exactly like the limbs.
// Fallback ladder: full solve -> palm orientation from pose's crude hand points -> relaxed decay.
import * as THREE from 'three';

const HAND_EVERY = 2;      // run hand detection every Nth video frame (2 crops each time)
const CROP_PX = 224;       // detector input canvas
const DECAY = 0.06;        // no detection: slerp fingers toward rest (relaxed, not frozen claw)

// mediapipe hand landmark indices
const WRIST = 0;
// finger chains: [boneSuffixBase, lmA, lmB] per phalanx 1/2 (phalanx 3 copies 2's curl delta)
const FINGERS = [
  ['HandThumb', [1, 2], [2, 3]],
  ['HandIndex', [5, 6], [6, 7]],
  ['HandMiddle', [9, 10], [10, 11]],
  ['HandRing', [13, 14], [14, 15]],
  ['HandPinky', [17, 18], [18, 19]],
];

export function initHands(ctx) {
  // one VIDEO-mode landmarker PER HAND: video mode tracks landmarks between frames and only
  // reruns the expensive palm-detection stage on (re)acquisition — but that needs each
  // instance to see a temporally coherent stream, so each hand gets its own instance + a
  // smoothly-following crop. (IMAGE mode redetected the palm every call = the FPS drop.)
  const landmarkers = { L: null, R: null };
  let rest = null;               // per-side rest data
  let frameCount = 0;
  const canvases = { L: mkCanvas(), R: mkCanvas() };
  const last = { L: null, R: null };   // last hand worldLandmarks per side
  const crop = { L: { x: -1, y: -1, s: 0 }, R: { x: -1, y: -1, s: 0 } };  // smoothed crop state

  const va = new THREE.Vector3();
  const vb = new THREE.Vector3();
  const vc = new THREE.Vector3();
  const pq = new THREE.Quaternion();
  const qGoal = new THREE.Quaternion();

  function mkCanvas() {
    const c = document.createElement('canvas');
    c.width = CROP_PX; c.height = CROP_PX;
    return c;
  }

  async function ensure(vision, files) {
    if (landmarkers.L) return;
    const make = () => vision.HandLandmarker.createFromOptions(files, {
      baseOptions: { modelAssetPath: '/models/hand_landmarker.task', delegate: 'GPU' },
      runningMode: 'VIDEO',
      numHands: 1,
    });
    landmarkers.L = await make();
    landmarkers.R = await make();
  }

  // rest capture — MUST run while the skeleton is in bind pose (puppet.resetTracking guarantees it)
  function captureRest() {
    if (rest) return;
    rest = {};
    ctx.model.updateMatrixWorld(true);
    for (const S of ['Left', 'Right']) {
      const hand = ctx.findBone(S + 'Hand');
      const mid1 = ctx.findBone(S + 'HandMiddle1');
      const idx1 = ctx.findBone(S + 'HandIndex1');
      const pky1 = ctx.findBone(S + 'HandPinky1');
      if (!hand || !mid1 || !idx1 || !pky1) continue;
      const hw = hand.getWorldPosition(new THREE.Vector3());
      const fwd = mid1.getWorldPosition(new THREE.Vector3()).sub(hw).normalize();
      const lat = idx1.getWorldPosition(new THREE.Vector3())
        .sub(pky1.getWorldPosition(new THREE.Vector3())).normalize();
      const basisQ = basisFrom(fwd, lat);
      // palm side + flexion sign, derived from the rig's own bind geometry:
      // u = fwd x lat points to the BACK of a left hand and the PALM of a right hand
      // (physical handedness — the index->pinky axis flips between hands).
      const u = new THREE.Vector3().crossVectors(fwd, lat).normalize();
      const palmDir = u.clone().multiplyScalar(S === 'Left' ? -1 : 1);
      // curl velocity at rest = lat x fwd; flexSign makes "toward palm" positive
      const curlVel = new THREE.Vector3().crossVectors(lat, fwd);
      const flexSign = Math.sign(curlVel.dot(palmDir)) || 1;
      const handWorldQ = hand.getWorldQuaternion(new THREE.Quaternion());
      const entry = {
        hand, handWorldQ, handBasisQ: basisQ,
        handRestLocalQ: hand.quaternion.clone(),
        // wrist twist axis = finger-forward, expressed in the hand's rest-local frame
        wristTwistAxis: fwd.clone().applyQuaternion(handWorldQ.clone().invert()).normalize(),
        latWorld: lat.clone(), flexSign,
        fingers: [],
      };
      for (const [base] of FINGERS) {
        for (let seg = 1; seg <= 3; seg++) {
          const b = ctx.findBone(`${S}${base}${seg}`);
          if (!b) continue;
          const child = ctx.findBone(`${S}${base}${seg + 1}`);
          const rec = { bone: b, restLocalQ: b.quaternion.clone(), seg };
          // flexion axis = the hand's lateral axis, in THIS bone's rest-local frame
          const bwq = b.getWorldQuaternion(new THREE.Quaternion()).invert();
          rec.flexAxis = entry.latWorld.clone().applyQuaternion(bwq).normalize();
          if (child) {
            const bw = b.getWorldPosition(new THREE.Vector3());
            const cw = child.getWorldPosition(new THREE.Vector3());
            const pquat = b.parent.getWorldQuaternion(new THREE.Quaternion()).invert();
            rec.dRestParent = cw.sub(bw).applyQuaternion(pquat).normalize();
          }
          entry.fingers.push(rec);
        }
      }
      rest[S] = entry;
    }
  }

  // ---- anatomical constraints (swing-twist) --------------------------------------------
  // Split a local delta (vs rest) into twist about an axis + residual swing, clamp both.
  // Fingers: twist axis = the hand's lateral axis => twist IS flexion (one-way hinge);
  // wrist: twist axis = finger-forward => twist is pronation-ish. Cost: a few quat ops.
  const _tw = new THREE.Quaternion();
  const _sw = new THREE.Quaternion();
  function clampSwingTwist(delta, axis, twistMin, twistMax, swingMax) {
    // twist = component of delta about axis
    const d = delta.x * axis.x + delta.y * axis.y + delta.z * axis.z;
    _tw.set(axis.x * d, axis.y * d, axis.z * d, delta.w).normalize();
    if (_tw.w < 0) { _tw.x *= -1; _tw.y *= -1; _tw.z *= -1; _tw.w *= -1; }
    _sw.copy(delta).multiply(_tw.clone().invert());          // swing = delta * twist^-1
    // clamp twist (signed about axis)
    let tA = 2 * Math.atan2(Math.sqrt(_tw.x * _tw.x + _tw.y * _tw.y + _tw.z * _tw.z), _tw.w);
    if (d < 0) tA = -tA;
    const tC = Math.max(twistMin, Math.min(twistMax, tA));
    _tw.setFromAxisAngle(axis, tC);
    // clamp swing magnitude
    if (_sw.w < 0) { _sw.x *= -1; _sw.y *= -1; _sw.z *= -1; _sw.w *= -1; }
    const sA = 2 * Math.acos(Math.min(1, _sw.w));
    if (sA > swingMax) _sw.slerp(new THREE.Quaternion(), 1 - swingMax / sA);
    return _sw.clone().multiply(_tw);                        // recompose
  }

  // clamp a LOCAL goal quaternion against a bone's rest, in the rest frame
  const _delta = new THREE.Quaternion();
  function constrainGoal(qGoalLocal, restLocalQ, axis, tMin, tMax, swingMax) {
    _delta.copy(restLocalQ).invert().multiply(qGoalLocal);
    const clamped = clampSwingTwist(_delta, axis, tMin, tMax, swingMax);
    return qGoalLocal.copy(restLocalQ).multiply(clamped);
  }

  // per-phalanx flexion range (palmward-positive) + lateral swing allowance (+20% loosened)
  const FLEX = {
    1: { min: -0.20, max: 2.10, swing: 0.42 },   // knuckle: some abduction
    2: { min: -0.11, max: 2.22, swing: 0.18 },
    3: { min: -0.11, max: 2.22, swing: 0.18 },
  };
  function fingerLimits(seg, flexSign) {
    const f = FLEX[seg] || FLEX[2];
    return flexSign >= 0
      ? { tMin: f.min, tMax: f.max, swing: f.swing }
      : { tMin: -f.max, tMax: -f.min, swing: f.swing };
  }

  function basisFrom(fwd, lat) {
    // right-handed basis from forward + lateral hint (det=+1, hard-won lesson)
    const f = fwd.clone().normalize();
    const l = lat.clone().addScaledVector(f, -lat.dot(f)).normalize();
    const u = new THREE.Vector3().crossVectors(f, l).normalize();
    return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(l, u, f));
  }

  function mapVec(lm, sx, out) {
    return out.set(sx * lm.x, -lm.y, -lm.z);
  }

  // crop around a normalized image point, run this side's tracker, return worldLandmarks or null.
  // The crop FOLLOWS the wrist smoothly (lerped center, size quantized to 32px steps) so the
  // per-side video stream stays coherent enough for landmark tracking to hold.
  function detectAt(video, nx, ny, sizePx, side) {
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh) return null;
    const c = crop[side];
    const sRaw = Math.max(72, Math.min(sizePx, 360));
    const sQ = Math.round(sRaw / 32) * 32;
    if (c.s === 0 || Math.abs(sQ - c.s) >= 64) c.s = sQ;      // hysteresis on size
    const tx = nx * vw, ty = ny * vh;
    if (c.x < 0) { c.x = tx; c.y = ty; }
    c.x += (tx - c.x) * 0.5;                                   // smooth follow
    c.y += (ty - c.y) * 0.5;
    const s = c.s;
    const x = Math.max(0, Math.min(vw - s, c.x - s / 2));
    const y = Math.max(0, Math.min(vh - s, c.y - s / 2));
    const cv = canvases[side];
    cv.getContext('2d').drawImage(video, x, y, s, s, 0, 0, CROP_PX, CROP_PX);
    try {
      const res = landmarkers[side].detectForVideo(cv, performance.now());
      return (res && res.worldLandmarks && res.worldLandmarks[0]) || null;
    } catch (e) { return null; }
  }

  // drive one side's hand + fingers from 21 world landmarks (or decay if lms == null)
  function applySide(S, lms, sx, kBase) {
    const r = rest && rest[S];
    if (!r) return;
    if (!lms) {
      // relaxed decay toward rest
      for (const f of r.fingers) f.bone.quaternion.slerp(f.restLocalQ, DECAY);
      return;
    }
    // hand orientation: palm basis from wrist->middleMCP + (indexMCP - pinkyMCP)
    mapVec(lms[WRIST], sx, vc);
    mapVec(lms[9], sx, va).sub(vc);          // forward: wrist -> middle MCP
    mapVec(lms[17], sx, vc);
    mapVec(lms[5], sx, vb).sub(vc);          // lateral: index MCP - pinky MCP
    if (va.lengthSq() > 1e-8 && vb.lengthSq() > 1e-8) {
      const targetBasis = basisFrom(va, vb);
      const delta = targetBasis.multiply(r.handBasisQ.clone().invert());
      const goalW = delta.multiply(r.handWorldQ.clone());
      r.hand.parent.updateWorldMatrix(true, false);
      const pInv = r.hand.parent.getWorldQuaternion(pq).invert();
      qGoal.copy(pInv).multiply(goalW);
      // WRIST CONSTRAINT: no 360s — swing <=~75deg, pronation twist <=~30deg
      constrainGoal(qGoal, r.handRestLocalQ, r.wristTwistAxis, -0.5, 0.5, 1.3);
      r.hand.quaternion.slerp(qGoal, kBase * 0.6);
      r.hand.updateMatrixWorld(true);
    }
    // fingers: phalanx 1/2 via direction align (parent space), phalanx 3 continues 2's curl:
    // applied3 = rest3 * (rest2^-1 * applied2)  — the tip follows the middle joint's bend
    const applied2 = {};
    for (const [base, segA, segB] of FINGERS) {
      const segs = { 1: segA, 2: segB };
      for (const f of r.fingers) {
        if (!f.bone.name.includes(base)) continue;
        if (f.seg <= 2 && f.dRestParent && segs[f.seg]) {
          const [ia, ib] = segs[f.seg];
          mapVec(lms[ia], sx, vb);
          mapVec(lms[ib], sx, va).sub(vb);
          if (va.lengthSq() < 1e-9) continue;
          f.bone.parent.updateWorldMatrix(true, false);
          f.bone.parent.getWorldQuaternion(pq).invert();
          va.applyQuaternion(pq).normalize();
          const align = new THREE.Quaternion().setFromUnitVectors(f.dRestParent, va);
          qGoal.copy(align).multiply(f.restLocalQ);
          // FINGER CONSTRAINT: one-way hinge (flex palmward, barely back, no sideways/twist)
          const lim = fingerLimits(f.seg, r.flexSign);
          constrainGoal(qGoal, f.restLocalQ, f.flexAxis, lim.tMin, lim.tMax, lim.swing);
          f.bone.quaternion.slerp(qGoal, kBase * 0.55);
          if (f.seg === 2) applied2[base] = { q: f.bone.quaternion.clone(), rest: f.restLocalQ };
        } else if (f.seg === 3) {
          const p = applied2[base];
          if (p) {
            qGoal.copy(f.restLocalQ).multiply(p.rest.clone().invert()).multiply(p.q);
            const lim = fingerLimits(3, r.flexSign);
            constrainGoal(qGoal, f.restLocalQ, f.flexAxis, lim.tMin, lim.tMax, lim.swing);
            f.bone.quaternion.slerp(qGoal, kBase * 0.55);
          }
        }
      }
    }
  }

  return {
    ensure,
    captureRest,
    reset() {
      last.L = null; last.R = null; frameCount = 0;
      crop.L = { x: -1, y: -1, s: 0 }; crop.R = { x: -1, y: -1, s: 0 };
    },
    // called each new video frame AFTER limbs are applied. poseRes = pose landmarker result.
    track(video, poseRes, mirror, kBase) {
      if (!landmarkers.L || !rest) return;
      const img = poseRes && poseRes.landmarks && poseRes.landmarks[0];   // normalized image pts
      if (!img) { applySide('Left', null, 0, kBase); applySide('Right', null, 0, kBase); return; }
      const sx = mirror ? -1 : 1;
      frameCount++;
      if (frameCount % HAND_EVERY === 0) {
        const vw = video.videoWidth || 640;
        // subject-left wrist 15 (index knuckle 19), subject-right wrist 16 (knuckle 20)
        const sizeL = Math.hypot((img[19].x - img[15].x) * vw, (img[19].y - img[15].y) * vw) * 4.5;
        const sizeR = Math.hypot((img[20].x - img[16].x) * vw, (img[20].y - img[16].y) * vw) * 4.5;
        const subjL = (img[15].visibility ?? 1) >= 0.5 ? detectAt(video, img[15].x, img[15].y, sizeL, 'L') : null;
        const subjR = (img[16].visibility ?? 1) >= 0.5 ? detectAt(video, img[16].x, img[16].y, sizeR, 'R') : null;
        // mirror maps subject-left onto character-Right (same convention as the limb chains)
        last.L = mirror ? subjR : subjL;
        last.R = mirror ? subjL : subjR;
      }
      applySide('Left', last.L, sx, kBase);
      applySide('Right', last.R, sx, kBase);
    },
  };
}
