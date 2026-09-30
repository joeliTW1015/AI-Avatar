---
name: chloe-avatar-pipeline
description: Convert, rebuild or tune the 3D avatar model — the XPS (XNALara) game rip of Chloe → Blender → GLB → VRM 1.0 pipeline, facial expressions baked from the game's face bones (mouth shapes, blink, happy/sad…), the temple LED, T-pose rest, and checking faces with a tiled screenshot. Use this whenever the user mentions the avatar's model, face, expressions, blinking, lip sync, mouth, LED ring, a new character model/XPS/FBX/GLB, or anything about characters/*/model.vrm, even if they don't say "pipeline".
---

# Chloe avatar pipeline (XPS → VRM)

Source files live in `characters/chloe/source/` (gitignored, personal use only — never commit them or
`characters/chloe/model.vrm`). Blender 4.5 LTS is installed at `~/.local/opt/blender/blender`.

## Rebuild the model

```bash
services/avatar/convert-xps.sh chloe      # ~1–2 min: Blender (xps_to_glb.py) then node (glb_to_vrm.mjs)
```

- `services/avatar/xps_to_glb.py` — headless Blender: custom `.mesh.ascii` importer, A-pose → T-pose
  (VRMA clips assume a T-pose rest), then poses the **game's own face bones** per expression and bakes
  each pose into a shape key (`modifier_apply_as_shapekey`), exports GLB.
- `services/avatar/glb_to_vrm.mjs` — adds `VRMC_vrm` 1.0: humanoid map, expressions bound to the
  morph targets, bone look-at on `Eye_L/Eye_R`, MASK alpha for hair/lashes/brows.

The app reloads the model on restart (or when switching character in Settings).

## Tune expressions

Edit the `EXPRESSIONS` table at the top of `xps_to_glb.py`, rebuild, then check with one tiled image:

```bash
npx --prefix apps/desktop electron-vite build   # only if app code changed
.claude/skills/chloe-avatar-pipeline/scripts/face_grid.sh v2            # all expressions
.claude/skills/chloe-avatar-pipeline/scripts/face_grid.sh v2 blink happy
# -> /tmp/ai-avatar-shots/v2-grid.png  (read this one image)
```

Units are metres in Blender armature space: +X = character's left, **−Y = forward**, +Z = up.
`side_move(names, dx, dy, dz)` mirrors dx for `_R` bones so positive dx means "outward".
`jaw(deg)` rotates `Jaw` about X (positive opens). Iterate one expression at a time; each rebuild ≈ 1 min.

## Rig facts (learned the hard way)

- `Bip_FaceEyeCover00–05` = **upper eyelid** (upper lashes ride on it). `Bip_FaceEyelid00–05` = **lower** lid.
  `Bip_FaceEyelidLo0*` = under-eye skin, `Bip_FaceEyeOrbitUp0*` = skin above the lid.
- `EyeCover02` sits higher and carries no lashes — it is the lid **crease**. Moving it like the others makes a V-shaped fold; it follows its neighbours at ~55%.
- Blink moves corner bones less (profile 0.35/0.9/–/1.0/0.85/0.35) and nudges the lid forward so it wraps the eyeball.
- Bone names are partly mislabelled: the **right** upper arm is named `UpperArm_L` (left is `UpperArm_L.001`). Anything side-dependent (humanoid map) decides by world X, never by name.
- Mouth: `Jaw` (+ lip bones under it) opens the mouth; corners are `FaceMouthCornerBase_L/R`; cheeks `Bip_FaceCheek*`.
- The LED is its own mesh (`led`); the viewer replaces its material and drives emissive colour by status (blue idle, amber working, red alert). The rip ships it magenta — always overridden.

## Viewer gotchas

- Do **not** call `VRMUtils.combineSkeletons` (viewer.ts): on this 448-bone rig it corrupts skinning and the inner mouth explodes into spikes. If spikes reappear, render the plain GLB in three.js to tell pipeline bugs from runtime bugs.
- PBR materials need the `RoomEnvironment` env map the viewer sets up; MToon models (Nova) ignore it.
- Framing uses the head bone (`viewer.frame()`); the user can orbit, and double-click resets.

## New character from another rip

1. Put the XPS export in `characters/<name>/source/xna/`, add a `character.json` (copy chloe's; `model: "model.vrm"`, animations can point at `../default/animations/*.vrma`).
2. Check bone names first (quick parse of the `.mesh.ascii` header: bone count, then name/parent/position triples). Adjust the humanoid candidate lists in `glb_to_vrm.mjs` and bone names in `EXPRESSIONS` if the rig differs.
3. Add the model path to `.gitignore` if the source is a game rip.
