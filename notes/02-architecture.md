# getz — architecture

## Stack (all local, no accounts)
- **Vite + three.js** — scene, GLTFLoader, AnimationMixer (clip play/loop/crossfade/scrub).
- **@dimforge/rapier3d-compat** — ragdoll physics (WASM, no native deps).
- **@mediapipe/tasks-vision** — PoseLandmarker (33 landmarks) from webcam/video, in-browser,
  Apache-2.0 (the taint-free tier from datastorm/notes/npc/diy-mocap.md).
- Plain JS, no framework. One page, side panel of controls.

## The asset: guard.glb
One GLB bundling the guard mesh + Mixamo skeleton + ALL baked clips as named actions
(walk, zombie, run, jig, taunt). Built by `tools/export_guard_glb.py` (headless bpy, riggs
blender_runner pattern): import Guard_walk_relaxed.fbx as the base (mesh+rig+walk action),
then import each other clip FBX, steal its action (identical rig -> actions transfer by name),
delete the duplicate objects, export GLB with export_animation_mode='ACTIONS'.
Textures: pass 2 (steal the guard_base.glb material). Grey clay first.

## Modes (mutually exclusive drivers of the same skeleton)
1. **CLIPS** — AnimationMixer plays named actions. Controls: select, play/pause, loop, speed,
   scrub, crossfade time.
2. **RAGDOLL** — ~11 rapier bodies (head, chest, pelvis, 2x upper/lower arm, 2x thigh/calf)
   with capsule colliders + spherical/revolute joints, built FROM the current pose. Bones then
   copy body transforms each frame. Toggle ON: impulse-kick + gravity takes it. Drag: raycast ->
   spring to cursor. OFF: crossfade from ragdoll pose back into a clip ("get up" = blend, lo-fi).
3. **PUPPET** — PoseLandmarker on webcam/video element -> world landmarks -> per-limb direction
   vectors -> bone rotations (arms, legs, spine, head; fingers ignored). Smoothing: one-euro or
   simple lerp. This is deliberately VTuber-grade, not mocap-grade.

## RECORDER (works over any mode)
Every frame, sample local quaternions (+ hips pos) of the driven bones -> ring buffer.
Record/stop/play/loop like a tape deck. Playback = a 4th driver replaying samples.
Export: JSON {fps, bones[], frames[][]} download. (BVH export later -> feeds riggs directly.)

## File layout
- public/guard.glb            the character (built artifact, committed)
- src/main.js                 boot, scene, loop, mode switch
- src/clips.js                mixer + clip UI
- src/ragdoll.js              rapier bodies/joints <-> bones
- src/puppet.js               mediapipe -> bones
- src/recorder.js             tape deck + JSON export
- tools/export_guard_glb.py   bpy: FBX clips -> one GLB

## Milestones
- **M1 (slice):** guard.glb loads, clips play/loop/scrub/speed, crossfade. <- build first
- **M2:** recorder over clips (record/playback/loop/export JSON).
- **M3:** ragdoll toggle + mouse drag + get-up blend.
- **M4:** puppet from webcam, then from uploaded video file.
- **M5:** BVH export of recordings (riggs ingest); textures; polish.
