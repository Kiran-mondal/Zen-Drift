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
| Boulder | `sculta/rock.sculta` | 106 KB |
| Bush | `sculta/bush.sculta` | 53 KB |
| Tent | `sculta/tent.sculta` | 6 KB |
| Lamp post | `sculta/lantern.sculta` | 7 KB |
| Slime | `sculta/slime.sculta` | 53 KB |
| Gate | `sculta/gate.sculta` | 4 KB |
| Chestplate | `sculta/armour.sculta` | 5 KB |
| Helmet | `sculta/helmet.sculta` | 12 KB |
| Barrel | `sculta/barrel.sculta` | 9 KB |
| Torch | `sculta/torch.sculta` | 7 KB |
| Hut | `sculta/hut.sculta` | 6 KB |
| Fence | `sculta/fence.sculta` | 5 KB |

Every one is **watertight** (`WT=ok`), has no non-manifold edges (`NM=0`) and no
open boundaries (`B=0`) — Sculta refuses to export a model that fails those.

## Every asset here is ours

Nothing in this folder is derived from a third-party model. The models Kiran sent
were used as **reference for how things should look** — proportions, colours,
silhouettes — and then built again from scratch in Sculta-Pipe. So there is no
attribution to carry, no CC-BY to honour, and no licence that can change under us.

## Why these are 4–106 KB when the imported models were 5–27 MB

The imported models were scanned or sculpted meshes: tens of thousands of
triangles and a 2–4K texture each. These are built from primitives — a box is a
box — so the chest is 108 faces, not 49,926. They are also parametric: change a
number in the recipe and rebuild.

## Orientation

Everything is modelled **Z-up at metres**, the way Sculta works and the way the
game's camera expects it. Renders and map previews are composed **landscape**
(1600x900), because the game runs in landscape only and a portrait preview hides
the thing it is meant to show.

## Rebuild one

```bash
npx -y sculta-3d eval --strict --scene \
    --out assets/models/chest.glb \
    --render /tmp/chest.png --view iso < assets/sculta/chest.sculta
```

The recipe prints the invariants; if any of them fail, nothing is written.
