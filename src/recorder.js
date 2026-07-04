// getz recorder — the tape deck. Samples every bone's local quaternion (+ hips position)
// AFTER the active driver has posed the skeleton, so it records clips, puppeteering, ragdoll,
// anything. Playback is itself a driver ('tape' mode). Export = JSON download (BVH later).
import * as THREE from 'three';

export function initRecorder(ctx) {
  const recBtn = document.getElementById('recBtn');
  const playBtn = document.getElementById('tapePlayBtn');
  const exportBtn = document.getElementById('exportBtn');
  const info = document.getElementById('tapeInfo');

  let recording = false;
  let tape = null;          // { boneNames, frames: [{t, p:[3], q:Float32Array}], duration }
  let tapeT = 0;
  let prevMode = 'clips';

  const qa = new THREE.Quaternion();
  const qb = new THREE.Quaternion();

  function setInfo(m) { info.textContent = m; }

  function startRec() {
    tape = { boneNames: ctx.bones.map((b) => b.name), frames: [], duration: 0 };
    recording = true;
    recBtn.classList.add('recording');
    recBtn.innerHTML = '&#9209; STOP';
    playBtn.disabled = true;
    exportBtn.disabled = true;
    setInfo('recording ' + ctx.mode + ' ...');
  }

  function stopRec() {
    recording = false;
    recBtn.classList.remove('recording');
    recBtn.innerHTML = '&#9210; REC';
    if (tape && tape.frames.length > 1) {
      tape.duration = tape.frames[tape.frames.length - 1].t;
      playBtn.disabled = false;
      exportBtn.disabled = false;
      setInfo(`tape: ${tape.frames.length} frames, ${tape.duration.toFixed(1)}s`);
    } else {
      tape = null;
      setInfo('tape: empty — REC captures any mode');
    }
  }

  recBtn.onclick = () => (recording ? stopRec() : startRec());

  playBtn.onclick = () => {
    if (!tape) return;
    if (ctx.mode === 'tape') { ctx.setMode(prevMode === 'tape' ? 'clips' : prevMode); playBtn.innerHTML = '&#9205; PLAY'; return; }
    prevMode = ctx.mode;
    tapeT = 0;
    ctx.setMode('tape');
    playBtn.innerHTML = '&#9209; STOP TAPE';
  };

  exportBtn.onclick = () => {
    if (!tape) return;
    const out = {
      format: 'getz-tape-v1',
      boneNames: tape.boneNames,
      duration: tape.duration,
      frames: tape.frames.map((f) => ({ t: +f.t.toFixed(4), p: f.p, q: Array.from(f.q) })),
    };
    const blob = new Blob([JSON.stringify(out)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'getz_tape.json';
    a.click();
    URL.revokeObjectURL(a.href);
  };

  function sample(dt) {
    const t = tape.frames.length ? tape.frames[tape.frames.length - 1].t + dt : 0;
    const q = new Float32Array(ctx.bones.length * 4);
    ctx.bones.forEach((b, i) => {
      q[i * 4] = b.quaternion.x; q[i * 4 + 1] = b.quaternion.y;
      q[i * 4 + 2] = b.quaternion.z; q[i * 4 + 3] = b.quaternion.w;
    });
    const p = ctx.hips ? ctx.hips.position.toArray().map((v) => +v.toFixed(5)) : [0, 0, 0];
    tape.frames.push({ t, p, q });
  }

  function applyAt(time) {
    const fr = tape.frames;
    if (fr.length < 2 || tape.duration <= 0) return;
    const t = ((time % tape.duration) + tape.duration) % tape.duration;
    let i = fr.findIndex((f) => f.t > t);
    if (i < 1) i = fr.length - 1;   // at/after last frame, or not found -> last segment
    const a = fr[i - 1], b = fr[i];
    const k = (t - a.t) / Math.max(b.t - a.t, 1e-6);
    ctx.bones.forEach((bone, j) => {
      qa.fromArray(a.q, j * 4);
      qb.fromArray(b.q, j * 4);
      bone.quaternion.copy(qa.slerp(qb, k));
    });
    if (ctx.hips) {
      ctx.hips.position.set(
        a.p[0] + (b.p[0] - a.p[0]) * k,
        a.p[1] + (b.p[1] - a.p[1]) * k,
        a.p[2] + (b.p[2] - a.p[2]) * k
      );
    }
  }

  return {
    // driver interface (mode 'tape' = playback)
    update(dt) {
      if (!tape) return;
      tapeT += dt;
      applyAt(tapeT);
      setInfo(`tape ▶ ${(tapeT % tape.duration).toFixed(1)} / ${tape.duration.toFixed(1)}s (loop)`);
    },
    enter() { tapeT = 0; },
    exit() { playBtn.innerHTML = '&#9205; PLAY'; if (tape) setInfo(`tape: ${tape.frames.length} frames, ${tape.duration.toFixed(1)}s`); },
    // called EVERY frame from the main loop, after the active driver
    tick(dt) { if (recording && ctx.mode !== 'tape') sample(dt); },
  };
}
