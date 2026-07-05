# The bridge: browser tape -> the game (M5)

Closes the loop: puppet/record a performance in getz -> it becomes a real AnimSequence on the
DATASTORM guard's skeleton in UE. Proven end-to-end 2026-07-05 with a synthetic tape (the jig
clip sampled into recorder format, so the browser and bpy paths share one format: getz-tape-v1).

## The three steps

1. **Record in getz** (any mode: puppet from video/webcam, clips, ragdoll) -> SAVE
   -> downloads `getz_tape.json` (format: boneNames[], frames[{t, p:hipsLocal, q:flatQuats}]).

2. **Tape -> FBX (+BVH)** — Blender headless, seconds:
   ```
   cd D:\riggs
   python src/riggs/blender_runner.py D:/getz/tools/tape_to_anim.py ^
     "{\"tape\":\"TAPE.json\",\"fbx\":\"OUT.fbx\",\"bvh\":\"OUT.bvh\"}"
   ```
   Replays the tape onto guard.glb's own rig (matrix_basis = rest^-1 @ tape_local — the exact
   three.js convention), resamples to 30fps, exports with the proven riggs->UE settings, then
   SELF-VERIFIES by re-importing the FBX and confirming a leg bone moves. The BVH is the
   universal artifact (any DCC, and riggs' generic retarget can put it on OTHER skeletons).

3. **FBX -> UE** — write the clip list and run the importer headless (editor must be closed):
   ```
   D:\datastorm\npc\anim_import_args.json:  {"clips": [["MyTapeName", "OUT.fbx"]]}
   UnrealEditor-Cmd <uproj> -run=pythonscript -script=D:/datastorm/tools/ue/import_guard_anims.py ...
   ```
   Asset lands in /Game/RiggsWalk/Anims/<Name>_Anim on SK_GuardWalk's skeleton. The pawn's
   runtime anim-space correction (yaw -90, roll +90) applies to every clip from this pipe, so
   it plays upright. Wire into DatastormGuard.cpp clip slots (or future AnimBP) like any clip.

## Format notes
- Tape hips position is bone-local (armature units, cm-scale on this rig) — tape_to_anim
  handles it; nothing to convert browser-side.
- Variable-dt tapes are fine: the bridge slerps onto a fixed 30fps grid.
- make_test_tape.py generates a synthetic tape from any bundled clip — the no-browser
  regression test for the whole bridge.

## Honest caveats
- Puppet recordings inherit puppet quality (VTuber-grade, no foot-lock during capture).
  Grounding/foot-lock DURING RECORDING helps; a cleanup pass (riggs' planned foot-contact
  locking) is the real fix before game use of raw performances.
- Loops: tapes are not loop-authored. For cycles, record a few extra seconds and trim/loop
  later (or add loop-blend to the bridge — future).
