// getz puppet driver — MediaPipe PoseLandmarker (Apache-2.0, in-browser) drives the guard
// from a webcam OR any video file (bundled test clips = deterministic control data).
// VTuber-grade on purpose: per-limb direction retarget, no fingers, hips stay planted.
import * as THREE from 'three';

// chains: [boneSuffix, childSuffix, lmA, lmB] — lm indices are SUBJECT-side (MediaPipe):
// 11/12 L/R shoulder, 13/14 L/R elbow, 15/16 L/R wrist, 23/24 L/R hip, 25/26 knee, 27/28 ankle.
function chainTable(mirror) {
  // mirror ON (webcam feel): subject's LEFT drives character's RIGHT.
  const L = mirror ? 'Right' : 'Left';
  const R = mirror ? 'Left' : 'Right';
  return [
    ['Spine',        'Spine1',        'MIDHIP', 'MIDSHOULDER'],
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
  const statusEl = document.getElementById('puppetStatus');

  for (const name of ['walk_a', 'walk_b', 'walk_c', 'walk_d', 'walk_e']) {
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
    setStatus('pose model ready');
    return landmarker;
  }

  function captureRest() {
    if (rest) return;
    rest = new Map();
    ctx.model.updateMatrixWorld(true);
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

  async function useVideoSource(src, label) {
    stopWebcam();
    await ensureLandmarker();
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
  function lmVec(lms, idx, out, mirror) {
    const sx = mirror ? -1 : 1;
    if (idx === 'MIDHIP') return out.set(sx * (lms[23].x + lms[24].x) / 2, -(lms[23].y + lms[24].y) / 2, -Z_ATTEN * (lms[23].z + lms[24].z) / 2);
    if (idx === 'MIDSHOULDER') return out.set(sx * (lms[11].x + lms[12].x) / 2, -(lms[11].y + lms[12].y) / 2, -Z_ATTEN * (lms[11].z + lms[12].z) / 2);
    const l = lms[idx];
    return out.set(sx * l.x, -l.y, -Z_ATTEN * l.z);
  }

  // per-landmark confidence; below this, the chain HOLDS its last pose instead of flailing
  // (kills the hallucinated far-side limb in profile footage)
  const MIN_VIS = 0.55;
  function chainVisible(lms, A, B) {
    const vis = (i) => (typeof i === 'number' && lms[i].visibility !== undefined ? lms[i].visibility : 1);
    return vis(A) >= MIN_VIS && vis(B) >= MIN_VIS;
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
    for (const [suffix, , A, B] of chains) {
      const bone = ctx.findBone(suffix);
      if (!bone) continue;
      const r = rest.get(bone.name);
      if (!r || !r.dRestParent) continue;
      if (!chainVisible(lms, A, B)) continue;   // occluded limb: hold last pose
      lmVec(lms, A, va, mirror);
      lmVec(lms, B, vb, mirror);
      dTarget.copy(vb).sub(va);
      if (dTarget.lengthSq() < 1e-6) continue;
      bone.parent.updateWorldMatrix(true, false);
      bone.parent.getWorldQuaternion(pq).invert();
      dTarget.applyQuaternion(pq).normalize();
      qAlign.setFromUnitVectors(r.dRestParent, dTarget);
      qGoal.copy(qAlign).multiply(r.qLocal);
      // legs get extra smoothing: their z-noise is what reads as crab-walk crossing
      const k = /Leg|Foot/.test(suffix) ? kBase * 0.6 : kBase;
      bone.quaternion.slerp(qGoal, k);
    }
  }

  return {
    update() {
      if (!landmarker || video.readyState < 2) return;
      if (video.currentTime === lastVideoTime) return;
      lastVideoTime = video.currentTime;
      captureRest();
      let res;
      try {
        res = landmarker.detectForVideo(video, performance.now());
      } catch (e) { return; }
      const lms = res && res.worldLandmarks && res.worldLandmarks[0];
      if (lms) applyPose(lms);
    },
    enter() { if (video.src || video.srcObject) vidwrap.style.display = 'block'; },
    exit() { video.pause(); vidPlay.textContent = 'PLAY'; stopWebcam(); },
  };
}
