# Models built with Sculta

Four game assets, modelled in Sculta-Pipe — the recipe for each is beside the
model in `sculta/`, so any of them can be changed and rebuilt in one command.

| Model | Recipe | Weight |
|---|---|---|---|
| Hero | `sculta/hero.sculta` | 68 KB |
| Ember Fox | `sculta/fox.sculta` | 17 KB |
| Blue bird | `sculta/bird.sculta` | 44 KB |
| Treasure chest | `sculta/chest.sculta` | 7 KB |
| Campfire | `sculta/campfire.sculta` | 32 KB |
| Pine tree | `sculta/tree.sculta` | 18 KB |
| Sword | `sculta/sword.sculta` | 28 KB |

Every one is **watertight** (`WT=ok`), has no non-manifold edges (`NM=0`) and no
open boundaries (`B=0`) — Sculta refuses to export a model that fails those.

## Why these are 7–32 KB when the imported models were 5–27 MB

The imported models were scanned or sculpted meshes: tens of thousands of
triangles and a 2–4K texture each. These are built from primitives — a box is a
box — so the chest is 108 faces, not 49,926. They are also parametric: change a
number in the recipe and rebuild.

## Rebuild one

```bash
npx -y sculta-3d eval --strict --scene \
    --out assets/models/chest.glb \
    --render /tmp/chest.png --view iso < assets/sculta/chest.sculta
```

The recipe prints the invariants; if any of them fail, nothing is written.
