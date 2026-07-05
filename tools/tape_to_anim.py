"""THE BRIDGE: getz tape JSON -> baked FBX (+ BVH) on the guard's own rig.

Loads guard.glb (the SAME skeleton the browser recorded), replays the tape onto the pose
bones (matrix_basis = rest_local^-1 @ tape_local — identical convention to three.js, where
tape localQ = rest * basis), keyframes at a fixed fps, exports:
  - FBX (mesh+rig+anim, the proven riggs->UE settings) -> import_guard_anims.py -> UE
  - BVH (universal artifact, optional)
Then SELF-VERIFIES: fresh scene, re-import the FBX, confirm a leg bone actually moves.

Run via riggs blender_runner. Args:
  {"tape": t.json, "fbx": out.fbx, "bvh": out.bvh|null, "glb": guard.glb, "fps": 30}
"""
import json
import sys

import bpy
from mathutils import Matrix, Quaternion, Vector

RESULT_BEGIN = "RIGGS_RESULT_BEGIN"
RESULT_END = "RIGGS_RESULT_END"

args = json.loads(sys.argv[sys.argv.index("--") + 1]) if "--" in sys.argv else {}
TAPE = args["tape"]
FBX = args["fbx"]
BVH = args.get("bvh")
GLB = args.get("glb", "D:/getz/public/guard.glb")
FPS = int(args.get("fps", 30))

result = {"ok": False, "tape": TAPE}
try:
    with open(TAPE) as f:
        tape = json.load(f)
    names = tape["boneNames"]
    frames = tape["frames"]
    if len(frames) < 2:
        raise RuntimeError("tape has <2 frames")
    duration = tape.get("duration") or frames[-1]["t"]

    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=GLB)
    arm = next(o for o in bpy.data.objects if o.type == "ARMATURE")
    # drop bundled clips: this file's action should be the tape only
    if arm.animation_data:
        arm.animation_data_clear()

    # rest local matrices (parent space) — same bind the browser skeleton uses (same file)
    rest = {}
    for b in arm.data.bones:
        m = (b.parent.matrix_local.inverted() @ b.matrix_local) if b.parent else b.matrix_local.copy()
        rest[b.name] = m
    hips = next((nm for nm in names if nm.endswith("Hips")), None)

    def tape_at(t):
        """slerp/lerp tape sample at time t -> (quats list per bone idx, hips p)"""
        if t <= frames[0]["t"]:
            fr = frames[0]
            return fr["q"], fr["p"]
        for i in range(1, len(frames)):
            if frames[i]["t"] >= t:
                a, b = frames[i - 1], frames[i]
                k = (t - a["t"]) / max(b["t"] - a["t"], 1e-6)
                q = []
                for j in range(len(names)):
                    qa = Quaternion((a["q"][j * 4 + 3], a["q"][j * 4], a["q"][j * 4 + 1], a["q"][j * 4 + 2]))
                    qb = Quaternion((b["q"][j * 4 + 3], b["q"][j * 4], b["q"][j * 4 + 1], b["q"][j * 4 + 2]))
                    q.append(qa.slerp(qb, k))
                p = [a["p"][d] + (b["p"][d] - a["p"][d]) * k for d in range(3)]
                return q, p
        fr = frames[-1]
        return fr["q"], fr["p"]

    def as_quats(flat_or_list):
        """normalize tape_at output: either pre-made Quaternions or a flat three-style array"""
        if flat_or_list and isinstance(flat_or_list[0], Quaternion):
            return flat_or_list
        return [Quaternion((flat_or_list[j * 4 + 3], flat_or_list[j * 4],
                            flat_or_list[j * 4 + 1], flat_or_list[j * 4 + 2]))
                for j in range(len(names))]

    scene = bpy.context.scene
    scene.render.fps = FPS
    n_out = max(int(duration * FPS), 2)
    scene.frame_start = 1
    scene.frame_end = n_out

    pbones = {pb.name: pb for pb in arm.pose.bones}
    for pb in arm.pose.bones:
        pb.rotation_mode = "QUATERNION"

    for fidx in range(n_out):
        t = fidx / FPS
        raw_q, p = tape_at(t)
        quats = as_quats(raw_q)
        scene.frame_set(fidx + 1)
        for j, nm in enumerate(names):
            pb = pbones.get(nm)
            rm = rest.get(nm)
            if pb is None or rm is None:
                continue
            loc = Vector(p) if nm == hips else rm.to_translation()
            m_tape = Matrix.LocRotScale(loc, quats[j], None)
            pb.matrix_basis = rm.inverted() @ m_tape
            pb.keyframe_insert("rotation_quaternion", frame=fidx + 1)
            if nm == hips:
                pb.keyframe_insert("location", frame=fidx + 1)

    # export FBX (proven settings) — armature + meshes
    bpy.ops.object.select_all(action="DESELECT")
    arm.select_set(True)
    for o in bpy.data.objects:
        if o.type == "MESH":
            o.select_set(True)
    bpy.context.view_layer.objects.active = arm
    bpy.ops.export_scene.fbx(filepath=FBX, use_selection=True,
                             add_leaf_bones=False, bake_anim=True,
                             bake_anim_use_all_bones=True, object_types={"ARMATURE", "MESH"})
    result["fbx"] = FBX

    if BVH:
        bpy.context.view_layer.objects.active = arm
        bpy.ops.export_anim.bvh(filepath=BVH, frame_start=1, frame_end=n_out)
        result["bvh"] = BVH

    # ---- self-verify: fresh scene, re-import the FBX, prove a leg bone moves ----
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.fbx(filepath=FBX)
    varm = next(o for o in bpy.data.objects if o.type == "ARMATURE")
    leg = next((pb for pb in varm.pose.bones if pb.name.endswith("LeftUpLeg")), None)
    scene = bpy.context.scene
    scene.frame_set(1)
    bpy.context.view_layer.update()
    m1 = leg.matrix.copy() if leg else None
    scene.frame_set(max(2, n_out // 2))
    bpy.context.view_layer.update()
    m2 = leg.matrix.copy() if leg else None
    moved = bool(m1 and m2) and max(
        abs(a - b) for r1, r2 in zip(m1, m2) for a, b in zip(r1, r2)) > 1e-4
    result.update({"ok": moved, "frames": n_out, "fps": FPS, "verify_leg_moved": moved})
except Exception as e:
    import traceback
    result["error"] = str(e)
    result["traceback"] = traceback.format_exc()[-600:]

print(RESULT_BEGIN)
print(json.dumps(result))
print(RESULT_END)
