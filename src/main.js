// getz — boot, scene, mode manager, render loop.
// Modes drive the SAME skeleton: clips (mixer) | puppet (mediapipe) | ragdoll (rapier) | tape (playback).
// The recorder taps bone poses after whatever driver ran, so it captures ANY mode.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { initClips } from './clips.js';
import { initRecorder } from './recorder.js';
import { initPuppet } from './puppet.js';
import { initRagdoll } from './ragdoll.js';

const app = document.getElementById('app');
const statusEl = document.getElementById('status');

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
app.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0b0d10);
scene.fog = new THREE.Fog(0x0b0d10, 8, 22);

const camera = new THREE.PerspectiveCamera(45, innerWidth / innerHeight, 0.05, 100);
camera.position.set(2.4, 1.7, 2.8);

const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0, 1.0, 0);
controls.enableDamping = true;
controls.maxDistance = 12;

const hemi = new THREE.HemisphereLight(0x8fb4d8, 0x141210, 0.85);
scene.add(hemi);
const key = new THREE.DirectionalLight(0xdfe9f5, 2.4);
key.position.set(3, 5, 2);
key.castShadow = true;
key.shadow.mapSize.set(1024, 1024);
scene.add(key);
const rim = new THREE.DirectionalLight(0xffb454, 1.2);
rim.position.set(-3, 2.5, -3);
scene.add(rim);

const floor = new THREE.Mesh(
  new THREE.CircleGeometry(9, 48).rotateX(-Math.PI / 2),
  new THREE.MeshStandardMaterial({ color: 0x11151a, roughness: 0.92 })
);
floor.receiveShadow = true;
scene.add(floor);
const grid = new THREE.GridHelper(18, 36, 0x2a3340, 0x1a2129);
grid.position.y = 0.001;
scene.add(grid);

// ---- shared context all modules get ----
export const ctx = {
  THREE, scene, camera, renderer, controls,
  model: null, bones: [], boneByName: new Map(), hips: null,
  mixer: null, animations: [],
  mode: 'clips',
  drivers: {},          // mode -> { update(dt), enter(), exit() }
  setMode,
  status: (m) => { statusEl.textContent = m; },
};
window.__getz = ctx;  // debug handle

function findBone(suffix) {
  for (const [name, b] of ctx.boneByName) if (name.endsWith(suffix)) return b;
  return null;
}
ctx.findBone = findBone;

function setMode(next) {
  if (next === ctx.mode) return;
  const prev = ctx.drivers[ctx.mode];
  if (prev && prev.exit) prev.exit();
  ctx.mode = next;
  const d = ctx.drivers[next];
  if (d && d.enter) d.enter();
  for (const b of document.querySelectorAll('.tabs button')) {
    b.classList.toggle('active', b.dataset.mode === next);
  }
  for (const s of document.querySelectorAll('.section')) s.classList.remove('active');
  const sec = document.getElementById('sec-' + (next === 'tape' ? 'clips' : next));
  if (sec) sec.classList.add('active');
}

for (const b of document.querySelectorAll('.tabs button')) {
  b.onclick = () => setMode(b.dataset.mode);
}

// ---- load the guard ----
const loader = new GLTFLoader();
loader.load('/guard.glb', (gltf) => {
  const model = gltf.scene;
  model.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = true;
      o.receiveShadow = true;
      if (o.material) { o.material.roughness = 0.65; o.material.metalness = 0.25; }
    }
    if (o.isBone) {
      ctx.bones.push(o);
      ctx.boneByName.set(o.name, o);
    }
  });
  const box = new THREE.Box3().setFromObject(model);
  model.position.y -= box.min.y;   // center pivot -> feet on floor
  scene.add(model);

  ctx.model = model;
  ctx.hips = findBone('Hips');
  ctx.mixer = new THREE.AnimationMixer(model);
  ctx.animations = gltf.animations;

  // bind-pose snapshot -> ctx.resetPose(): drivers call it when switching sources/modes so
  // nobody inherits whatever contortion the previous driver left on the skeleton
  const bind = ctx.bones.map((b) => ({ b, p: b.position.clone(), q: b.quaternion.clone(), s: b.scale.clone() }));
  ctx.resetPose = () => {
    for (const { b, p, q, s } of bind) { b.position.copy(p); b.quaternion.copy(q); b.scale.copy(s); }
    model.updateMatrixWorld(true);
  };

  ctx.drivers.clips = initClips(ctx);
  ctx.drivers.tape = initRecorder(ctx);
  ctx.drivers.puppet = initPuppet(ctx);
  ctx.drivers.ragdoll = initRagdoll(ctx);
  ctx.status(`guard loaded — ${ctx.bones.length} bones, ${gltf.animations.length} clips`);
}, undefined, (err) => {
  console.error('guard.glb failed to load', err);
  ctx.status('FAILED to load guard.glb (see console)');
});

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

const clock = new THREE.Clock();
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.05);
  const d = ctx.drivers[ctx.mode];
  if (d && d.update) d.update(dt);
  if (ctx.drivers.tape) ctx.drivers.tape.tick(dt);   // records regardless of mode
  controls.update();
  renderer.render(scene, camera);
});
