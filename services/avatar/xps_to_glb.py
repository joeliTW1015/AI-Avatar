"""Convert an XNALara/XPS mesh (.mesh.ascii or binary .mesh; game rip with a facial rig) into a GLB ready for VRM.

Run headless:  blender -b --factory-startup --python xps_to_glb.py -- <in.mesh[.ascii]> <out.glb> [character]

Steps: import skeleton + meshes + textures, re-pose A-pose to T-pose (VRM animations assume a
T-pose rest), then pose the game's own face bones into each VRM expression and bake them as
shape keys, and export. Tune expressions in the EXPRESSIONS table below.
"""

import json
import math
import os
import sys

import bpy
from mathutils import Matrix, Vector

argv = sys.argv[sys.argv.index("--") + 1 :]
SRC, OUT = argv[0], argv[1]
TEX_DIR = os.path.dirname(SRC)

# Per-character fixes for rips of the same game skeleton (Chloe's rip is the reference).
PROFILES = {
    "connor": {
        # This rip is ~1.5x life size; the expression offsets are in metres for a life-size head.
        "jaw_height": 1.66,
        # The RK900 rip ships Connor's own RK800 jacket as an alternate (its eye_d is already his brown).
        "textures": {"jacket_colored.jpg": "RK800/rk800_d.jpg"},
        # The head texture's freckles and moles read as aged skin: even them out, but leave the
        # painted features alone (u0, u1, v0, v1 of eyes + brows, lips, nostrils; image top-down).
        "clean_skin": [(0.22, 0.78, 0.645, 0.82), (0.36, 0.64, 0.33, 0.43), (0.42, 0.58, 0.43, 0.47)],
        # The rip rests with the lips slightly parted (reads as gaping): close them into the rest
        # pose (a softer PP), so every shape and the runtime jaw start from a closed mouth.
        "rest_face": lambda: {**upper_lip(0.0006, -0.001), **lower_lip(0.0006, 0.0014)},
    },
}
PROFILE = PROFILES.get(argv[2].lower() if len(argv) > 2 else "", {})
# Names this rip spells differently from the reference rip
BONE_ALIASES = {"root ground": "root_ground", "jaw": "Jaw", "Bip_SpineBase": "SpineBase",
                "Bip_FaceMouthCornerBase_L": "FaceMouthCornerBase_L",
                "Bip_FaceMouthCornerBase_R": "FaceMouthCornerBase_R"}
MESH_ALIASES = {"hair1": "hair", "eyebrows": "brows", "eye": "eyes", "hands": "arms"}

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


LOWER_LIP = ("Bip_FaceLipMiLoOut", "Bip_FaceLipBumpLoOut_L", "Bip_FaceLipBumpLoOut_R")
# The upper lip line (children of Head), centre to corner; the lower lip hangs from Jaw.
UPPER_LIP = ("Bip_FaceLipMiUpOut", "Bip_FaceLipEdgeOut_L", "Bip_FaceLipEdgeOut_R", "Bip_FaceLipRoll1Out_L",
             "Bip_FaceLipRoll1Out_R", "Bip_FaceLipRoll2Out_L", "Bip_FaceLipRoll2Out_R")
# How strongly each lip bone follows the mouth corner: 1 at the corner, fading toward the centre.
# (Moving the near-centre bones as much as the corners lifts the upper lip into triangles.)
CORNER_FALLOFF = {"Bip_FaceLipRoll2Out": 0.7, "Bip_FaceLipRoll1Out": 0.35, "Bip_FaceLipEdgeOut": 0.1,
                  "Bip_FaceLipRidge2Out": 0.5, "Bip_FaceLipRidge1Out": 0.25, "Bip_FaceLipBumpLoOut": 0.1}
# Lower-lip inner bones hang from Jaw, not from their outer partner, so they must be moved along
# explicitly — otherwise the outer lip moves away from the inner edge and leaves dents ("holes").
INNER_PARTNERS = {"Bip_FaceLipMiLoOut": "Bip_FaceLipMiLoIn",
                  **{f"Bip_FaceLipBumpLoOut_{s}": f"Bip_FaceLipBumpLoIn_{s}" for s in "LR"},
                  **{f"Bip_FaceLipRidge1Out_{s}": f"Bip_FaceLipRidge1In_{s}" for s in "LR"}}


def with_inner(expr):
    out = dict(expr)
    for o, i in INNER_PARTNERS.items():
        if o in expr and i not in expr and expr[o][0] == "move":
            out[i] = expr[o]
    return out


def upper_lip(dy=0.0, dz=0.0):
    """Move the whole upper lip line: raise (dz > 0) or push forward (dy < 0)."""
    return {n: ("move", (0, dy, dz)) for n in UPPER_LIP}


def smile_line(dx, dy=0.0, dz=0.0):
    """Corners plus the lip bones beside them, fading toward the centre, so a smile curves the
    whole lip line instead of pinching the corners into hooks."""
    out = side_move(MOUTH_CORNERS, dx, dy, dz)
    for base, k in CORNER_FALLOFF.items():
        out.update(side_move((base + "_L", base + "_R"), dx * k, dy * k, dz * k))
    return out


def corners(dx, dy=0.0, dz=0.0):
    """Mouth corners. (The LipEdge bones belong to the upper lip: moving them with the corners
    lifts the upper lip into triangles, so they stay put.)"""
    return side_move(MOUTH_CORNERS, dx, dy, dz)


def jaw_open(deg):
    """Open the jaw with the corners following it down and the lower lip rolled slightly in;
    rotating the jaw alone leaves the corners high (hooks) and shows the inside of the lip."""
    return {
        **jaw(deg),
        **corners(-0.00016 * deg, 0, -0.0004 * deg),
        **{n: ("move", (0, 0.00012 * deg, 0)) for n in LOWER_LIP},
    }


BROWS_INNER = ("Bip_FaceBrowLoIn_L", "Bip_FaceBrowLoIn_R", "Bip_FaceBrowUpIn_L", "Bip_FaceBrowUpIn_R")
BROWS_MID = ("Bip_FaceBrowLo_L", "Bip_FaceBrowLo_R", "Bip_FaceBrowUp_L", "Bip_FaceBrowUp_R")
BROWS_OUTER = ("Bip_FaceBrowLoOut_L", "Bip_FaceBrowLoOut_R", "Bip_FaceBrowUpOut_L", "Bip_FaceBrowUpOut_R")
CHEEKS_UP = ("Bip_FaceCheekFront00_L", "Bip_FaceCheekFront00_R", "Bip_FaceCheekFront01_L",
             "Bip_FaceCheekFront01_R", "Bip_FaceCheekFront02_L", "Bip_FaceCheekFront02_R",
             "Bip_FaceCheekLo00_L", "Bip_FaceCheekLo00_R", "Bip_FaceCheekLo01_L", "Bip_FaceCheekLo01_R",
             "Bip_FaceCheekSide01_L", "Bip_FaceCheekSide01_R", "Bip_FaceCheekSide02_L",
             "Bip_FaceCheekSide02_R")


# Lower lid, inner corner (0) to outer (5): how much each point rises in a smile, a crescent with
# both corners nearly still. Kept small: lifting the Eyelid0k bones also pulls the upper lash line
# down (a uniform 3.8 mm lift made the old smile a sleepy squint), and 04/05 sit by the outer
# corner, so lifting them slants the outer eye down.
SMILE_LID = (0.12, 0.3, 0.4, 0.34, 0.15, 0.05)
# Most of the lift is the skin under the lid riding up and bulging forward (the cheek pushing up),
# which narrows the eye from below only. EyelidLo01 sits below the inner corner, 05 by the outer.
SMILE_UNDER = {"Bip_FaceEyelidLo01": 0.45, "Bip_FaceEyelidLo02": 0.8, "Bip_FaceEyelidLo03": 1.0,
               "Bip_FaceEyelidLo04": 0.8, "Bip_FaceEyelidLo05": 0.45}
CANTHUS_OUT = ("Bip_FaceEyeCanthusOut00_L", "Bip_FaceEyeCanthusOut00_R",
               "Bip_FaceEyeCanthusOut01_L", "Bip_FaceEyeCanthusOut01_R")


def smile_eyes(up, fwd=0.0):
    """The eyes of a real smile: the lower lid lifts in a crescent (most in the middle), the skin
    below rides up with it and the outer corners lift and draw out a little."""
    out = {}
    for k, f in enumerate(SMILE_LID):
        out.update(side_move((f"Bip_FaceEyelid0{k}_L", f"Bip_FaceEyelid0{k}_R"), 0, -fwd * f, up * f))
    for base, f in SMILE_UNDER.items():
        out.update(side_move((base + "_L", base + "_R"), 0, -fwd * 1.5 * f, up * f))
    out.update(side_move(CANTHUS_OUT, up * 0.12, 0, up * 0.3))
    return out


TONGUE = ("Bip_FaceTongueRoot", "Bip_FaceTongueMi", "Bip_FaceTongueEnd")


def lower_lip(dy=0.0, dz=0.0):
    """Move the lower lip line (with the ridge bones beside the centre)."""
    names = LOWER_LIP + ("Bip_FaceLipRidge1Out_L", "Bip_FaceLipRidge1Out_R")
    return {n: ("move", (0, dy, dz)) for n in names}


def lips_forward(dy):
    return {n: ("move", (0, dy, 0)) for n in LIPS_OUT}


def tongue(root=(0, 0, 0), mid=(0, 0, 0), tip=(0, 0, 0)):
    """Offsets for the tongue chain (root → tip); each bone moves its children with it."""
    return {n: ("move", d) for n, d in zip(TONGUE, (root, mid, tip)) if any(d)}


# Mouth shapes are lips (and tongue) only: the app opens the jaw itself at runtime by rotating the
# Jaw bone (stage/faceRig.ts ports jaw_open), so a viseme never fights the jaw angle.
EXPRESSIONS = {
    "aa": {**upper_lip(0, 0.003)},
    "ih": {**corners(0.003, 0, 0.001), **upper_lip(0, 0.0024)},
    "ou": {**corners(-0.006, -0.003), **lips_forward(-0.003), **upper_lip(-0.005, 0.001)},
    "ee": {**corners(0.006, 0.001, 0.001), **upper_lip(0, 0.0028)},
    "oh": {**corners(-0.004, -0.002), **lips_forward(-0.002), **upper_lip(-0.0035, 0.0018)},
    # Consonants (stage/lipSync.ts maps IPA onto these).
    # p b m: lips pressed together and thinned, rolled slightly in.
    "PP": {**upper_lip(0.0008, -0.0012), **lower_lip(0.0008, 0.0016), **corners(-0.0008)},
    # f v: lower lip up and back under the upper teeth; upper lip lifts a little off them.
    "FF": {**lower_lip(0.0028, 0.0026), **upper_lip(0, 0.0012), **corners(0.001, 0, 0.0005)},
    # th: tongue tip forward between the teeth, lips slightly apart.
    "TH": {**tongue(mid=(0, -0.004, 0.0015), tip=(0, -0.008, 0.002)), **upper_lip(0, 0.0012),
           **lower_lip(0, -0.0012)},
    # t d n l: tongue tip up behind the upper teeth.
    "DD": {**tongue(mid=(0, -0.001, 0.003), tip=(0, -0.003, 0.006)), **upper_lip(0, 0.0008)},
    # k g ng: back of the tongue up.
    "kk": {**tongue(root=(0, 0, 0.003), mid=(0, 0, 0.003)), **upper_lip(0, 0.0008)},
    # sh zh ch j: lips pushed forward and flared, corners in.
    "CH": {**lips_forward(-0.0035), **upper_lip(-0.002, 0.0014), **lower_lip(-0.002, -0.0012),
           **corners(-0.003, -0.001)},
    # s z: teeth nearly together, corners drawn out a little, upper lip shows the teeth.
    "SS": {**corners(0.003, 0, 0.0005), **upper_lip(0, 0.0016), **lower_lip(0, -0.0006)},
    # r: light rounding, lips a little forward.
    "RR": {**corners(-0.0035, -0.0015), **lips_forward(-0.0015), **upper_lip(-0.002, 0.0008)},
    # The menu Chloe's welcoming smile: closed lips, corners drawn back and out, then up,
    # cheeks up, soft raised brows (opening the jaw here exposes the teeth edge and reads as a grimace).
    "happy": {
        # Upper lip line lifts a little and thins (drawn back); the corners then widen and rise.
        **upper_lip(0.0008, 0.0012),
        **smile_line(0.009, 0.005, 0.008),
        **{n: ("move", (0, 0.0008, 0)) for n in LOWER_LIP},
        **{n: ("move", (0, 0, 0.0008)) for n in ("Bip_FaceUpperLipUp", "Bip_FaceUpperLipUp00_L",
                                                 "Bip_FaceUpperLipUp00_R")},
        # Cheeks bulge up and forward; the lower lids lift in a crescent so the eyes smile too.
        # Brows stay put (raising the inner brows reads as worry) and the upper lids barely drop.
        **side_move(CHEEKS_UP, 0.0016, -0.001, 0.0062),
        **smile_eyes(0.003, 0.0008),
        # Counter the lash line the lid lift drags down.
        "__lids": -0.06,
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
    # Unease: inner brows drawn up and together, lips pressed, corners pulled in and down.
    "uneasy": {
        **side_move(BROWS_INNER, -0.0012, 0, 0.0042),
        **side_move(BROWS_OUTER, 0, 0, -0.0008),
        **side_move(MOUTH_CORNERS, -0.0015, 0, -0.0022),
        **{n: ("move", (0, 0.0012, 0)) for n in LIPS_OUT},
        "__lids": -0.08,
    },
    # Deep in thought: brows slightly knit and lowered, lids heavier, lower lip pushed up.
    "pensive": {
        **side_move(BROWS_INNER, -0.0015, 0, -0.0012),
        **side_move(BROWS_MID, 0, 0, -0.0008),
        **side_move(MOUTH_CORNERS, -0.001, 0, -0.0008),
        **{n: ("move", (0, -0.0004, 0.0009)) for n in LOWER_LIP},
        "__lids": 0.28,
    },
    # Brow flash for stressed syllables while talking (driven by stage/speechMotion.ts).
    "browUp": {**side_move(BROWS_INNER + BROWS_MID, 0, 0, 0.004), **side_move(BROWS_OUTER, 0, 0, 0.0025)},
    "relaxed": {**side_move(MOUTH_CORNERS, 0.002, 0, 0.003), "__lids": 0.35, "__lower": 0.0008},
    "blink": {"__lids": 1.0},
    # The lid pose half way, baked from the bones: blending blinkHalf then blink follows the
    # eyeball's curve instead of cutting through it (a linear 0.5 × blink does).
    "blinkHalf": {"__lids": 0.5, "__lower": 0.0004},
    # Upper lids raised, for looking up (lids follow the gaze).
    "lidUp": {"__lids": -0.25},
    "blinkLeft": {"__lids_L": 1.0},
    "blinkRight": {"__lids_R": 1.0},
}

# A small closed smile; only its one-sided halves (smirkL/R, see SPLIT) are used.
EXPRESSIONS["smirk"] = {**smile_line(0.006, 0.003, 0.006), **side_move(CHEEKS_UP, 0.001, -0.0006, 0.0035)}

# One-sided copies for asymmetry at runtime (stage/expressions.ts mixes them in). They are cut from
# the finished shape key by vertex x with a soft seam, not posed per side: posing one side's bones
# tears the lips at the centre line (and some face bones carry the wrong side in their names).
SPLIT = {"happy": ("happyL", "happyR"), "browUp": ("browUpL", "browUpR"), "smirk": ("smirkL", "smirkR")}
SPLIT_SEAM = 0.008  # metres either side of the centre line over which the weight fades

EXPRESSIONS = {name: with_inner(e) for name, e in EXPRESSIONS.items()}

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


def parse_ascii(path):
    """-> bones [(name, parent, pos)], meshes [(name, textures, verts, norms, uvs, [(bone idx, w)…], faces)]"""
    it = read_lines(path)
    nb = int(next(it))
    bones = []
    for _ in range(nb):
        name = next(it)
        parent = int(next(it))
        bones.append((name, parent, [float(x) for x in next(it).split()]))
    meshes = []
    for _ in range(int(next(it))):
        mname = next(it)
        uvl = int(next(it))
        nt = int(next(it))
        textures = []
        for _ in range(nt):
            textures.append(next(it))
            next(it)  # uv layer index
        verts, norms, uvs, weights = [], [], [], []
        for _ in range(int(next(it))):
            verts.append([float(x) for x in next(it).split()])
            norms.append([float(x) for x in next(it).split()])
            next(it)  # vertex colour
            uvs.append([float(x) for x in next(it).split()])
            for _ in range(uvl - 1):
                next(it)
            idx = [int(x) for x in next(it).split()]
            w = [float(x) for x in next(it).split()]
            weights.append(list(zip(idx, w)))
        faces = [tuple(int(x) for x in next(it).split()) for _ in range(int(next(it)))]
        meshes.append((mname, textures, verts, norms, uvs, weights, faces))
    return bones, meshes


class _Bin:
    def __init__(self, data):
        self.b, self.p = data, 0

    def take(self, fmt):
        import struct

        v = struct.unpack_from("<" + fmt, self.b, self.p)
        self.p += struct.calcsize("<" + fmt)
        return v

    def str(self):
        n = shift = 0
        while True:  # .NET 7-bit length prefix
            c = self.b[self.p]
            self.p += 1
            n |= (c & 0x7F) << shift
            shift += 7
            if c < 0x80:
                break
        self.p += n
        return self.b[self.p - n : self.p].decode("utf-8", "replace")


def parse_binary(path):
    """Binary XPS .mesh (layout as in the XNALaraMesh add-on); same result as parse_ascii."""
    with open(path, "rb") as f:
        r = _Bin(f.read())
    (first,) = r.take("I")
    major = minor = 0
    if first == 323232:  # header: version, tool strings, then a settings block of 4-byte words
        major, minor = r.take("HH")
        r.str()
        (settings,) = r.take("I")
        r.str(), r.str(), r.str()
        r.p += settings * 4
        (nb,) = r.take("I")
    else:
        nb = first
    tangents = first != 323232 or (major <= 2 and minor <= 12)
    variable = major >= 3
    bones = []
    for _ in range(nb):
        name = r.str()
        (parent,) = r.take("h")
        bones.append((name, parent, list(r.take("3f"))))
    meshes = []
    for _ in range(r.take("I")[0]):
        mname = r.str()
        (uvl,) = r.take("I")
        textures = []
        for _ in range(r.take("I")[0]):
            textures.append(r.str())
            r.take("I")  # uv layer index
        verts, norms, uvs, weights = [], [], [], []
        for _ in range(r.take("I")[0]):
            verts.append(r.take("3f"))
            norms.append(r.take("3f"))
            r.take("4B")  # vertex colour
            uvs.append(r.take("2f"))
            r.p += 8 * (uvl - 1) + (16 * uvl if tangents else 0)
            k = r.take("H")[0] if variable else 4
            weights.append(list(zip(r.take(f"{k}H"), r.take(f"{k}f"))) if nb else [])
        faces = [r.take("3I") for _ in range(r.take("I")[0])]
        meshes.append((mname, textures, verts, norms, uvs, weights, faces))
    return bones, meshes


def import_xps(path):
    raw_bones, raw_meshes = parse_ascii(path) if path.endswith(".ascii") else parse_binary(path)
    names = [BONE_ALIASES.get(n, n) for n, _, _ in raw_bones]
    # Scale to life size: the expression offsets are in metres for the reference head.
    scale = 1.0
    if "jaw_height" in PROFILE:
        scale = PROFILE["jaw_height"] / raw_bones[names.index("Jaw")][2][1]
    bones = [(names[i], p, to_blender([c * scale for c in pos])) for i, (_, p, pos) in enumerate(raw_bones)]
    nb = len(bones)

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

    meshes = []
    for mname, textures, verts, norms, uvs, weights, faces in raw_meshes:
        diffuse = next((t for t in textures if "_d" in t), textures[0] if textures else None)
        if diffuse and not texture_path(diffuse):
            print(f"[xps] skipped {mname}: its texture {diffuse} is missing", flush=True)
            continue
        meshes.append(build_mesh(
            mname,
            [to_blender([c * scale for c in v]) for v in verts],
            [to_blender(n) for n in norms],
            [(u, 1 - v) for u, v in uvs],
            [[(names[b], w) for b, w in ws if w > 0] for ws in weights],
            [(a, c, b) for a, b, c in faces],  # XPS winds clockwise
            textures,
            arm,
        ))
    return arm, meshes


def build_mesh(mname, verts, norms, uvs, weights, faces, textures, arm):
    short = mname.split("_")[1] if "_" in mname else mname
    short = MESH_ALIASES.get(short, short)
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


def texture_path(name):
    p = os.path.join(TEX_DIR, PROFILE.get("textures", {}).get(name, name))
    return p if os.path.exists(p) else None


def load_image(name):
    p = texture_path(name)
    return bpy.data.images.load(p) if p else None


def make_material(short, textures):
    mat = bpy.data.materials.new(short)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes["Principled BSDF"]
    bsdf.inputs["Roughness"].default_value = 0.55
    diffuse = next((t for t in textures if "_d" in t or t.startswith(short)), textures[0] if textures else None)
    img = load_image(diffuse) if diffuse else None
    if short == "head" and img and "clean_skin" in PROFILE:
        img = clean_skin(img, PROFILE["clean_skin"])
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
    if short == "mouth":
        bsdf.inputs["Roughness"].default_value = 0.3
    if short == "head" and img and not PROFILE:  # LIP_BOX and the gloss are tuned to Chloe
        rough = lip_roughness(img)
        rtex = nt.nodes.new("ShaderNodeTexImage")
        rtex.image = rough
        nt.links.new(rtex.outputs["Color"], bsdf.inputs["Roughness"])
    return mat


def _box(a, r):
    """Box blur of an (h, w, c) array along both axes (edges clamped)."""
    import numpy as np

    for axis in (0, 1):
        pad = [(0, 0)] * a.ndim
        pad[axis] = (r + 1, r)
        c = np.cumsum(np.pad(a, pad, mode="edge"), axis=axis)
        n = a.shape[axis]
        a = (np.take(c, range(2 * r + 1, n + 2 * r + 1), axis=axis) - np.take(c, range(n), axis=axis)) / (2 * r + 1)
    return a


def clean_skin(diffuse, keep, radius=6, spot=0.025, soften=0.4):
    """Replace small dark spots on skin (freckles, moles, pores) with the local skin tone and soften
    the rest a little. `keep`: UV boxes left untouched (painted eyes, brows, lips)."""
    import numpy as np

    w, h = diffuse.size
    px = np.array(diffuse.pixels[:], dtype=np.float32).reshape(h, w, 4)[::-1].copy()  # top-down
    rgb = px[..., :3]
    blur = rgb
    for _ in range(3):  # ~gaussian
        blur = _box(blur, radius)
    weights = np.array([0.299, 0.587, 0.114], dtype=np.float32)
    lum, blum = rgb @ weights, blur @ weights
    r, g, b = blur[..., 0], blur[..., 1], blur[..., 2]
    skin = (blum > 0.3) & (r > g) & (g > b)
    amount = np.where(skin & (lum < blum - spot), 1.0, np.where(skin, soften, 0.0)).astype(np.float32)
    for u0, u1, v0, v1 in keep:
        amount[int(v0 * h) : int(v1 * h), int(u0 * w) : int(u1 * w)] = 0
    amount = _box(amount[..., None], 2)  # no hard edges
    px[..., :3] = rgb * (1 - amount) + blur * amount
    img = bpy.data.images.new("head_clean", w, h, float_buffer=False)
    img.pixels[:] = px[::-1].ravel()
    img.pack()
    return img


# The rip's specular maps are empty placeholders, so glossy lips (a big part of the menu look)
# come from a roughness map derived from the diffuse: red lip pixels inside the lip area of
# the UV layout get low roughness, the rest of the skin stays soft.
SKIN_ROUGHNESS = 0.5
LIP_ROUGHNESS = 0.36  # glossier than this magnifies the seam down the middle of the lower lip
LIP_BOX = (0.39, 0.61, 0.33, 0.47)  # u0, u1, v0, v1 of the lips, image top-down


def lip_roughness(diffuse):
    import numpy as np

    w, h = diffuse.size
    px = np.array(diffuse.pixels[:], dtype=np.float32).reshape(h, w, 4)[::-1]  # top-down
    r, g, b = px[..., 0], px[..., 1], px[..., 2]
    red = np.clip((r - (g + b) / 2 - 0.08) / 0.12, 0, 1)
    box = np.zeros_like(red)
    u0, u1, v0, v1 = LIP_BOX
    box[int(v0 * h):int(v1 * h), int(u0 * w):int(u1 * w)] = 1
    mask = red * box
    for _ in range(3):  # soften the edge (box blur, 9 px)
        k = 4
        pad = np.pad(mask, k, mode="edge")
        c = pad.cumsum(0).cumsum(1)
        mask = (c[2 * k:, 2 * k:] - c[:-2 * k, 2 * k:] - c[2 * k:, :-2 * k] + c[:-2 * k, :-2 * k])[: h, : w] / (2 * k) ** 2
    rough = SKIN_ROUGHNESS + (LIP_ROUGHNESS - SKIN_ROUGHNESS) * np.clip(mask, 0, 1)
    out = np.ones((h, w, 4), dtype=np.float32)
    out[..., 0] = out[..., 1] = out[..., 2] = rough
    img = bpy.data.images.new("head_roughness", w, h, float_buffer=False)
    img.colorspace_settings.name = "Non-Color"
    img.pixels[:] = out[::-1].ravel()
    img.pack()
    return img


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
    # Arms: upper arm, forearm, hand. In Chloe's rip the right side bones are partly mislabelled
    # (_L), so walk by parent; other rips name both sides properly.
    mislabelled = "UpperArm_L.001" in arm.pose.bones
    left = ["UpperArm_L.001" if mislabelled else "UpperArm_L", "Forearm_L", "Hand_L", "Bip_FMiddle01_L"]
    right = ["UpperArm_L" if mislabelled else "UpperArm_R", "Forearm_R", "Hand_R", "Bip_FMiddle01_R"]
    align_chain(arm, left, Vector((1, 0, 0)))
    align_chain(arm, right, Vector((-1, 0, 0)))
    if "rest_face" in PROFILE:
        apply_expression(arm, with_inner(PROFILE["rest_face"]()))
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


# ---------------------------------------------------------------- shoulder repair
# In the game the dress covers the top of the shoulders, so that part of the body mesh has
# almost no UV space (it samples the dark "under the dress" area of body_d) and poor geometry
# that crumples when the arms are raised to the T-pose. Once exposed it shows dark stripes and
# faceted shading. Repair: smooth the crumpled vertices against their rest shape, rebuild their
# normals from the geometry, and paint the dark texture area with the surrounding skin tone.
SHOULDER_BONES = ("UpperArm", "Clavicle")


def fix_shoulders(body):
    import numpy as np

    groups = [g.index for g in body.vertex_groups if any(k in g.name for k in SHOULDER_BONES)]
    vg = body.vertex_groups.new(name="shoulder_fix")
    region = set()
    for v in body.data.vertices:
        w = sum(g.weight for g in v.groups if g.group in groups)
        if w > 0.02:
            vg.add([v.index], min(1.0, w * 1.5), "REPLACE")
            region.add(v.index)
    # Corrective smooth: relax the crumple while keeping the rest-shape detail elsewhere.
    mod = body.modifiers.new("ShoulderSmooth", "CORRECTIVE_SMOOTH")
    mod.vertex_group = "shoulder_fix"
    mod.rest_source = "ORCO"
    mod.smooth_type = "LENGTH_WEIGHTED"
    mod.factor = 0.5
    mod.iterations = 12
    bpy.context.view_layer.objects.active = body
    with bpy.context.temp_override(object=body, active_object=body):
        bpy.ops.object.modifier_move_to_index(modifier="ShoulderSmooth", index=0)
        bpy.ops.object.modifier_apply(modifier="ShoulderSmooth")
    # Normals: geometric (smooth) inside the region, the game's custom normals everywhere else.
    me = body.data
    corner = [tuple(c.vector) for c in me.corner_normals]
    vnorm = [tuple(v.normal) for v in me.vertices]
    me.normals_split_custom_set(
        [vnorm[lp.vertex_index] if lp.vertex_index in region else corner[i] for i, lp in enumerate(me.loops)]
    )
    # Texture: fill the dark area with blurred skin from around it (normalized convolution).
    img = next((n.image for n in body.data.materials[0].node_tree.nodes if n.type == "TEX_IMAGE"), None)
    if img is None:
        return
    w, h = img.size
    px = np.array(img.pixels[:], dtype=np.float32).reshape(h, w, 4)
    lum = px[..., :3] @ np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)
    skin = (lum > 0.3).astype(np.float32)

    def blur(a, k):
        pad = np.pad(a, ((k, k), (k, k)) + ((0, 0),) * (a.ndim - 2), mode="edge")
        c = pad.cumsum(0).cumsum(1)
        return (c[2 * k:, 2 * k:] - c[:-2 * k, 2 * k:] - c[2 * k:, :-2 * k] + c[:-2 * k, :-2 * k])[:h, :w]

    k = 48
    num = blur(px[..., :3] * skin[..., None], k)
    den = blur(skin, k)[..., None]
    fill = num / np.maximum(den, 1e-4)
    dark = np.clip((0.3 - lum) / 0.1, 0, 1)[..., None]
    px[..., :3] = px[..., :3] * (1 - dark) + fill * dark
    img.pixels[:] = px.ravel()
    img.pack()


# ---------------------------------------------------------------- denser hair
# The hair cards are semi-transparent and sparse on top. Make their alpha more solid in the mid
# range. (Painting the scalp under them was tried and dropped: no reliable way to find exactly
# the covered skin, and paint on visible skin looked worse than the sparse hair.)
HAIR_ALPHA_GAIN = 1.2
HAIR_ALPHA_GAMMA = 0.8


def densify_hair(hair):
    import numpy as np

    img = next((n.image for n in hair.data.materials[0].node_tree.nodes if n.type == "TEX_IMAGE"), None)
    if img is None:
        return
    w, h = img.size
    px = np.array(img.pixels[:], dtype=np.float32).reshape(h, w, 4)
    px[..., 3] = np.clip(px[..., 3] * HAIR_ALPHA_GAIN, 0, 1) ** HAIR_ALPHA_GAMMA
    img.pixels[:] = px.ravel()
    img.pack()


# ---------------------------------------------------------------- stray hair cards
# A few stretched triangles beside the left ear: their tips hang down onto the cheek as straight
# strands over a faint translucent patch. Found by shape: tall (top near the ear, tip below the
# ear lobe), long, entirely on the character's left-ear side.
STRAY_X = (-0.095, -0.065)
STRAY_TOP_Z = 1.545
STRAY_TIP_Z = 1.52
STRAY_MIN_EDGE = 0.03
# In front of the ear (the hair behind it is meant to hang)
STRAY_MAX_Y = -0.04


def remove_stray_hair(hair):
    import bmesh

    bm = bmesh.new()
    bm.from_mesh(hair.data)
    mw = hair.matrix_world
    doomed = []
    for f in bm.faces:
        p = [mw @ v.co for v in f.verts]
        longest = max((p[i] - p[(i + 1) % len(p)]).length for i in range(len(p)))
        if (
            all(STRAY_X[0] < q.x < STRAY_X[1] and q.y < STRAY_MAX_Y for q in p)
            and max(q.z for q in p) > STRAY_TOP_Z
            and min(q.z for q in p) < STRAY_TIP_Z
            and longest > STRAY_MIN_EDGE
        ):
            doomed.append(f)
    # Faces measured on screen (the strands' upper parts that remain): by centroid, in metres
    with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "stray_hair.json")) as fh:
        spots = json.load(fh)
    for f in bm.faces:
        if f in doomed:
            continue
        c = mw @ (sum((v.co for v in f.verts), Vector()) / len(f.verts))
        if any((c - Vector(sp)).length < 0.0015 for sp in spots):
            doomed.append(f)
    bmesh.ops.delete(bm, geom=doomed, context="FACES")
    bm.to_mesh(hair.data)
    bm.free()
    return len(doomed)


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
    split_shapes(face)


def split_shapes(meshes):
    """Add left/right halves of the SPLIT shape keys, faded across the centre line."""
    import numpy as np

    for ob in meshes:
        keys = ob.data.shape_keys.key_blocks
        n = len(ob.data.vertices)
        basis = np.empty(n * 3, np.float32)
        keys["Basis"].data.foreach_get("co", basis)
        basis = basis.reshape(n, 3)
        # +X is the character's left in Blender armature space.
        t = np.clip(basis[:, 0] / SPLIT_SEAM * 0.5 + 0.5, 0, 1)
        left = (t * t * (3 - 2 * t))[:, None]
        for src, (lname, rname) in SPLIT.items():
            if src not in keys:
                continue
            co = np.empty(n * 3, np.float32)
            keys[src].data.foreach_get("co", co)
            delta = co.reshape(n, 3) - basis
            for name, w in ((lname, left), (rname, 1 - left)):
                k = ob.shape_key_add(name=name, from_mix=False)
                k.data.foreach_set("co", (basis + delta * w).ravel())
    print(f"[xps] split {', '.join(SPLIT)} into left/right halves", flush=True)


# ---------------------------------------------------------------- main


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    arm, meshes = import_xps(SRC)
    print(f"[xps] imported {len(arm.data.bones)} bones, {len(meshes)} meshes", flush=True)
    arm.data.pose_position = "POSE"
    to_t_pose(arm, meshes)
    print("[xps] T-pose applied", flush=True)
    body = next((m for m in meshes if m.name == "body"), None)
    if body:
        fix_shoulders(body)
        print("[xps] shoulders repaired", flush=True)
    hair = next((m for m in meshes if m.name == "hair"), None)
    if hair:
        densify_hair(hair)
        print("[xps] hair alpha densified", flush=True)
        if not PROFILE and not os.environ.get("NO_STRAY"):  # stray_hair.json marks Chloe's hair
            print(f"[xps] stray hair faces removed: {remove_stray_hair(hair)}", flush=True)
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
