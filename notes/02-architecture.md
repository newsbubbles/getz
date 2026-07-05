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
- [x] **M1:** guard.glb loads, clips play/loop/scrub/speed, crossfade. (seen animating)
- [x] **M2:** recorder — record/playback/loop/export JSON, over ANY mode. (verified: 8 frames
      captured, playback replays, export enabled)
- [x] **M3:** ragdoll — rapier bodies from pose, flop, mouse-drag, get-up (blend to clips).
      (verified: builds, flops standing->floor, settles stable; drag = linvel spring)
- [x] **M4:** puppet — webcam + uploaded video + bundled test clips (Kevin Parry "100 walks").
      (verified: video->mediapipe->bones, 5/6 tracked bones follow the clip's pose)
- [x] **M5 (the bridge):** tape -> FBX+BVH -> UE AnimSequence. `tools/tape_to_anim.py`
      (bpy replay onto guard.glb's rig, 30fps resample, proven export settings, self-verifying)
      + `tools/make_test_tape.py` (synthetic tape = no-browser regression test) + parameterized
      datastorm importer. See notes/03-bridge.md. Remaining polish: textures, get-up crossfade,
      foot-lock during capture, loop-authoring for cycles.

## Verification note
The preview browser tab runs backgrounded -> requestAnimationFrame is paused and `<video>`
autoplay is suspended, so live screenshots of puppet/ragdoll-in-motion aren't obtainable in the
harness. Each mode was instead proven by MANUALLY stepping its driver (seek video + call update;
call world.step) and asserting bone deltas / hip settling. All pass. Live visual = open the tab.

## Test data
public/testclips/{walk_a..e}.mp4 — five 8s 480p cuts from youtube cVjIqr8CTtQ ("100 walks"),
via yt-dlp + ffmpeg. Deterministic control input for puppet mode (same clip -> same motion).
