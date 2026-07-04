"""Bundle the riggs guard + all baked clips into one guard.glb for getz (three.js).

Base = Guard_walk_relaxed.fbx (mesh + Mixamo rig + walk action). Then each extra clip FBX is
imported, its action stolen (identical skeleton -> channels match), and its duplicate objects
deleted. All actions are stashed as NLA strips on the base armature so the glTF exporter's
ACTIONS mode emits each as a named animation. Grey clay (textures = pass 2).

Run via riggs' blender_runner:
  python D:/riggs/src/riggs/blender_runner.py D:/getz/tools/export_guard_glb.py '{}'
"""
import json
import sys

import bpy

RESULT_BEGIN = "RIGGS_RESULT_BEGIN"
RESULT_END = "RIGGS_RESULT_END"

BASE = ("walk", "D:/riggs/out/motion/Guard_walk_relaxed.fbx")
EXTRAS = [
    ("zombie", "D:/riggs/out/motion/Guard_walk.fbx"),   # the scarecrow classic
    ("jig", "D:/riggs/out/motion/Guard_jig.fbx"),
    ("taunt", "D:/riggs/out/motion/Guard_taunt.fbx"),
]
OUT = "D:/getz/public/guard.glb"

result = {"ok": False, "clips": []}
try:
    bpy.ops.wm.read_factory_settings(use_empty=True)

    # --- base: mesh + rig + walk ---
    bpy.ops.import_scene.fbx(filepath=BASE[1])
    arm = next(o for o in bpy.data.objects if o.type == "ARMATURE")
    base_act = arm.animation_data.action if arm.animation_data else None
    if base_act is None:
        acts = list(bpy.data.actions)
        base_act = acts[-1] if acts else None
    if base_act is None:
        raise RuntimeError("base import produced no action")
    base_act.name = BASE[0]
    result["clips"].append(BASE[0])

    def stash(action):
        if arm.animation_data is None:
            arm.animation_data_create()
        tr = arm.animation_data.nla_tracks.new()
        tr.name = action.name
        tr.strips.new(action.name, 0, action)
        tr.mute = True

    stash(base_act)

    # --- extras: steal action, delete dup objects ---
    for name, path in EXTRAS:
        before_obj = set(bpy.data.objects)
        before_act = set(bpy.data.actions)
        try:
            bpy.ops.import_scene.fbx(filepath=path)
        except Exception as e:
            result["clips"].append(name + ":IMPORT_FAIL:" + str(e)[:60])
            continue
        new_acts = [a for a in bpy.data.actions if a not in before_act]
        new_objs = [o for o in bpy.data.objects if o not in before_obj]

        def n_curves(a):  # Blender 5 layered actions moved fcurves under layers/strips/channelbags
            try:
                return len(a.fcurves)
            except AttributeError:
                n = 0
                for layer in a.layers:
                    for strip in layer.strips:
                        for cb in strip.channelbags:
                            n += len(cb.fcurves)
                return n

        # pick the action with the most keyframed channels (multi-take FBXs bring stubs too)
        new_acts.sort(key=n_curves, reverse=True)
        if new_acts:
            act = new_acts[0]
            act.name = name
            stash(act)
            result["clips"].append(name)
            for a in new_acts[1:]:
                bpy.data.actions.remove(a)
        else:
            result["clips"].append(name + ":NO_ACTION")
        for o in new_objs:
            bpy.data.objects.remove(o, do_unlink=True)

    # keep the walk as the active action so something plays by default
    arm.animation_data.action = base_act

    # --- export GLB with every stashed action as a named animation ---
    bpy.ops.export_scene.gltf(
        filepath=OUT, export_format="GLB",
        export_animation_mode="ACTIONS",
        export_skins=True, export_animations=True,
    )
    import os
    result["ok"] = os.path.isfile(OUT)
    result["size"] = os.path.getsize(OUT) if result["ok"] else 0
    result["out"] = OUT
except Exception as e:
    import traceback
    result["error"] = str(e)
    result["traceback"] = traceback.format_exc()[-600:]

print(RESULT_BEGIN)
print(json.dumps(result))
print(RESULT_END)
