<div align="center">

# getz

### _"Whatever you want, Leo gets."_

**A browser playground and mocap studio for rigged characters: play clips, ragdoll them, puppet them from any video or your webcam, record it all, and ship it into your game.**

No accounts, no cloud, no subscriptions. Every model file is served from `public/`, everything runs on your GPU in a tab.

</div>

---

## What it does

Load a rigged character (the bundled guard is riggs-rigged, Mixamo skeleton) and drive its ONE skeleton four ways:

- **CLIPS** — play the baked animations: crossfade, loop, scrub, speed.
- **PUPPET** — the headline. A webcam, an uploaded video file, or a bundled test clip drives the
  full skeleton live in the browser: pelvis (yaw + clamped tilt), spine, clavicles
  (shrugs/hunches via a virtual-sternum reference), all four limbs, head gaze (nose+ears basis,
  neck/head split), and **thirty finger joints** (hand tracking on wrist-guided crops).
  Anatomical swing-twist limits keep wrists from doing 360s and fingers bending one way only.
  Occluded limbs are inferred by **ghost limbs**: gait-phase time shift of the opposite limb's
  own motion, falling back to kinematic decay into gravity-neutral. Foot grounding keeps the
  weight honest.
- **RAGDOLL** — flop the character into physics (rapier), drag it around by any limb, stand it
  back up.
- **THE TAPE DECK** — record the bone stream from *any* mode, loop it back, export it.

## The bridge (tape → your game)

A recorded tape leaves the browser as JSON and becomes a real engine asset:

```
getz tape  →  tools/tape_to_anim.py (headless Blender)  →  FBX + BVH  →  UE AnimSequence
```

The bridge replays the tape onto the character's own rig, resamples to 30fps, exports with
game-proven settings, and self-verifies by re-importing its own output. The BVH is the
universal artifact for any DCC. See `notes/03-bridge.md` for the three-step recipe.

## Quickstart

```bash
git clone git@github.com:newsbubbles/getz.git && cd getz
npm install
npm run dev        # http://localhost:5178
```

Open the PUPPET tab and pick a bundled test clip, or hit USE WEBCAM and wave at your character.
Hit REC, do something, hit PLAY. That's the loop.

## Stack

[three.js](https://threejs.org/) (scene + animation), [Rapier](https://rapier.rs/) (ragdoll physics, WASM),
[MediaPipe Tasks](https://ai.google.dev/edge/mediapipe/solutions/guide) pose + hand landmarkers
(Apache-2.0, running locally — the `.task` models and WASM are vendored in `public/`, nothing
phones home). Vite, plain JS, no framework.

## The family

getz is the third of three Lethal Weapon siblings that take an AI-generated mesh all the way to
a living game character:

| project | job |
|---|---|
| [**riggs**](https://github.com/newsbubbles/riggs) | auto-rig + auto-weight any humanoid mesh (ML riggers on cloud GPUs, deterministic validation) |
| [**murtaugh**](https://github.com/newsbubbles/murtaugh) | automatic UV unwrapping through deterministic engines and hard quality metrics |
| **getz** | make it move: play, puppet, capture, and bridge animation into the game |

Riggs rigs it, Murtaugh unwraps it, Getz gets it moving.

## License

MIT (see [LICENSE](LICENSE)). The bundled MediaPipe models and WASM carry their own Apache-2.0
license; the bundled test clips are cuts from Kevin Parry's "100 walks" video and are test data
only — don't ship them.

---

<div align="center"><sub>Named after Leo Getz. Whatever you want to animate, Getz gets.</sub></div>
