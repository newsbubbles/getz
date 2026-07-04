// getz clips driver — AnimationMixer: select/crossfade, play/pause, loop, speed, scrub.
import * as THREE from 'three';

const FADE = 0.3;

export function initClips(ctx) {
  const { mixer, animations } = ctx;
  const buttonsEl = document.getElementById('clipButtons');
  const playBtn = document.getElementById('playpause');
  const speedEl = document.getElementById('speed');
  const speedVal = document.getElementById('speedVal');
  const scrubEl = document.getElementById('scrub');
  const scrubVal = document.getElementById('scrubVal');
  const loopEl = document.getElementById('loop');

  const actions = new Map();
  for (const clip of animations) actions.set(clip.name, mixer.clipAction(clip));

  let active = null;
  let scrubbing = false;

  function applyLoop(action) {
    action.setLoop(loopEl.checked ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
    action.clampWhenFinished = true;
  }

  function select(name) {
    const next = actions.get(name);
    if (!next) return;
    if (ctx.mode !== 'clips') ctx.setMode('clips');
    if (next === active) return;
    applyLoop(next);
    next.reset();
    next.paused = false;
    if (active) active.crossFadeTo(next.play(), FADE, false);
    else next.play();
    active = next;
    playBtn.textContent = 'PAUSE';
    scrubEl.max = next.getClip().duration.toFixed(3);
    for (const b of buttonsEl.children) b.classList.toggle('active', b.dataset.clip === name);
  }

  for (const clip of animations) {
    const b = document.createElement('button');
    b.textContent = clip.name;
    b.dataset.clip = clip.name;
    b.onclick = () => select(clip.name);
    buttonsEl.appendChild(b);
  }

  playBtn.onclick = () => {
    if (!active) return;
    active.paused = !active.paused;
    playBtn.textContent = active.paused ? 'PLAY' : 'PAUSE';
  };
  speedEl.oninput = () => {
    mixer.timeScale = parseFloat(speedEl.value);
    speedVal.textContent = parseFloat(speedEl.value).toFixed(2);
  };
  scrubEl.addEventListener('pointerdown', () => { scrubbing = true; });
  scrubEl.addEventListener('pointerup', () => { scrubbing = false; });
  scrubEl.oninput = () => {
    if (!active) return;
    active.paused = true;
    playBtn.textContent = 'PLAY';
    active.time = parseFloat(scrubEl.value);
    mixer.update(0);
    scrubVal.textContent = active.time.toFixed(1);
  };
  loopEl.onchange = () => { if (active) applyLoop(active); };

  function uiTick() {
    if (active && !scrubbing && !active.paused && ctx.mode === 'clips') {
      scrubEl.value = (active.time % active.getClip().duration).toFixed(3);
      scrubVal.textContent = parseFloat(scrubEl.value).toFixed(1);
    }
    requestAnimationFrame(uiTick);
  }
  uiTick();

  if (actions.has('walk')) select('walk');
  else if (animations.length) select(animations[0].name);

  return {
    update(dt) { mixer.update(dt); },
    enter() { if (active) { /* resume whatever was selected */ } },
    exit() { /* bones keep their last pose; other drivers take over */ },
    restart() { if (active) { active.reset(); active.paused = false; playBtn.textContent = 'PAUSE'; } },
  };
}
