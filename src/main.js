// getz — boot, scene, render loop. M1: load guard.glb, drive clips via clips.js.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { initClips } from './clips.js';

const app = document.getElementById('app');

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

// light rig: cool key + amber rim, datastorm palette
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

// floor: dark disc + grid
const floor = new THREE.Mesh(
  new THREE.CircleGeometry(9, 48).rotateX(-Math.PI / 2),
  new THREE.MeshStandardMaterial({ color: 0x11151a, roughness: 0.92 })
);
floor.receiveShadow = true;
scene.add(floor);
const grid = new THREE.GridHelper(18, 36, 0x2a3340, 0x1a2129);
grid.position.y = 0.001;
scene.add(grid);

// the guard
const loader = new GLTFLoader();
let mixer = null;
loader.load('/guard.glb', (gltf) => {
  const model = gltf.scene;
  model.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = true;
      o.receiveShadow = true;
      if (o.material) { o.material.roughness = 0.65; o.material.metalness = 0.25; }
    }
  });
  // the guard mesh pivot is at its center -> lift so the ref-pose feet sit on the floor
  const box = new THREE.Box3().setFromObject(model);
  model.position.y -= box.min.y;
  scene.add(model);
  mixer = new THREE.AnimationMixer(model);
  initClips(mixer, gltf.animations);
}, undefined, (err) => {
  console.error('guard.glb failed to load', err);
});

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

const clock = new THREE.Clock();
renderer.setAnimationLoop(() => {
  const dt = clock.getDelta();
  if (mixer) mixer.update(dt);
  controls.update();
  renderer.render(scene, camera);
});
