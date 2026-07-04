# getz — vision

A browser animation playground for riggs-rigged characters. Named for Leo Getz (Lethal Weapon,
same family as riggs/murtaugh): "whatever you want, Leo gets."

## What it is
Load the DATASTORM guard (or any riggs character) in the browser and PLAY with it:
- play/loop/scrub/crossfade its baked clips (walk, run, jig, taunt, zombie-walk)
- ragdoll it (physics toggle, flop, drag it around, let it get up)
- puppet it from VIDEO: webcam or an uploaded clip drives the skeleton live (browser pose
  tracking), VTuber-style
- RECORD any of the above as a new clip: run it back, loop it, save it

## Why it matters beyond fun
The record path makes getz a **license-clean DIY mocap studio**: MediaPipe pose (Apache-2.0,
in-browser, taint-free per notes/npc/diy-mocap.md in datastorm) -> guard bones -> recorded clip ->
export -> riggs pipe -> the game. The toy is the capture tool. It also dogfoods every riggs
character end to end (visual QA of rigs + clips without opening Blender or UE).

## Principles
- lo-fi first (feedback_lofi_demo): prove each mechanic in the dumbest form that reads.
- local + account-free: no cloud, no logins. Runs on an 8GB 1080.
- everything exportable: recorded clips leave as data (JSON now, BVH later), no lock-in.
