# A world made of the models

`scene.html` is a showcase: the twelve models Kiran sent, placed in a scene of my
own design — a plateau at dusk, a fire in the middle, the winged knight on its
plinth, characters around the light, the animals at the rim, gear laid on the
grass.

It is not the game. It is proof that the models work together: each one is
scaled to a chosen height, dropped onto the ground by its own bounding box, and
lit by one sun, one cool rim and a warm point light at the fire.

## Running it

The models are not in this repository — 83 MB of them. Put them in `models/`
beside `scene.html`, keeping the file names, and open the page from a local
server:

```
python3 -m http.server 8080
# http://localhost:8080/docs/world/scene.html
```

It needs `three.module.js` and `loaders/GLTFLoader.js` + `utils/BufferGeometryUtils.js`
beside it, the same layout the game uses under `public/vendor/`.

## What each model became

| Model | In the scene |
|---|---|
| Winged knight | the centrepiece, on its plinth |
| Swordsman, warrior, mage, sheriff | the four figures around the fire |
| Treasure chest | behind the fire |
| Blue bird, wren | on the grass near the light |
| Giraffe | at the rim, behind the trees |
| Revolver, helmet, chestplate | laid out as loot |

## What this proves, and what it does not

It proves the models load, scale, stand on the ground and read as one world.

It does not prove they work inside the game's 3D view — that is a separate
problem, still open: the game's actor group does not draw a model that is
demonstrably in its scene.
