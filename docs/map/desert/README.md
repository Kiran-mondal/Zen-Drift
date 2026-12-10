# The desert

The second map. Sand, a road worn through it, and the things that survive out
there: dunes, cacti, palms at the water, and the bones of what did not.

Rendered landscape at 1600 x 900, like the plains.

## What is in it

| Thing | Count | Why there |
|---|---|---|
| Dunes | 9 | the big shapes, placed first so nothing floats above them |
| Cacti | 11 | scattered, never in a line |
| Palms | 5 | clustered around the well - palms grow where there is water |
| Ruins | 3 | sandstone walls, a fallen block, a standing pillar |
| Arches | 3 | weathered stone, the landmarks of the map |
| Dead wood | 6 | bare trunks, no leaves |
| Bones | 3 | ribs and a skull, half-buried |
| Caravan stop | 1 | two tents, two stalls, barrels, a cart wheel, a well |
| Hero, fox, bird, slimes | 6 | the player and what lives here |

## What the first render taught

- **The dunes were white.** A pale sand under a desert sun blows out and stops
  reading as a shape. They are a real sand colour now, and the exposure came down
  from 1.15 to 0.95.
- **The palms were spiky wheels.** Flat fronds at one height read as a spoke
  pattern. They arch out and droop now, which is what a palm actually does.
- **Nothing drew at all** until a render loop was added: the scene had no
  `requestAnimationFrame` and the first capture was a black rectangle.

## Running it

Models go in `models/` beside `scene.html`, with `three.module.js`,
`loaders/GLTFLoader.js` and `utils/BufferGeometryUtils.js` - the same layout the
game uses under `public/vendor/`.
