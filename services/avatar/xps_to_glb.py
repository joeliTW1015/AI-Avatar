"""Convert an XNALara/XPS .mesh.ascii (game rip with a facial rig) into a GLB ready for VRM.

Run headless:  blender -b --factory-startup --python xps_to_glb.py -- <in.mesh.ascii> <out.glb>

Steps: import skeleton + meshes + textures, re-pose A-pose to T-pose (VRM animations assume a
T-pose rest), then pose the game's own face bones into each VRM expression and bake them as
shape keys, and export. Tune expressions in the EXPRESSIONS table below.
"""

import math
import os
import sys

import bpy
from mathutils import Matrix, Vector

argv = sys.argv[sys.argv.index("--") + 1 :]
SRC, OUT = argv[0], argv[1]
TEX_DIR = os.path.dirname(SRC)

# ---------------------------------------------------------------- expression table
# Offsets are in metres in Blender armature space (+X character's left, -Y forward, +Z up).
# "rot" rotates a bone about its own head around a world axis, in degrees.
MOUTH_CORNERS = ("FaceMouthCornerBase_L", "FaceMouthCornerBase_R")
LIPS_OUT = ("Bip_FaceLipMiUpOut", "Bip_FaceLipEdgeOut_L", "Bip_FaceLipEdgeOut_R", "Bip_FaceLipRoll1Out_L",
            "Bip_FaceLipRoll1Out_R", "Bip_FaceLipMiLoOut", "Bip_FaceLipBumpLoOut_L", "Bip_FaceLipBumpLoOut_R")


def side_move(names, dx, dy=0.0, dz=0.0):
    """Mirror dx for _R bones so positive dx means 'outward'."""
    out = {}
    for n in names:
        sx = -1 if n.endswith("_R") else 1
        out[n] = ("move", (dx * sx, dy, dz))
    return out


def jaw(deg):
    return {"Jaw": ("rot", ("X", deg))}


EXPRESSIONS = {
    "aa": {**jaw(15)},
    "ih": {**jaw(7), **side_move(MOUTH_CORNERS, 0.003, 0, 0.001)},
    "ou": {**jaw(6), **side_move(MOUTH_CORNERS, -0.006, -0.003), **{n: ("move", (0, -0.003, 0)) for n in LIPS_OUT}},
    "ee": {**jaw(5), **side_move(MOUTH_CORNERS, 0.006, 0.001, 0.001)},
    "oh": {**jaw(11), **side_move(MOUTH_CORNERS, -0.004, -0.002), **{n: ("move", (0, -0.002, 0)) for n in LIPS_OUT}},
    "happy": {
        **side_move(MOUTH_CORNERS, 0.004, 0.002, 0.008),
        **side_move(("Bip_FaceCheekFront00_L", "Bip_FaceCheekFront00_R", "Bip_FaceCheekFront01_L",
                     "Bip_FaceCheekFront01_R", "Bip_FaceCheekFront02_L", "Bip_FaceCheekFront02_R",
                     "Bip_FaceCheekLo00_L", "Bip_FaceCheekLo00_R", "Bip_FaceCheekLo01_L", "Bip_FaceCheekLo01_R",
                     "Bip_FaceCheekSide01_L", "Bip_FaceCheekSide01_R", "Bip_FaceCheekSide02_L",
                     "Bip_FaceCheekSide02_R"), 0.001, 0, 0.004),
        "__lower": 0.0018,
    },
    "sad": {
        **side_move(MOUTH_CORNERS, 0, 0, -0.004),
        **side_move(("Bip_FaceBrowLoIn_L", "Bip_FaceBrowLoIn_R", "Bip_FaceBrowUpIn_L", "Bip_FaceBrowUpIn_R"), 0, 0, 0.004),
        **side_move(("Bip_FaceBrowLoOut_L", "Bip_FaceBrowLoOut_R"), 0, 0, -0.001),
        "__lids": 0.2,
    },
    "angry": {
        **side_move(("Bip_FaceBrowLoIn_L", "Bip_FaceBrowLoIn_R", "Bip_FaceBrowUpIn_L", "Bip_FaceBrowUpIn_R"), -0.002, 0, -0.004),
        **side_move(MOUTH_CORNERS, 0, 0, -0.002),
        "__lids": 0.15,
    },
    "surprised": {
        **jaw(6),
        **side_move(("Bip_FaceBrowLoIn_L", "Bip_FaceBrowLoIn_R", "Bip_FaceBrowLo_L", "Bip_FaceBrowLo_R",
                     "Bip_FaceBrowLoOut_L", "Bip_FaceBrowLoOut_R", "Bip_FaceBrowUpIn_L", "Bip_FaceBrowUpIn_R",
                     "Bip_FaceBrowUp_L", "Bip_FaceBrowUp_R", "Bip_FaceBrowUpOut_L", "Bip_FaceBrowUpOut_R"), 0, 0, 0.005),
        "__lids": -0.2,
    },
    "relaxed": {**side_move(MOUTH_CORNERS, 0.002, 0, 0.003), "__lids": 0.35, "__lower": 0.0008},
    "blink": {"__lids": 1.0},
    "blinkLeft": {"__lids_L": 1.0},
    "blinkRight": {"__lids_R": 1.0},
}

# ---------------------------------------------------------------- XPS ascii import


def read_lines(path):
    with open(path, encoding="utf-8", errors="replace") as f:
        for raw in f:
            line = raw.split("#")[0].strip()
            if line:
                yield line


def to_blender(v):
    # XPS is Y-up with the character facing +Z; Blender is Z-up facing -Y.
    return Vector((v[0], -v[2], v[1]))


def import_xps(path):
    it = read_lines(path)
    nb = int(next(it))
    bones = []
    for _ in range(nb):
        name = next(it)
        parent = int(next(it))
        pos = to_blender([float(x) for x in next(it).split()])
        bones.append((name, parent, pos))

    arm_data = bpy.data.armatures.new("Armature")
    arm = bpy.data.objects.new("Armature", arm_data)
    bpy.context.scene.collection.objects.link(arm)
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode="EDIT")
    children = {i: [] for i in range(nb)}
    for i, (_, p, _) in enumerate(bones):
        if p >= 0:
            children[p].append(i)
    ebs = []
    for i, (name, _, pos) in enumerate(bones):
        eb = arm_data.edit_bones.new(name)
        eb.head = pos
        kids = [bones[c][2] for c in children[i] if (bones[c][2] - pos).length > 0.005]
        # Point the bone at its only real child; otherwise a short stub pointing up.
        eb.tail = kids[0] if len(kids) == 1 else pos + Vector((0, 0, 0.03))
        ebs.append(eb)
    for i, (_, p, _) in enumerate(bones):
        if p >= 0:
            ebs[i].parent = ebs[p]
    bpy.ops.object.mode_set(mode="OBJECT")
    names = [b[0] for b in bones]

    nm = int(next(it))
    meshes = []
    for _ in range(nm):
        mname = next(it)
        uvl = int(next(it))
        nt = int(next(it))
        textures = []
        for _ in range(nt):
            textures.append(next(it))
            next(it)  # uv layer index
        nv = int(next(it))
        verts, norms, uvs, weights = [], [], [], []
        for _ in range(nv):
            verts.append(to_blender([float(x) for x in next(it).split()]))
            norms.append(to_blender([float(x) for x in next(it).split()]))
            next(it)  # vertex colour
            uv = [float(x) for x in next(it).split()]
            for _ in range(uvl - 1):
                next(it)
            uvs.append((uv[0], 1 - uv[1]))
            idx = [int(x) for x in next(it).split()]
            w = [float(x) for x in next(it).split()]
            weights.append([(names[b], ww) for b, ww in zip(idx, w) if ww > 0])
        nf = int(next(it))
        faces = []
        for _ in range(nf):
            a, b, c = (int(x) for x in next(it).split())
            faces.append((a, c, b))  # XPS winds clockwise
        meshes.append(build_mesh(mname, verts, norms, uvs, weights, faces, textures, arm))
    return arm, meshes


def build_mesh(mname, verts, norms, uvs, weights, faces, textures, arm):
    short = mname.split("_")[1] if "_" in mname else mname
    me = bpy.data.meshes.new(short)
    me.from_pydata([tuple(v) for v in verts], [], faces)
    uv_layer = me.uv_layers.new(name="UVMap")
    for poly in me.polygons:
        for li in poly.loop_indices:
            uv_layer.data[li].uv = uvs[me.loops[li].vertex_index]
    me.update()
    me.normals_split_custom_set_from_vertices([tuple(n) for n in norms])
    ob = bpy.data.objects.new(short, me)
    bpy.context.scene.collection.objects.link(ob)
    groups = {}
    for vi, ws in enumerate(weights):
        for bn, w in ws:
            g = groups.get(bn) or ob.vertex_groups.new(name=bn)
            groups[bn] = g
            g.add([vi], w, "REPLACE")
    ob.parent = arm
    mod = ob.modifiers.new("Armature", "ARMATURE")
    mod.object = arm
    ob.data.materials.append(make_material(short, textures))
    return ob


def load_image(name):
    p = os.path.join(TEX_DIR, name)
    return bpy.data.images.load(p) if os.path.exists(p) else None


def make_material(short, textures):
    mat = bpy.data.materials.new(short)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes["Principled BSDF"]
    bsdf.inputs["Roughness"].default_value = 0.55
    diffuse = next((t for t in textures if "_d" in t or t.startswith(short)), textures[0] if textures else None)
    img = load_image(diffuse) if diffuse else None
    if img:
        tex = nt.nodes.new("ShaderNodeTexImage")
        tex.image = img
        nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
        if short in ("hair", "lashes", "brows"):
            # Alpha mode (MASK) is set when the VRM is assembled; the exporter keeps the alpha link.
            nt.links.new(tex.outputs["Alpha"], bsdf.inputs["Alpha"])
    base = diffuse.rsplit("_d", 1)[0] if diffuse and "_d" in diffuse else short
    nimg = load_image(f"{base}_n.jpg") or load_image(f"{base}_n.png")
    if nimg:
        nimg.colorspace_settings.name = "Non-Color"
        ntex = nt.nodes.new("ShaderNodeTexImage")
        ntex.image = nimg
        nmap = nt.nodes.new("ShaderNodeNormalMap")
        nt.links.new(ntex.outputs["Color"], nmap.inputs["Color"])
        nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
    if short == "led":
        bsdf.inputs["Emission Color"].default_value = (0.1, 0.55, 1.0, 1)
        bsdf.inputs["Emission Strength"].default_value = 4.0
    if short in ("eyes", "caruncle"):
        bsdf.inputs["Roughness"].default_value = 0.15
    return mat


# ---------------------------------------------------------------- posing helpers


def pose_world(arm, name, mat):
    pb = arm.pose.bones.get(name)
    if pb is None:
        return
    pb.matrix = mat @ pb.matrix
    bpy.context.view_layer.update()


def move(arm, name, offset):
    pose_world(arm, name, Matrix.Translation(Vector(offset)))


def rotate(arm, name, axis, deg):
    pb = arm.pose.bones.get(name)
    if pb is None:
        return
    pivot = pb.head.copy()
    m = Matrix.Translation(pivot) @ Matrix.Rotation(math.radians(deg), 4, axis) @ Matrix.Translation(-pivot)
    pose_world(arm, name, m)


def reset_pose(arm):
    for pb in arm.pose.bones:
        pb.location = (0, 0, 0)
        pb.rotation_quaternion = (1, 0, 0, 0)
        pb.rotation_euler = (0, 0, 0)
        pb.scale = (1, 1, 1)
    bpy.context.view_layer.update()


def bone_head(arm, name):
    return arm.pose.bones[name].head.copy()


# ---------------------------------------------------------------- A-pose to T-pose


def align_chain(arm, chain, target_dir):
    """Rotate each bone so the segment to the next joint points along target_dir."""
    for a, b in zip(chain, chain[1:]):
        ha, hb = bone_head(arm, a), bone_head(arm, b)
        cur = (hb - ha).normalized()
        q = cur.rotation_difference(target_dir)
        m = Matrix.Translation(ha) @ q.to_matrix().to_4x4() @ Matrix.Translation(-ha)
        pose_world(arm, a, m)


def to_t_pose(arm, meshes):
    # Arms: upper arm, forearm, hand. Right side bones are partly mislabelled (_L), so walk by parent.
    left = ["UpperArm_L.001", "Forearm_L", "Hand_L", "Bip_FMiddle01_L"]
    right = ["UpperArm_L", "Forearm_R", "Hand_R", "Bip_FMiddle01_R"]
    align_chain(arm, left, Vector((1, 0, 0)))
    align_chain(arm, right, Vector((-1, 0, 0)))
    bpy.context.view_layer.objects.active = None
    for ob in meshes:
        bpy.context.view_layer.objects.active = ob
        with bpy.context.temp_override(object=ob, active_object=ob):
            bpy.ops.object.modifier_apply(modifier="Armature")
        mod = ob.modifiers.new("Armature", "ARMATURE")
        mod.object = arm
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode="POSE")
    bpy.ops.pose.armature_apply(selected=False)
    bpy.ops.object.mode_set(mode="OBJECT")


# ---------------------------------------------------------------- expressions


def lids(arm, amount, sides=("L", "R"), lower=0.0):
    """Close (amount>0) or widen (amount<0) the eyes.

    In this rig Bip_FaceEyeCover0k is the upper lid (upper lashes ride on it), Bip_FaceEyelid0k is
    the lower lid and Bip_FaceEyeOrbitUp0k the skin above the lid. Closing drops each upper-lid bone
    onto its matching lower-lid bone. `lower` raises the lower lid (a smile squint), in metres.
    """
    # Lid bones run inner corner (0) to outer corner (5); corners barely move, the middle most.
    # EyeCover02 sits higher than the rest and carries no lashes: it is the lid crease, so it only
    # follows its neighbours part way.
    profile = (0.35, 0.9, 0.0, 1.0, 0.85, 0.35)
    for s in sides:
        moved = {}
        for k in range(6):
            cover = arm.pose.bones.get(f"Bip_FaceEyeCover0{k}_{s}")
            lid = arm.pose.bones.get(f"Bip_FaceEyelid0{k}_{s}")
            if not cover or not lid:
                continue
            f = profile[k]
            if amount > 0:
                if k == 2:
                    continue
                gap = lid.head.z - cover.head.z + 0.0002  # meet the lower lid
                d = (0, -0.0022 * amount * f, gap * amount * f)
                moved[k] = d
                move(arm, cover.name, d)
                orbit = arm.pose.bones.get(f"Bip_FaceEyeOrbitUp0{k}_{s}")
                if orbit:
                    move(arm, orbit.name, (0, d[1] * 0.25, d[2] * 0.12))
            elif amount < 0:
                move(arm, cover.name, (0, 0, -0.003 * amount))
                orbit = arm.pose.bones.get(f"Bip_FaceEyeOrbitUp0{k}_{s}")
                if orbit:
                    move(arm, orbit.name, (0, 0, -0.002 * amount))
            if lower:
                move(arm, lid.name, (0, 0, lower))
        if amount > 0 and 1 in moved and 3 in moved:
            crease = arm.pose.bones.get(f"Bip_FaceEyeCover02_{s}")
            if crease:
                move(arm, crease.name, tuple(0.5 * (a + b) * 0.55 for a, b in zip(moved[1], moved[3])))


def apply_expression(arm, spec):
    for name, val in spec.items():
        if name == "__lids":
            lids(arm, val)
        elif name == "__lower":
            lids(arm, 0, lower=val)
        elif name == "__lids_L":
            lids(arm, val, ("L",))
        elif name == "__lids_R":
            lids(arm, val, ("R",))
        elif val[0] == "move":
            move(arm, name, val[1])
        elif val[0] == "rot":
            axis, deg = val[1]
            rotate(arm, name, axis, deg)


def bake_expressions(arm, meshes):
    face = [ob for ob in meshes if ob.name in ("head", "mouth", "lashes", "brows", "caruncle", "eyes", "led")]
    for ob in face:
        ob.shape_key_add(name="Basis", from_mix=False)
    for key, spec in EXPRESSIONS.items():
        reset_pose(arm)
        apply_expression(arm, spec)
        for ob in face:
            bpy.context.view_layer.objects.active = ob
            with bpy.context.temp_override(object=ob, active_object=ob):
                bpy.ops.object.modifier_apply_as_shapekey(keep_modifier=True, modifier="Armature")
            ob.data.shape_keys.key_blocks[-1].name = key
        print(f"[xps] baked {key}", flush=True)
    reset_pose(arm)


# ---------------------------------------------------------------- main


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    arm, meshes = import_xps(SRC)
    print(f"[xps] imported {len(arm.data.bones)} bones, {len(meshes)} meshes", flush=True)
    arm.data.pose_position = "POSE"
    to_t_pose(arm, meshes)
    print("[xps] T-pose applied", flush=True)
    bake_expressions(arm, meshes)
    bpy.ops.export_scene.gltf(
        filepath=OUT,
        export_format="GLB",
        export_skins=True,
        export_morph=True,
        export_morph_normal=False,
        export_animations=False,
        export_yup=True,
        export_apply=False,
        export_materials="EXPORT",
        export_image_format="AUTO",
    )
    print(f"[xps] exported {OUT}", flush=True)


main()
