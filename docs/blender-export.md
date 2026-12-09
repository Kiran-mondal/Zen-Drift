# Getting a .blend into the game

A `.blend` file is a Blender project. The browser cannot read it, and the build
machine has no Blender — so the export happens on the machine that does, with the
script in this repository.

## One command

```bash
blender --background "Mountain_Terrain_Rock_and_Tree.blend" \
    --python scripts/blend_to_glb.py -- --out ./exports --max-mb 1.0
```

That writes one `.glb` per mesh, named after the object, and prints triangles and
weight for each piece — flagging anything over the game's budget.

## Options

| Option | Meaning |
|---|---|
| `--out DIR` | where the files go (default `./exports`) |
| `--max-mb N` | flag anything heavier than N megabytes (default 1.0) |
| `--max-tris N` | flag anything with more triangles (default 20,000) |
| `--one-file` | one `.glb` for the whole scene instead of one per object |
| `--apply-scale` | apply object scale before export |

## What the game accepts

| Limit | Value |
|---|---|
| Weight | ≤ 1 MB |
| Triangles | ≤ 20,000 |
| Texture | ≤ 1024 px |
| Format | glTF binary (`.glb`) |

A whole terrain or field will not pass — and should not. The game builds its own
world from a seed every run; a fixed landscape would replace that. Export the
**pieces** — a tree, a rock, a fence post — and those become props.

## Licence

`Grassy Field` by **metalix** is Creative Commons **Attribution 3.0**. Using it
means crediting him in the README and in `NOTICE`. A CC-BY asset with no credit is
a licence breach, not a detail.

The mountain file arrived with no licence file at all, so its terms are unknown
until its source is named.
