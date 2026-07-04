// getz physical puppet — kinetic retargeting lite (PhysCap-family idea, browser-grade).
// The kinematic solve runs first each frame; this layer then makes a rapier body-chain CHASE
// that pose with PD torques and writes the physics result back onto the bones. The pelvis is
// a kinematic body pinned to the tracked hips (stability anchor); every limb is dynamic, so
// gravity, momentum and floor contact filter tracker jitter into weighted motion.
import * as THREE from 'three';
import { SEGMENTS, LINKS } from './ragdoll.js';

const STEP = 1 / 60;
const KP = 14;        // orientation-chase strength (torque impulse per rad)
const KD = 1.6;       // angular damping toward target
const MAX_T = 2.2;    // torque impulse clamp — a safety leash, not a style choice

export function initPhysPuppet(ctx) {
  let RAPIER = null;
  let world = null;
  let parts = null;
  let acc = 0;

  const q = new THREE.Quaternion();
  const q2 = new THREE.Quaternion();
  const v = new THREE.Vector3();
  const UP = new THREE.Vector3(0, 1, 0);

  async function build() {
    if (!RAPIER) {
      ctx.status('physical puppet: loading physics ...');
      RAPIER = (await import('@dimforge/rapier3d-compat')).default;
      await RAPIER.init();
    }
    world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    world.numSolverIterations = 8;
    // groups: ground = membership 0x0001 (collides with all); body parts = membership 0x0002,
    // filter 0x0001 -> parts collide with the GROUND ONLY. Adjacent capsules overlap at every
    // joint by construction; letting them collide was the constant contact-fight = the jitter.
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(20, 1, 20).setTranslation(0, -1, 0)
        .setCollisionGroups(0x0001ffff)
    );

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

      const isPelvis = suffix === 'Hips';
      const desc = (isPelvis ? RAPIER.RigidBodyDesc.kinematicPositionBased()
                             : RAPIER.RigidBodyDesc.dynamic())
        .setTranslation(mid.x, mid.y, mid.z)
        .setRotation({ x: bodyQ.x, y: bodyQ.y, z: bodyQ.z, w: bodyQ.w })
        .setLinearDamping(1.2).setAngularDamping(2.0)
        .setCcdEnabled(true);
      const body = world.createRigidBody(desc);
      world.createCollider(
        RAPIER.ColliderDesc.capsule(half, radius).setDensity(1100).setFriction(0.9).setRestitution(0)
          .setCollisionGroups(0x00020001),   // parts hit the ground, never each other
        body
      );
      const boneWQ = bone.getWorldQuaternion(new THREE.Quaternion());
      const qOff = bodyQ.clone().invert().multiply(boneWQ);      // boneW = bodyQ * qOff
      const pOff = a.clone().sub(mid).applyQuaternion(bodyQ.clone().invert());
      parts.set(suffix, { body, bone, child, qOff, pOff, isPelvis });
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
    ctx.status('physical puppet ON — limbs have weight now');
  }

  function toLocal(worldPos, body) {
    const t = body.translation();
    const r = body.rotation();
    return v.copy(worldPos).sub(new THREE.Vector3(t.x, t.y, t.z))
      .applyQuaternion(q.set(r.x, r.y, r.z, r.w).invert()).clone();
  }

  // called AFTER the kinematic retarget posed the bones for this frame
  function track(dt) {
    if (!world || !parts) return;
    ctx.model.updateMatrixWorld(true);

    // read this frame's kinematic pose as the target set, then drive bodies toward it
    for (const [suffix, part] of parts) {
      const { body, bone, child, qOff, isPelvis } = part;
      const a = bone.getWorldPosition(new THREE.Vector3());
      const b = child ? child.getWorldPosition(new THREE.Vector3())
                      : a.clone().add(new THREE.Vector3(0, 0.16, 0));
      const mid = a.clone().add(b).multiplyScalar(0.5);
      const boneWQ = bone.getWorldQuaternion(new THREE.Quaternion());
      const bodyTargetQ = boneWQ.multiply(qOff.clone().invert());

      if (isPelvis) {
        body.setNextKinematicTranslation({ x: mid.x, y: mid.y, z: mid.z });
        body.setNextKinematicRotation({ x: bodyTargetQ.x, y: bodyTargetQ.y, z: bodyTargetQ.z, w: bodyTargetQ.w });
        continue;
      }
      const r = body.rotation();
      q.set(r.x, r.y, r.z, r.w);
      q2.copy(bodyTargetQ).multiply(q.invert());                  // error rotation
      if (q2.w < 0) { q2.x *= -1; q2.y *= -1; q2.z *= -1; q2.w *= -1; }
      const angle = 2 * Math.acos(Math.min(1, q2.w));
      let ax = q2.x, ay = q2.y, az = q2.z;
      const s = Math.sqrt(Math.max(1 - q2.w * q2.w, 1e-9));
      ax /= s; ay /= s; az /= s;
      const av = body.angvel();
      const tx = ax * angle * KP * dt - av.x * KD * dt;
      const ty = ay * angle * KP * dt - av.y * KD * dt;
      const tz = az * angle * KP * dt - av.z * KD * dt;
      const m = Math.hypot(tx, ty, tz);
      const cl = m > MAX_T ? MAX_T / m : 1;
      body.applyTorqueImpulse({ x: tx * cl, y: ty * cl, z: tz * cl }, true);
    }

    acc += dt;
    while (acc >= STEP) { world.step(); acc -= STEP; }

    // write physics back onto the bones (pelvis stays kinematic = already correct)
    for (const [suffix, part] of parts) {
      if (part.isPelvis) continue;
      const { body, bone, qOff } = part;
      const r = body.rotation();
      const bodyQ = new THREE.Quaternion(r.x, r.y, r.z, r.w);
      const boneWQ = bodyQ.multiply(qOff);
      bone.parent.updateWorldMatrix(true, false);
      const pInv = bone.parent.getWorldQuaternion(new THREE.Quaternion()).invert();
      bone.quaternion.copy(pInv.multiply(boneWQ));
    }
  }

  function destroy() {
    if (world) { world.free(); world = null; parts = null; }
  }

  return {
    async setEnabled(on) {
      destroy();
      if (on) await build();
      else ctx.status('physical puppet off');
    },
    track,
    get active() { return !!world; },
    destroy,
  };
}
