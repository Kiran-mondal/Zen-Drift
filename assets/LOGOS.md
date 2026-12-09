# The three marks, as geometry

The logos existed only as PNG and SVG. These are the same marks built as solid
models, so they can be lit, turned and rendered at any size instead of being
scaled as pixels.

| Mark | What it is | Model | Recipe |
|---|---|---|---|
| **Riftline Studios** | the rune R — kite head, two splayed legs, a bar through it | `logo-riftline.glb` | `sculta/logo-riftline.sculta` |
| **ZenCore engine** | a glowing core, two orbit rings, two satellites | `logo-zencore.glb` | `sculta/logo-zencore.sculta` |
| **ZenDrift game** | the same core with a green drift ring | `logo-zendrift.glb` | `sculta/logo-zendrift.sculta` |

## Why geometry instead of an image

| | PNG / SVG | Model |
|---|---|---|
| Scale | resamples, softens | any size, no loss |
| Lighting | baked in | lit by the scene |
| Turn | flat | can rotate, and the rings move |
| Change | redraw by hand | one number in the recipe |

The Riftline rune is a tube swept along its own path, so the stroke keeps one
thickness all the way round — a hand-drawn version always thins at the corners.

## A trap worth writing down

Sculta is **Z-up**. The rune drawn in the XY plane renders as a star lying on the
ground. It has to stand in **XZ**. The first attempt did exactly that wrong thing.

## Which to use where

| Place | Mark |
|---|---|
| Splash: first card | Riftline Studios |
| Splash: engine card | ZenCore |
| Splash: game card, favicon, bot avatar | ZenDrift |
| README, docs | the existing PNG/SVG still work; these are for anywhere the mark is rendered in 3D |
