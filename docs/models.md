# The model shelf

Every 3D model Kiran has sent, sorted by what it is. Thirteen unique files; five
of the uploads were the same file sent twice.

**None of them are in the game yet.** They are catalogued here so the next step is
a decision rather than a hunt.

## Budget a model must meet before it ships

| Limit | Value | Why |
|---|---|---|
| Weight | ≤ 1 MB after compression | The whole game's code is about 130 KB |
| Triangles | ≤ 20,000 | More is invisible at this camera distance |
| Texture | ≤ 1024 px | 4K textures are most of the weight |
| Format | glTF binary (`.glb`) | What the loader takes |
| Rig | skeleton + walk/attack, for a character | A statue cannot walk |

## Characters — four

| File | Model | Triangles | Weight | Height | Verdict |
|---|---|---|---|---|---|
| `urw6es6e.glb` | Young swordsman, green tunic, sword | 97,917 | 7.6 MB | 1.55 | **Best fit for the hero** — but needs decimating |
| `e69xh88a.glb` | Warrior, feathered headdress, red cape | 39,109 | 6.1 MB | 1.80 | Boss, or a store skin |
| `yywxwrps.glb` | Sheriff, hat and star | 39,199 | 5.7 MB | 1.90 | Wrong world — hold |
| `x29vgjrt.glb` | Small robed mage with staff | 39,957 | 5.1 MB | 0.90 | Companion, or a lobby shopkeeper |

All four are static meshes: no skeleton, no animation.

## Components — four

| File | Model | Triangles | Weight | Verdict |
|---|---|---|---|---|
| `rriihb0q.glb` | Revolver, teal inlay | 38,933 | **1.6 MB** | A gun — the game already has three |
| `yvx2r.glb` | Battle-worn chestplate | 39,186 | 7.0 MB | Armour item |
| `3tspg3rw.glb` | Ornate embroidered vest | 39,192 | 6.6 MB | Shirt item |
| `dwawbxqn-3.glb` | Spartan-style helmet | **215,280** | **26.8 MB** | Helmet slot — needs heavy compression |

## Birds and animals — four

| File | Model | Triangles | Weight | Verdict |
|---|---|---|---|---|
| `ytuuh.glb` | Stylised blue bird | **9,799** | **0.8 MB** | **Ready now** — a companion |
| `gshze.glb` | Wren / robin | 39,198 | 6.0 MB | Wildlife, but photoreal against a painted world |
| `ygon6nxo.glb` | Cockatiel | 39,200 | 6.6 MB | Pet, same style problem |
| `0anub.glb` | Giraffe | 39,198 | 4.6 MB | 5.2 units tall — taller than the camera likes |

## Monuments — one

| File | Model | Triangles | Weight | Verdict |
|---|---|---|---|---|
| `9avf4rsj.glb` | Winged knight on a plinth | 39,194 | 6.5 MB | A boss, or a statue in the lobby |

## Duplicates

Five uploads were repeats of the same file: `9avf4rsj` three times,
`3tspg3rw`, `rriihb0q` and `yvx2r` twice each.

## What has to happen first

1. **Compress** — Draco geometry, textures to 1024 px. Expect 80–90 % off.
2. **Add the loader** — `GLTFLoader` (105 KB) beside the vendored three.js, fetched lazily.
3. **Decimate the swordsman** — 97,917 triangles is five times what a hero needs.
4. **Rig, or fake it** — no model here has a skeleton, so a character needs either a
   proper rig or a procedural walk and swing.
