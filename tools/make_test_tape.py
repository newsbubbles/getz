"""Synthesize a getz-tape-v1 JSON by sampling one of guard.glb's own clips in Blender.
Produces EXACTLY what the browser recorder exports (bone local quats [x,y,z,w] three-style +
hips local position per frame), so the tape->anim bridge can be end-to-end proven without a
browser session. Run via riggs blender_runner. Args: {"clip": "jig", "seconds": 3, "out": path}
"""
import json
import sys

import bpy

RESULT_BEGIN = "RIGGS_RESULT_BEGIN"
RESULT_END = "RIGGS_RESULT_END"

args = json.loads(sys.argv[sys.argv.index("--") + 1]) if "--" in sys.argv else {}
CLIP = args.get("clip", "jig")
SECONDS = float(args.get("seconds", 3))
OUT = args.get("out", "D:/getz/testdata/test_tape.json")
GLB = args.get("glb", "D:/getz/public/guard.glb")
FPS = 30

result = {"ok": False}
try:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=GLB)
    arm = next(o for o in bpy.data.objects if o.type == "ARMATURE")
    act = bpy.data.actions.get(CLIP)
    if act is None:
        raise RuntimeError("clip not found: %s (have: %s)" % (CLIP, [a.name for a in bpy.data.actions]))
    if arm.animation_data is None:
        arm.animation_data_create()
    arm.animation_data.action = act

    scene = bpy.context.scene
    scene.render.fps = FPS
    f0, f1 = act.frame_range
    n = min(int(SECONDS * FPS), max(int(f1 - f0), 2))

    bone_names = [pb.name for pb in arm.pose.bones]
    hips = next((nm for nm in bone_names if nm.endswith("Hips")), None)

    frames = []
    for i in range(n):
        scene.frame_set(int(f0) + i)
        bpy.context.view_layer.update()
        q = []
        p = [0, 0, 0]
        for pb in arm.pose.bones:
            m = (pb.parent.matrix.inverted() @ pb.matrix) if pb.parent else pb.matrix.copy()
            loc, rot, _ = m.decompose()
            q.extend([round(rot.x, 5), round(rot.y, 5), round(rot.z, 5), round(rot.w, 5)])
            if pb.name == hips:
                p = [round(loc.x, 5), round(loc.y, 5), round(loc.z, 5)]
        frames.append({"t": round(i / FPS, 4), "p": p, "q": q})

    tape = {"format": "getz-tape-v1", "boneNames": bone_names,
            "duration": frames[-1]["t"], "frames": frames}
    with open(OUT, "w") as f:
        json.dump(tape, f)
    result.update({"ok": True, "out": OUT, "bones": len(bone_names), "frames": len(frames),
                   "duration": tape["duration"], "hips": hips})
except Exception as e:
    import traceback
    result["error"] = str(e)
    result["traceback"] = traceback.format_exc()[-500:]

print(RESULT_BEGIN)
print(json.dumps(result))
print(RESULT_END)
