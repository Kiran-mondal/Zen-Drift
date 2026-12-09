# A village, built from the asset shelf

`scene.html` lays out the modelled assets at **real scale and real spacing**: two
cottages 6.0 m wide on either side of a 4.2 m road, a well 1.20 m across, a cart
with 1.10 m wheels, fences, lamp posts, oaks 8 m tall and pines, rocks, a slime in
the field, the hero and the fox on the road.

It is landscape, 1600 x 900, because the game runs in landscape only.

## Running it

Put the built models in `models/` beside `scene.html`, keep the file names, and
open it from a local server:

```
python3 -m http.server 8080
# http://localhost:8080/docs/map/scene.html
```

It needs `three.module.js`, `loaders/GLTFLoader.js` and
`utils/BufferGeometryUtils.js` beside it — the same layout the game uses under
`public/vendor/`.

## What the layout says

| Thing | Position | Why there |
|---|---|---|
| Road | along X, 4.2 m wide | the spine everything faces |
| Cottages | -13,-10 and 9,-12 | set back from the road, 6.0 x 4.5 m each |
| Well | 2, 4 | the middle of the village, where a well belongs |
| Cart | -6, 7 | parked off the road, shafts pointing out |
| Fences | -18..-12, -2.6 | along the road edge, 0.95 m posts |
| Lamp posts | every 8 m on the road | 2.0 m columns, lights at 1.9 m |
| Camp | 13..16, 7..9 | tent and fire away from the houses, downwind |
| Trees | rim | oaks and pines at the edge, never on the road |

## What this map still wants

The scene is honest about what is missing — these are the assets that would make
it a place rather than a layout:

| Asset | Why |
|---|---|
| **Ground texture / path tiles** | the road is one flat colour; a real road has edges and wear |
| **Wall and hedge segments** | fences alone do not enclose a village |
| **Market stall** | the middle of a village is where people trade |
| **Crops / field rows** | farmland at the edge, in rows, at real spacing |
| **Bridge and stream** | a road that crosses water gives the map depth |
| **Church or bell tower** | the tallest thing in a village, and the landmark |
| **Signpost** | at the road junction, readable at real size |

## What moves

The scene is not a still. Every frame it animates four things:

| What | How |
|---|---|
| **Tree crowns sway** | each oak and pine leans on its own phase and amplitude, so no two move together |
| **Doors swing** | the panel is hinged at its edge and turns about the hinge, opening and closing on a slow cycle |
| **Day and night** | the sun's height, colour and intensity, the sky and the fog all follow one curve; dusk warms it |
| **Weather** | every 24 seconds a shower passes: rain falls, the fog closes in from 190 m to 130 m, then clears |

Furniture is placed inside every house - table, two chairs, bed and hearth - so the
open door shows a room rather than an empty shell.

## Filling the ground

The first version left bare grass at the edges of the frame. Three things fixed it:

- the ground plane went from 300 m to **900 m**, so the horizon is out of shot
- **2,600 grass tufts** are instanced across the village and the fields
- a **ring of trees** at 30-40 m closes the middle distance

The camera also rose to 40 m and looks slightly further out, which puts more
village in the frame and less empty field.
