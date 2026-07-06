// getz puppet driver — MediaPipe PoseLandmarker (Apache-2.0, in-browser) drives the guard
// from a webcam OR any video file (bundled test clips = deterministic control data).
// VTuber-grade on purpose: per-limb direction retarget, no fingers, hips stay planted.
import * as THREE from 'three';
import { initPhysPuppet } from './physpuppet.js';
import { initHands } from './hands.js';
import { initGhost } from './ghost.js';

// chains: [boneSuffix, childSuffix, lmA, lmB] — lm indices are SUBJECT-side (MediaPipe):
// 11/12 L/R shoulder, 13/14 L/R elbow, 15/16 L/R wrist, 23/24 L/R hip, 25/26 knee, 27/28 ankle.
function chainTable(mirror) {
  // mirror ON (webcam feel): subject's LEFT drives character's RIGHT.
  const L = mirror ? 'Right' : 'Left';
  const R = mirror ? 'Left' : 'Right';
  return [
    ['Spine',        'Spine1',        'MIDHIP', 'MIDSHOULDER'],
    // clavicles: virtual sternum -> shoulder landmark (hunch/protraction/independence).
    // MUST precede the Arm chains (parent-before-child application order).
    [`${L}Shoulder`, `${L}Arm`,       'VSTERNUM', 11],
    [`${R}Shoulder`, `${R}Arm`,       'VSTERNUM', 12],
    [`${L}Arm`,      `${L}ForeArm`,   11, 13],
    [`${L}ForeArm`,  `${L}Hand`,      13, 15],
    [`${R}Arm`,      `${R}ForeArm`,   12, 14],
    [`${R}ForeArm`,  `${R}Hand`,      14, 16],
    [`${L}UpLeg`,    `${L}Leg`,       23, 25],
    [`${L}Leg`,      `${L}Foot`,      25, 27],
    [`${R}UpLeg`,    `${R}Leg`,       24, 26],
    [`${R}Leg`,      `${R}Foot`,      26, 28],
  ];
}

export function initPuppet(ctx) {
  const video = document.getElementById('srcVideo');
  const vidwrap = document.getElementById('vidwrap');
  const vidPlay = document.getElementById('vidPlay');
  const vidHide = document.getElementById('vidHide');
  const testSel = document.getElementById('testClips');
  const fileEl = document.getElementById('videoFile');
  const webcamBtn = document.getElementById('webcamBtn');
  const mirrorEl = document.getElementById('mirror');
  const smoothEl = document.getElementById('smooth');
  const assistEl = document.getElementById('assist');
  const physEl = document.getElementById('physical');
  const phys = initPhysPuppet(ctx);
  physEl.onchange = () => { phys.setEnabled(physEl.checked && ctx.mode === 'puppet'); };
  const handsEl = document.getElementById('hands');
  const hands = initHands(ctx);
  const ghost = initGhost();
  const bodyFwd = new THREE.Vector3();
  const statusEl = document.getElementById('puppetStatus');

  for (const name of ['walk_a', 'walk_b', 'walk_c', 'walk_d', 'walk_e', 'walk_a_hd', 'walk_d_hd']) {
    const o = document.createElement('option');
    o.value = `/testclips/${name}.mp4`;
    o.textContent = name;
    testSel.appendChild(o);
  }

  let landmarker = null;
  let stream = null;
  let lastVideoTime = -1;
  let rest = null;   // per-bone rest data, captured lazily from bind pose

  const setStatus = (m) => { statusEl.textContent = m; };

  async function ensureLandmarker() {
    if (landmarker) return landmarker;
    setStatus('loading pose model ...');
    const vision = await import('@mediapipe/tasks-vision');
    const files = await vision.FilesetResolver.forVisionTasks('/mediapipe-wasm');
    landmarker = await vision.PoseLandmarker.createFromOptions(files, {
      baseOptions: { modelAssetPath: '/models/pose_landmarker_lite.task', delegate: 'GPU' },
      runningMode: 'VIDEO',
      numPoses: 1,
    });
    try {
      await hands.ensure(vision, files);   // 21-pt hand model, same local fileset
    } catch (e) {
      console.warn('hand landmarker unavailable:', e);
    }
    setStatus('pose model ready');
    return landmarker;
  }

  let hipsRest = null;   // { bone, worldQ, rightAxis } for body-yaw tracking
  let headRest = null;   // { head bone + rest worldQ + rest localQ, neck ditto } for gaze tracking

  function captureRest() {
    if (rest) return;
    rest = new Map();
    ctx.model.updateMatrixWorld(true);
    // body facing: the character's rest left->right hip axis (horizontal) + hips rest orientation
    const hipsBone = ctx.findBone('Hips');
    const lUp = ctx.findBone('LeftUpLeg');
    const rUp = ctx.findBone('RightUpLeg');
    if (hipsBone && lUp && rUp) {
      const l = lUp.getWorldPosition(new THREE.Vector3());
      const r = rUp.getWorldPosition(new THREE.Vector3());
      const axis = l.sub(r); axis.y = 0;
      if (axis.lengthSq() > 1e-8) {
        const pScale = new THREE.Vector3();
        hipsBone.parent.getWorldScale(pScale);   // FBX armatures carry 0.01 scale: bone-local units != meters
        hipsRest = {
          bone: hipsBone,
          worldQ: hipsBone.getWorldQuaternion(new THREE.Quaternion()),
          rightAxis: axis.normalize(),   // rest direction of (charLeftHip - charRightHip), horizontal
          restPos: hipsBone.position.clone(),
          parentScaleY: pScale.y || 1,
        };
      }
    }
    // head/neck rest for gaze tracking
    const headBone = ctx.findBone('Head');
    const neckBone = ctx.findBone('Neck');
    if (headBone && hipsRest) {
      headRest = {
        head: headBone,
        headWorldQ: headBone.getWorldQuaternion(new THREE.Quaternion()),
        headLocalQ: headBone.quaternion.clone(),
        neck: neckBone || null,
        neckWorldQ: neckBone ? neckBone.getWorldQuaternion(new THREE.Quaternion()) : null,
      };
    }
    for (const [suffix] of chainTable(false)) collectRest(suffix);
    for (const [suffix] of chainTable(true)) collectRest(suffix);
    function collectRest(suffix) {
      const bone = ctx.findBone(suffix);
      if (!bone || rest.has(bone.name)) return;
      rest.set(bone.name, { qLocal: bone.quaternion.clone() });
    }
    // child-direction in parent space, per chain entry (uses bind world transforms)
    for (const mirror of [false, true]) {
      for (const [suffix, childSuffix] of chainTable(mirror)) {
        const bone = ctx.findBone(suffix);
        const child = ctx.findBone(childSuffix);
        if (!bone || !child) continue;
        const r = rest.get(bone.name);
        if (r.dRestParent) continue;
        const bw = bone.getWorldPosition(new THREE.Vector3());
        const cw = child.getWorldPosition(new THREE.Vector3());
        const pq = bone.parent.getWorldQuaternion(new THREE.Quaternion());
        r.dRestParent = cw.sub(bw).applyQuaternion(pq.invert()).normalize();
      }
    }
  }

  function resetTracking() {
    ctx.resetPose();          // restore bind pose FIRST...
    captureRest();            // ...so rest data (once-latched) is captured from bind, not mid-walk
    hands.captureRest();      // hand/finger rest data, same bind-pose guarantee
    hands.reset();
    ghost.reset();
    sternumLen = 0;
    groundOffset = 0;
    prevLms = null;
    swapCooldown = { legs: 0, arms: 0, torso: 0 };
    lastVideoTime = -1;
    if (phys.active) phys.setEnabled(true);   // rebuild bodies from the clean pose
  }

  async function useVideoSource(src, label) {
    stopWebcam();
    await ensureLandmarker();
    resetTracking();
    video.srcObject = null;
    video.src = src;
    video.loop = true;
    await video.play().catch(() => {});
    vidwrap.style.display = 'block';
    vidPlay.textContent = 'PAUSE';
    setStatus('puppeting from ' + label);
    ctx.setMode('puppet');
  }

  testSel.onchange = () => { if (testSel.value) useVideoSource(testSel.value, testSel.selectedOptions[0].textContent); };
  fileEl.onchange = () => {
    const f = fileEl.files && fileEl.files[0];
    if (f) useVideoSource(URL.createObjectURL(f), f.name);
  };
  webcamBtn.onclick = async () => {
    await ensureLandmarker();
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480 } });
    } catch (e) {
      setStatus('webcam denied: ' + e.name);
      return;
    }
    resetTracking();
    video.src = '';
    video.srcObject = stream;
    await video.play().catch(() => {});
    vidwrap.style.display = 'block';
    setStatus('puppeting from webcam');
    ctx.setMode('puppet');
  };

  function stopWebcam() {
    if (stream) { for (const t of stream.getTracks()) t.stop(); stream = null; }
  }

  vidPlay.onclick = () => {
    if (video.paused) { video.play(); vidPlay.textContent = 'PAUSE'; }
    else { video.pause(); vidPlay.textContent = 'PLAY'; }
  };
  vidHide.onclick = () => { vidwrap.style.display = 'none'; };

  // MediaPipe world landmarks: x image-right, y down, z grows away from camera (meters, hip-origin).
  // Character faces +Z (toward viewer). y -> -y, z -> -z always. The x sign must match the bone
  // mapping: mirror ON swaps L/R bones, so subject image-right drives character world -X (x -> -x);
  // mirror OFF keeps subject-left on character-left, which sits at world +X (x -> +x).
  // Z is monocular depth = the noisiest axis; attenuate it so depth jitter can't scissor the legs.
  const Z_ATTEN = 0.65;
  // virtual sternum: midHip + spineDir * (slow-EMA rest length). A fixed-length reference
  // lets symmetric shrugs READ (against midShoulder they'd cancel: the reference would rise too).
  const vSternum = new THREE.Vector3();
  let sternumLen = 0;
  function lmVec(lms, idx, out, mirror) {
    const sx = mirror ? -1 : 1;
    if (idx === 'MIDHIP') return out.set(sx * (lms[23].x + lms[24].x) / 2, -(lms[23].y + lms[24].y) / 2, -Z_ATTEN * (lms[23].z + lms[24].z) / 2);
    if (idx === 'MIDSHOULDER') return out.set(sx * (lms[11].x + lms[12].x) / 2, -(lms[11].y + lms[12].y) / 2, -Z_ATTEN * (lms[11].z + lms[12].z) / 2);
    if (idx === 'VSTERNUM') return out.copy(vSternum);
    const l = lms[idx];
    return out.set(sx * l.x, -l.y, -Z_ATTEN * l.z);
  }
  const _mh = new THREE.Vector3();
  const _ms = new THREE.Vector3();
  function updateSternum(lms, mirror) {
    lmVec(lms, 'MIDHIP', _mh, mirror);
    lmVec(lms, 'MIDSHOULDER', _ms, mirror);
    _ms.sub(_mh);
    const len = _ms.length();
    if (len < 1e-4) return;
    sternumLen = sternumLen === 0 ? len : sternumLen + (len - sternumLen) * 0.02;  // ~4s EMA
    vSternum.copy(_mh).addScaledVector(_ms.normalize(), sternumLen);
  }

  // per-landmark confidence; below this a chain is treated as OCCLUDED
  const MIN_VIS = 0.5;
  function chainVis(lms, A, B) {
    const vis = (i) => (typeof i === 'number' && lms[i].visibility !== undefined ? lms[i].visibility : 1);
    return Math.min(vis(A), vis(B));
  }

  // ---- PROFILE FIX 1: left/right identity de-swapper -----------------------------------
  // In profile, both knees sweep the same image region every stride and the tracker can
  // momentarily relabel left<->right (the scissor/crab artifact). Temporal continuity
  // disambiguates: if the SWAPPED assignment matches the previous frame much better, un-swap.
  const PAIRS = [
    { name: 'legs', L: [25, 27, 29, 31], R: [26, 28, 30, 32] },
    { name: 'arms', L: [13, 15, 17, 19], R: [14, 16, 18, 20] },
    { name: 'torso', L: [11, 23], R: [12, 24] },   // a shoulder/hip label-swap would flip facing 180
  ];
  let prevLms = null;
  let swapCooldown = { legs: 0, arms: 0, torso: 0 };
  function identityFix(lms) {
    if (!prevLms) { prevLms = lms.map((l) => ({ x: l.x, y: l.y, z: l.z })); return lms; }
    const d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
    for (const pair of PAIRS) {
      if (swapCooldown[pair.name] > 0) { swapCooldown[pair.name]--; continue; }
      let keep = 0, swap = 0;
      for (let k = 0; k < pair.L.length; k++) {
        keep += d(lms[pair.L[k]], prevLms[pair.L[k]]) + d(lms[pair.R[k]], prevLms[pair.R[k]]);
        swap += d(lms[pair.L[k]], prevLms[pair.R[k]]) + d(lms[pair.R[k]], prevLms[pair.L[k]]);
      }
      if (swap < keep * 0.72 && keep - swap > 0.04) {   // clear margin -> the tracker swapped: undo it
        for (let k = 0; k < pair.L.length; k++) {
          const t = lms[pair.L[k]]; lms[pair.L[k]] = lms[pair.R[k]]; lms[pair.R[k]] = t;
        }
        swapCooldown[pair.name] = 4;                     // hysteresis: no re-swap churn
      }
    }
    for (let i = 0; i < lms.length; i++) {               // remember (lightly smoothed) for next frame
      const p = prevLms[i], l = lms[i];
      p.x += (l.x - p.x) * 0.6; p.y += (l.y - p.y) * 0.6; p.z += (l.z - p.z) * 0.6;
    }
    return lms;
  }


  const va = new THREE.Vector3();
  const vb = new THREE.Vector3();
  const dTarget = new THREE.Vector3();
  const pq = new THREE.Quaternion();
  const qAlign = new THREE.Quaternion();
  const qGoal = new THREE.Quaternion();

  function applyPose(lms) {
    const mirror = mirrorEl.checked;
    const chains = chainTable(mirror);
    const kBase = smoothEl.checked ? 0.35 : 1.0;
    const assist = assistEl.checked;

    // BODY ORIENTATION: full pelvis basis from the landmarks — hip line gives right-axis
    // (raw z: facing NEEDS real depth), midhip->midshoulder gives up. Yaw is free; pitch and
    // roll are CLAMPED to anatomical range (the pelvis is supported by legs — it tilts a
    // little, it does not somersault on tracker noise). Limbs applied afterwards stay
    // world-locked to the video.
    if (hipsRest) {
      const li = mirror ? 24 : 23, ri = mirror ? 23 : 24;
      const visOk = (lms[23].visibility === undefined) ||
                    (lms[23].visibility >= MIN_VIS && lms[24].visibility >= MIN_VIS);
      if (visOk) {
        const sx = mirror ? -1 : 1;
        va.set(sx * lms[li].x, -lms[li].y, -lms[li].z);            // charLeft hip
        vb.set(sx * lms[ri].x, -lms[ri].y, -lms[ri].z);            // charRight hip
        const right = va.clone().sub(vb);
        const up = new THREE.Vector3(
          sx * ((lms[11].x + lms[12].x) - (lms[23].x + lms[24].x)) / 2,
          -(((lms[11].y + lms[12].y) - (lms[23].y + lms[24].y)) / 2),
          -(((lms[11].z + lms[12].z) - (lms[23].z + lms[24].z)) / 2)
        );
        if (right.lengthSq() > 0.002 && up.lengthSq() > 0.002) {
          right.normalize(); up.normalize();
          // RIGHT-handed basis: fwd = right x up (up x right gives det=-1 -> a REFLECTION,
          // and quaternion-from-reflection is garbage — that bug froze the torso facing)
          const fwd = new THREE.Vector3().crossVectors(right, up).normalize();
          up.crossVectors(fwd, right).normalize();                 // re-orthogonalize
          const basis = new THREE.Matrix4().makeBasis(right, up, fwd);
          const targetQ = new THREE.Quaternion().setFromRotationMatrix(basis);
          // rest basis, same handedness scheme
          const rRight = hipsRest.rightAxis;
          const rUp = new THREE.Vector3(0, 1, 0);
          const rFwd = new THREE.Vector3().crossVectors(rRight, rUp).normalize();
          const restBasisQ = new THREE.Quaternion().setFromRotationMatrix(
            new THREE.Matrix4().makeBasis(rRight, rUp, rFwd));
          let delta = targetQ.multiply(restBasisQ.invert());       // world delta rest->target
          // split delta into yaw (about +Y) and tilt; clamp the tilt
          const fwdW = new THREE.Vector3(0, 0, 1).applyQuaternion(delta);
          const yawAngle = Math.atan2(fwdW.x, fwdW.z);
          const qYaw = new THREE.Quaternion().setFromAxisAngle(rUp, yawAngle);
          const qTilt = delta.clone().premultiply(qYaw.clone().invert());
          const tiltAngle = 2 * Math.acos(Math.min(1, Math.abs(qTilt.w)));
          const MAX_TILT = 0.32;                                    // ~18 deg
          if (tiltAngle > MAX_TILT) qTilt.slerp(new THREE.Quaternion(), 1 - MAX_TILT / tiltAngle);
          delta = qYaw.multiply(qTilt);
          lastTorsoDelta.copy(delta);              // head clamp is measured against THIS
          const worldGoal = delta.multiply(hipsRest.worldQ);
          hipsRest.bone.parent.updateWorldMatrix(true, false);
          const pInv = hipsRest.bone.parent.getWorldQuaternion(pq).invert();
          qGoal.copy(pInv).multiply(worldGoal);
          hipsRest.bone.quaternion.slerp(qGoal, kBase * 0.7);
        }
      }
    }

    updateSternum(lms, mirror);   // clavicle reference point for this frame

    // pass 1: target dirs + per-chain visibility (occlusion policy decided below)
    const dirs = new Map();
    const rawVis = new Map();
    for (const [suffix, , A, B] of chains) {
      rawVis.set(suffix, chainVis(lms, A, B));
      lmVec(lms, A, va, mirror);
      lmVec(lms, B, vb, mirror);
      const d = vb.clone().sub(va);
      if (d.lengthSq() > 1e-6) dirs.set(suffix, d.normalize());
    }

    // GHOST LIMBS (assist ON): occluded chains are inferred — gait-phase TIME SHIFT of the
    // opposite limb's own motion first, kinematic decay into gravity-neutral otherwise,
    // gate hysteresis + target blending so nothing snaps. assist OFF: drop low-vis chains
    // entirely (limb holds its last pose).
    if (assist) {
      bodyFwd.set(0, 0, 1).applyQuaternion(lastTorsoDelta);
      ghost.fill(chains, dirs, rawVis, video.currentTime, bodyFwd);
    } else {
      for (const [suffix] of chains) {
        if ((rawVis.get(suffix) ?? 1) < MIN_VIS) dirs.delete(suffix);
      }
    }

    // pass 2: apply (top-down order preserved by the chain table)
    for (const [suffix] of chains) {
      const bone = ctx.findBone(suffix);
      if (!bone) continue;
      const r = rest.get(bone.name);
      if (!r || !r.dRestParent) continue;
      const d = dirs.get(suffix);
      if (!d) continue;                    // nothing trustworthy: hold last pose
      dTarget.copy(d);
      bone.parent.updateWorldMatrix(true, false);
      bone.parent.getWorldQuaternion(pq).invert();
      dTarget.applyQuaternion(pq).normalize();
      qAlign.setFromUnitVectors(r.dRestParent, dTarget);
      const isShoulder = suffix.includes('Shoulder');
      if (isShoulder) {
        // clavicles are short-throw joints: cap deviation ~35deg (also tames landmark noise
        // amplified by the short bone)
        if (qAlign.w < 0) { qAlign.x *= -1; qAlign.y *= -1; qAlign.z *= -1; qAlign.w *= -1; }
        const a = 2 * Math.acos(Math.min(1, qAlign.w));
        if (a > 0.62) qAlign.slerp(new THREE.Quaternion(), 1 - 0.62 / a);
      }
      qGoal.copy(qAlign).multiply(r.qLocal);
      // legs + clavicles get extra smoothing (z-noise scissoring / short-bone jitter)
      const k = isShoulder ? kBase * 0.5 : (/Leg|Foot/.test(suffix) ? kBase * 0.6 : kBase);
      bone.quaternion.slerp(qGoal, k);
    }

    applyHead(lms, mirror, kBase);
    groundFeet(kBase);
  }

  // HEAD GAZE: MediaPipe Pose tracks nose(0) + ears(7 L, 8 R) — enough for a 3D head basis.
  // Ear line = head right-axis; nose minus ear-midpoint = forward. Neck takes ~30% of the
  // turn, head the rest; total rotation away from rest is clamped to neck range so tracker
  // noise can't owl the skull. (Pitch/nod is the weakest axis: it rides on monocular depth.)
  const MAX_HEAD = 1.05;          // ~60 deg deviation FROM THE TORSO (neck range)
  const lastTorsoDelta = new THREE.Quaternion();
  const hv = { r: new THREE.Vector3(), f: new THREE.Vector3(), u: new THREE.Vector3(), m: new THREE.Vector3() };
  function applyHead(lms, mirror, kBase) {
    if (!headRest || !hipsRest) return;
    const vis = (i) => (lms[i].visibility === undefined ? 1 : lms[i].visibility);
    if (vis(0) < MIN_VIS || vis(7) < MIN_VIS || vis(8) < MIN_VIS) return;   // face not trackable
    const sx = mirror ? -1 : 1;
    const li = mirror ? 8 : 7, ri = mirror ? 7 : 8;   // charLeft ear / charRight ear
    hv.r.set(sx * (lms[li].x - lms[ri].x), -(lms[li].y - lms[ri].y), -(lms[li].z - lms[ri].z));
    hv.m.set(sx * (lms[7].x + lms[8].x) / 2, -(lms[7].y + lms[8].y) / 2, -(lms[7].z + lms[8].z) / 2);
    hv.f.set(sx * lms[0].x, -lms[0].y, -lms[0].z).sub(hv.m);   // nose - earMid = forward-ish
    if (hv.r.lengthSq() < 1e-4 || hv.f.lengthSq() < 1e-4) return;
    hv.r.normalize();
    hv.f.addScaledVector(hv.r, -hv.f.dot(hv.r)).normalize();   // forward ⟂ right
    hv.u.crossVectors(hv.f, hv.r).normalize();                 // (r,u,f) right-handed
    const targetQ = new THREE.Quaternion().setFromRotationMatrix(
      new THREE.Matrix4().makeBasis(hv.r, hv.u, hv.f));
    const rRight = hipsRest.rightAxis;
    const rUp = new THREE.Vector3(0, 1, 0);
    const rFwd = new THREE.Vector3().crossVectors(rRight, rUp).normalize();
    const restQ = new THREE.Quaternion().setFromRotationMatrix(
      new THREE.Matrix4().makeBasis(rRight, rUp, rFwd));
    let delta = targetQ.multiply(restQ.invert());              // world rest->target for the head

    // clamp the head RELATIVE TO THE TORSO (else a turned body would cap the head mid-turn):
    // rel = headDelta * torsoDelta^-1, clamp rel to neck range, recompose
    const rel = delta.clone().multiply(lastTorsoDelta.clone().invert());
    if (rel.w < 0) { rel.x *= -1; rel.y *= -1; rel.z *= -1; rel.w *= -1; }
    const ang = 2 * Math.acos(Math.min(1, rel.w));
    if (ang > MAX_HEAD) rel.slerp(new THREE.Quaternion(), 1 - MAX_HEAD / ang);
    delta = rel.multiply(lastTorsoDelta);

    const kHead = kBase * 0.5;
    // neck first (partial), then head converts its ABSOLUTE goal through the updated parent
    if (headRest.neck) {
      const partial = new THREE.Quaternion().slerp(delta, 0.3);
      const goalW = partial.multiply(headRest.neckWorldQ.clone());
      headRest.neck.parent.updateWorldMatrix(true, false);
      const pInv = headRest.neck.parent.getWorldQuaternion(pq).invert();
      qGoal.copy(pInv).multiply(goalW);
      headRest.neck.quaternion.slerp(qGoal, kHead);
      headRest.neck.updateMatrixWorld(true);
    }
    const goalW = delta.clone().multiply(headRest.headWorldQ);
    headRest.head.parent.updateWorldMatrix(true, false);
    const pInv = headRest.head.parent.getWorldQuaternion(pq).invert();
    qGoal.copy(pInv).multiply(goalW);
    headRest.head.quaternion.slerp(qGoal, kHead);
  }

  // GROUNDING: the hips are SUPPORTED by the legs — plant the lowest foot on the floor and
  // let the pelvis ride up/down. The offset is a WORLD-vertical delta converted into the
  // hips' parent space (the FBX armature is rotated 90deg + scaled 0.01: bone-local Y is NOT
  // world up — writing .y directly dragged the model across the floor).
  let groundOffset = 0;
  const footProbe = new THREE.Vector3();
  const worldDelta = new THREE.Vector3();
  const pQuatInv = new THREE.Quaternion();
  function groundFeet(kBase) {
    if (!hipsRest) return;
    ctx.model.updateMatrixWorld(true);
    let minY = Infinity;
    for (const s of ['LeftFoot', 'RightFoot', 'LeftToeBase', 'RightToeBase']) {
      const b = ctx.findBone(s);
      if (!b) continue;
      b.getWorldPosition(footProbe);
      if (footProbe.y < minY) minY = footProbe.y;
    }
    if (!isFinite(minY)) return;
    // desired hips shift so the lowest foot touches y≈0.015 (sole thickness)
    const want = groundOffset + (0.015 - minY);
    const clamped = Math.max(-0.6, Math.min(0.6, want));
    groundOffset += (clamped - groundOffset) * Math.min(1, kBase * 1.6);
    // world (0, offset, 0) -> hips parent-local
    hipsRest.bone.parent.getWorldQuaternion(pQuatInv).invert();
    worldDelta.set(0, groundOffset, 0).applyQuaternion(pQuatInv)
      .divideScalar(hipsRest.parentScaleY || 1);
    hipsRest.bone.position.copy(hipsRest.restPos).add(worldDelta);
  }

  return {
    update(dt) {
      const dtGlobal = dt || 1 / 60;
      if (!landmarker || video.readyState < 2) return;
      if (video.currentTime === lastVideoTime) {
        // no new video frame, but physics still steps (limbs settle under gravity)
        if (phys.active) phys.track(dtGlobal);
        return;
      }
      lastVideoTime = video.currentTime;
      captureRest();
      let res;
      try {
        res = landmarker.detectForVideo(video, performance.now());
      } catch (e) { return; }
      const lms = res && res.worldLandmarks && res.worldLandmarks[0];
      if (lms) applyPose(identityFix(lms));
      if (lms && handsEl.checked) {
        hands.track(video, res, mirrorEl.checked, smoothEl.checked ? 0.35 : 1.0);
      }
      if (phys.active) phys.track(Math.max(dtGlobal, 1 / 120));
    },
    enter() {
      if (video.src || video.srcObject) vidwrap.style.display = 'block';
      if (physEl.checked) phys.setEnabled(true);
    },
    exit() { video.pause(); vidPlay.textContent = 'PLAY'; stopWebcam(); phys.setEnabled(false); },
  };
}
