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
  morph targets (presets + custom `uneasy`/`pensive`), bone look-at on `Eye_L/Eye_R`, MASK alpha for
  hair/lashes/brows, and material fixes: hair tinted honey-blonde (the rip's hair texture is grey),
  bluer glossy eyes, less magenta caruncle, slightly cooler skin.
- The rip's `*_specular.png` maps are empty 2×2 placeholders. Glossy lips come from a roughness map
  derived from the diffuse (`lip_roughness`, `LIP_ROUGHNESS` 0.36 — glossier magnifies a seam down the
  middle of the lower lip).

The app reloads the model on restart (or when switching character in Settings).

## Tune expressions

Edit the `EXPRESSIONS` table at the top of `xps_to_glb.py`, rebuild, then check with one tiled image:

```bash
npx --prefix apps/desktop electron-vite build   # only if app code changed
.claude/skills/chloe-avatar-pipeline/scripts/face_grid.sh v2            # all expressions
.claude/skills/chloe-avatar-pipeline/scripts/face_grid.sh v2 blink happy
# -> /tmp/ai-avatar-shots/v2-grid.png  (read this one image)
```

The face grid's fixed camera suits the studio look; for the menu look take close-ups with
`setExpressionOverride` and a camera at `head.y-0.02` (mouth) or the default menu framing.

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
  Upper lip line = `UPPER_LIP` (MiUp/Edge/Roll1/Roll2 `Out`, children of Head); lower lip = `LOWER_LIP` +
  `LipRidge*` (children of Jaw). Visemes move the upper lip too (`upper_lip()`: raise for aa/ih/ee, push
  forward for ou/oh) — a static upper lip looks wrong when talking. Use `jaw_open(deg)` (corners follow the
  jaw down, lower lip rolls in); `jaw()` alone leaves the corners high as hooks. Smiles use `smile_line()`:
  lip bones follow the corners with `CORNER_FALLOFF` (moving near-centre bones as much as the corners lifts
  the upper lip into triangles). Never move one lower-lip bone alone (reads as a cleft).
  `Bip_FaceUpperLipUp01/02` are mislabelled L/R — don't give them side-dependent x moves.
  Lower-lip inner bones (`MiLoIn`, `BumpLoIn`, `Ridge1In`) hang from Jaw, not from their `Out` partner;
  `with_inner()` moves them along automatically — without it the lip dents into two "holes".
- Judge mouth shapes at runtime strength: visemes peak at ~0.4 while talking, so a lip move must be
  2–3 mm at weight 1 to be visible. Check close-ups (`crop [0.22,0.40,0.42,0.62]` in the menu framing)
  and a burst while `previewVoice()` plays.
- Blinks (`expressions.ts` `Blinker`): close ~70 ms, hold, open ~170 ms; irregular gaps, partial and double blinks; blinks on gaze jumps; lids follow the gaze (down: extra closure, up: `lidUp`). Closure is split over two baked poses — `blinkHalf` (lids at 0.5 from the bones) then `blink` — so the lid follows the eyeball instead of cutting through it.
- Hair density: `densify_hair()` strengthens the hair alpha (`a' = min(1, a·1.2)^0.8`) — alpha only. Painting the scalp under the cards was tried (proximity, then ray casting) and dropped: it always caught visible skin and looked worse than sparse hair.
- Menu look post chain: RenderPass → GTAO → Bokeh DOF (focus = camera↔head distance each frame, `MENU.dof`) → bloom → grade → output.
- Speech gaze: `speechMotion.avert` — looks aside/up at the start of an utterance (60%) and at some pauses (20%), then back.
- Realism (`stage/materials.ts`, menu look): skin → MeshPhysicalMaterial with per-channel wrapped diffuse (only the diffuse term — wrapping specular makes red sparkles), clearcoat with procedural pore normals, sheen; hair → solid alpha-test pass + blended `_edge` pass and Kajiya-Kay strand highlights. `menuLook.ts` adds PCF soft shadows from the key light (aimed at the head via `setFocus`) and GTAO.
- Talking face: `stage/speechMotion.ts` (loudness envelope → `browUp` flashes, small nods, pause blinks, phrase-end nod); `lipSync.visemes()` smooths vowel shape (~110 ms) separately from opening (closes ~35 ms, opens ~70 ms); emotions fade to neutral 6 s after she stops talking (a smile leaves 20%). `browUp` is a custom expression baked here.
- Opening the jaw in a smile exposes the teeth edge and reads as a grimace; the welcoming smile is closed-lipped.
- The LED is its own mesh (`led`, a ring r 4.7–8 mm); the viewer replaces its material and drives colour by status (blue idle, amber working, red alert). The rip ships it magenta — always overridden. `stage/led.ts` patches the material with a circling bright arc + tail and per-status speed/flash (`MODES`).
- The top of the shoulders is hidden under the dress in the game: almost no UV space (samples the dark under-dress area) and geometry that crumples in the T-pose. `fix_shoulders()` corrective-smooths it, rebuilds its normals and paints the dark texture area with surrounding skin. A faint seam remains where the `arms` mesh meets `body` mid upper arm.

## Viewer gotchas

- Do **not** call `VRMUtils.combineSkeletons` (viewer.ts): on this 448-bone rig it corrupts skinning and the inner mouth explodes into spikes. If spikes reappear, render the plain GLB in three.js to tell pipeline bugs from runtime bugs.
- PBR materials need the `RoomEnvironment` env map the viewer sets up; MToon models (Nova) ignore it.
- Framing uses the head bone (`viewer.frame()`); the user can orbit, and double-click resets.

## New character from another rip

1. Put the XPS export in `characters/<name>/source/xna/`, add a `character.json` (copy chloe's; `model: "model.vrm"`, animations can point at `../default/animations/*.vrma`).
2. Check bone names first (quick parse of the `.mesh.ascii` header: bone count, then name/parent/position triples). Adjust the humanoid candidate lists in `glb_to_vrm.mjs` and bone names in `EXPRESSIONS` if the rig differs.
3. Add the model path to `.gitignore` if the source is a game rip.
