// getz ragdoll driver — rapier (WASM) bodies built FROM the current pose; bones then copy
// the physics back every frame. Mouse-drag = velocity spring toward the pointer ray.
import * as THREE from 'three';

// [boneSuffix, childSuffix|null, radius] — capsule per segment; null child = fixed-length stub.
export const SEGMENTS = [
  ['Hips',         'Spine1',        0.13],
  ['Spine1',       'Neck',          0.14],
  ['Head',         null,            0.11],
  ['LeftArm',      'LeftForeArm',   0.055],
  ['LeftForeArm',  'LeftHand',      0.045],
  ['RightArm',     'RightForeArm',  0.055],
  ['RightForeArm', 'RightHand',     0.045],
  ['LeftUpLeg',    'LeftLeg',       0.075],
  ['LeftLeg',      'LeftFoot',      0.06],
  ['RightUpLeg',   'RightLeg',      0.075],
  ['RightLeg',     'RightFoot',     0.06],
];
// joints: child segment -> parent segment (anchored at the child bone's origin)
export const LINKS = [
  ['Spine1', 'Hips'], ['Head', 'Spine1'],
  ['LeftArm', 'Spine1'], ['LeftForeArm', 'LeftArm'],
  ['RightArm', 'Spine1'], ['RightForeArm', 'RightArm'],
  ['LeftUpLeg', 'Hips'], ['LeftLeg', 'LeftUpLeg'],
  ['RightUpLeg', 'Hips'], ['RightLeg', 'RightUpLeg'],
];

export function initRagdoll(ctx) {
  const flopBtn = document.getElementById('flopBtn');
  const getupBtn = document.getElementById('getupBtn');

  let RAPIER = null;
  let world = null;
  let parts = null;      // name -> {body, bone, qOff, pOff, len}
  let acc = 0;
  let drag = null;       // {part, dist}
  const STEP = 1 / 60;

  const ray = new THREE.Raycaster();
  const v = new THREE.Vector3();
  const q = new THREE.Quaternion();
  const UP = new THREE.Vector3(0, 1, 0);

  flopBtn.onclick = () => ctx.setMode('ragdoll');
  getupBtn.onclick = () => { ctx.setMode('clips'); ctx.drivers.clips.restart(); };

  async function build() {
    if (!RAPIER) {
      ctx.status('loading physics ...');
      RAPIER = (await import('@dimforge/rapier3d-compat')).default;
      await RAPIER.init();
    }
    world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    world.numSolverIterations = 8;   // stiffer joints -> no chain explosion
    world.createCollider(RAPIER.ColliderDesc.cuboid(20, 1, 20).setTranslation(0, -1, 0)); // thick, top at y=0

    ctx.model.updateMatrixWorld(true);
    parts = new Map();
    for (const [suffix, childSuffix, radius] of SEGMENTS) {
      const bone = ctx.findBone(suffix);
      if (!bone) continue;
      const child = childSuffix ? ctx.findBone(childSuffix) : null;
      const a = bone.getWorldPosition(new THREE.Vector3());
      const b = child ? child.getWorldPosition(new THREE.Vector3())
                      : a.clone().add(new THREE.Vector3(0, 0.16, 0));
      const dir = b.clone().sub(a);
      const len = Math.max(dir.length(), 0.08);
      const mid = a.clone().add(b).multiplyScalar(0.5);
      const bodyQ = new THREE.Quaternion().setFromUnitVectors(UP, dir.clone().normalize());
      const half = Math.max(len / 2 - radius, 0.02);

      const body = world.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic()
          .setTranslation(mid.x, mid.y, mid.z)
          .setRotation({ x: bodyQ.x, y: bodyQ.y, z: bodyQ.z, w: bodyQ.w })
          .setLinearDamping(0.8).setAngularDamping(1.5)
          .setCcdEnabled(true)
      );
      world.createCollider(
        RAPIER.ColliderDesc.capsule(half, radius).setDensity(1200).setFriction(0.9).setRestitution(0.0),
        body
      );

      // offsets so we can rebuild the bone's world transform from the body's
      const boneWQ = bone.getWorldQuaternion(new THREE.Quaternion());
      const qOff = bodyQ.clone().invert().multiply(boneWQ);
      const pOff = a.clone().sub(mid).applyQuaternion(bodyQ.clone().invert());
      parts.set(suffix, { body, bone, qOff, pOff, len });
    }

    for (const [childSeg, parentSeg] of LINKS) {
      const c = parts.get(childSeg);
      const p = parts.get(parentSeg);
      if (!c || !p) continue;
      const anchorW = c.bone.getWorldPosition(new THREE.Vector3());
      const la = toLocal(anchorW, c.body);
      const lb = toLocal(anchorW, p.body);
      world.createImpulseJoint(RAPIER.JointData.spherical(la, lb), c.body, p.body, true);
    }

    // a gentle nudge to break symmetry; gravity does the flopping (limb masses are tiny)
    const hips = parts.get('Hips');
    if (hips) hips.body.setLinvel({ x: (Math.random() - 0.5) * 2.5, y: 0.5, z: (Math.random() - 0.5) * 2.5 }, true);
    ctx.status('ragdoll: flopped — drag him around');
  }

  function toLocal(worldPos, body) {
    const t = body.translation();
    const r = body.rotation();
    return v.copy(worldPos).sub(new THREE.Vector3(t.x, t.y, t.z))
      .applyQuaternion(q.set(r.x, r.y, r.z, r.w).invert()).clone();
  }

  function applyToBones() {
    // top-down so parent world quats are current when children convert to local
    for (const [suffix] of SEGMENTS) {
      const part = parts.get(suffix);
      if (!part) continue;
      const { body, bone, qOff, pOff } = part;
      const r = body.rotation();
      const bodyQ = new THREE.Quaternion(r.x, r.y, r.z, r.w);
      const boneWQ = bodyQ.clone().multiply(qOff);
      bone.parent.updateWorldMatrix(true, false);
      const pq = bone.parent.getWorldQuaternion(new THREE.Quaternion()).invert();
      bone.quaternion.copy(pq.multiply(boneWQ));
      if (suffix === 'Hips') {
        const t = body.translation();
        const posW = new THREE.Vector3(t.x, t.y, t.z).add(pOff.clone().applyQuaternion(bodyQ));
        bone.position.copy(bone.parent.worldToLocal(posW));
      }
    }
  }

  // ---- mouse drag ----
  function pickPart(ev) {
    ray.setFromCamera(
      { x: (ev.clientX / innerWidth) * 2 - 1, y: -(ev.clientY / innerHeight) * 2 + 1 },
      ctx.camera
    );
    let best = null;
    for (const [, part] of parts) {
      const t = part.body.translation();
      const p = new THREE.Vector3(t.x, t.y, t.z);
      const d = ray.ray.distanceToPoint(p);
      if (d < 0.28) {
        const along = p.clone().sub(ray.ray.origin).dot(ray.ray.direction);
        if (!best || along < best.along) best = { part, along, d };
      }
    }
    return best;
  }

  addEventListener('pointerdown', (ev) => {
    if (ctx.mode !== 'ragdoll' || !parts || ev.button !== 0) return;
    const hit = pickPart(ev);
    if (hit) {
      drag = { part: hit.part, dist: hit.along };
      ctx.controls.enabled = false;
    }
  });
  addEventListener('pointermove', (ev) => {
    if (!drag) return;
    ray.setFromCamera(
      { x: (ev.clientX / innerWidth) * 2 - 1, y: -(ev.clientY / innerHeight) * 2 + 1 },
      ctx.camera
    );
    drag.target = ray.ray.origin.clone().add(ray.ray.direction.clone().multiplyScalar(drag.dist));
  });
  addEventListener('pointerup', () => {
    if (drag) { drag = null; ctx.controls.enabled = true; }
  });

  return {
    update(dt) {
      if (!world || !parts) return;
      if (drag && drag.target) {
        const t = drag.part.body.translation();
        drag.part.body.setLinvel({
          x: (drag.target.x - t.x) * 10,
          y: (drag.target.y - t.y) * 10,
          z: (drag.target.z - t.z) * 10,
        }, true);
      }
      acc += dt;
      while (acc >= STEP) { world.step(); acc -= STEP; }
      applyToBones();
    },
    enter() { build().catch((e) => { console.error(e); ctx.status('ragdoll failed: ' + e.message); }); },
    exit() {
      if (world) { world.free(); world = null; parts = null; }
      if (drag) { drag = null; ctx.controls.enabled = true; }
    },
  };
}
