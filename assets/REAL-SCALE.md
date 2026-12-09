# Real scale, object by object

Kiran's rule: a game may grow to several gigabytes if a single asset needs it —
but every asset has to match something real. So each model below is built to the
measurements of the real object, not to whatever looked nice.

| Asset | Real object | Dimensions used |
|---|---|---|
| Barrel | Wine barrel | 0.90 m tall, 0.56 m belly, 0.44 m ends, three hoops |
| Sea chest | Travelling chest | 0.90 × 0.55 × 0.62 m, two bands, brass lock, two hinges |
| Well | Village well | 1.20 m across, 0.90 m wall, 0.16 m thick, beam at 1.95 m |
| Cart wheel | Wagon wheel | 1.10 m across, 0.035 m rim section, iron hub |
| Door (hut) | House door | 1.00 × 0.55 m opening in a 1.60 m wall |
| Fence | Field fence | 0.95 m posts, rails at 0.38 m and 0.72 m |
| Torch | Wall torch | 0.70 m shaft, 0.20 m flame |
| Sword | Arming sword | 0.72 m blade, 0.20 m guard, 0.16 m grip |
| Cottage | Village house | 6.0 × 4.5 m, 2.6 m eaves, roof rising 1.6 m, chimney 1.6 m |
| Cart | Two-wheel farm cart | 2.2 × 1.2 m bed at 0.80 m, 1.10 m wheels, 1.6 m shafts |
| Oak | Mature oak | 8.0 m tall, trunk 0.44 m tapering to 0.26 m at 3.4 m, crown 5.6 m |

## Why the measurements matter more than the polygon count

A chest at 0.6 m and a chest at 0.9 m are the same shape and completely different
objects to a player standing next to them. Scale is what makes a world feel lived
in — and it costs nothing: the sea chest here is 7 KB whether it is 0.6 m or 0.9 m.

## Room to grow

Sculta models are parametric, so detail can be added without remodelling:

- Staves on the barrel instead of one revolved shell
- Individual planks and grain on the chest
- Mortar joints between stones on the well
- Iron tyre and wedge details on the wheel

Each of those is a few more lines in the recipe, and the file stays in the tens of
kilobytes. The gigabytes are there when an asset earns them — not before.
