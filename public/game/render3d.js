// ZenDrift — the same run, drawn in three dimensions.
//
// Nothing is loaded from a model file: every shape below is a primitive with a
// size and a colour, so the 3D view keeps the rule the 2D one set — nothing to
// download. It reads the same engine state, so both views show one game: the
// hero walks, monsters hunt, chests open, drops land.

/* --------------------------------------------------------- fetching files ---
   The deployed host will not send a model or three.js whole - a 23 KB .glb
   answers 500 while a 49 KB stylesheet answers 200 - so every file is asked for
   in 24 KB slices of base64 and put back together here. Slower, and it works. */
async function fetchSliced(folder, name) {
  const parts = [];
  let total = 1;
  for (let i = 0; i < total; i += 1) {
    const response = await fetch(`/api/asset/${folder}/${name}?i=${i}`);
    if (!response.ok) throw new Error(`${name}: slice ${i} -> ${response.status}`);
    const slice = await response.json();
    total = slice.total;
    parts.push(slice.b64);
  }
  const binary = atob(parts.join(''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

/* three.js is 655 KB and the host refuses to send it in one piece, so it is
   loaded dynamically: the direct import first, then the slices if that fails.
   Top-level await keeps the rest of this file written as if it were static. */
const THREE = await (async () => {
  try {
    return await import('/vendor/three.module.js');
  } catch {
    const bytes = await fetchSliced('vendor', 'three.module.js');
    const url = URL.createObjectURL(new Blob([bytes], { type: 'text/javascript' }));
    return import(url);
  }
})();

import { TILE, T, MAP_W, MAP_H, circleBlocked, REGIONS } from './engine/world.js';
import { PALETTE } from './render.js';
import { PETS } from './engine/pet.js';

const U = 1 / TILE;                 // world pixels -> scene units: one tile is one unit
const CAM_UP = 4.0;                 // how high the camera sits above the hero
const CAM_BACK = 8.0;               // and how far behind

// The lobby is about the character, not the map: the camera comes in close and
// looks at the chest rather than the ground, so the hero fills the frame.
const LOBBY_HOUR = 11;   // the lobby's light: late morning, always
const LOBBY_CAM_UP = 2.25;
const LOBBY_CAM_BACK = 4.55;
const LOBBY_LOOK_AT = 1.05;

// Ground reads as ground when the low tiles sit lower than the walkable ones.
const TILE_HEIGHT = {
  [T.WATER]: 0.16,
  [T.LAVA]: 0.18,
  [T.WALL]: 2.4,
};
const GROUND_HEIGHT = 0.5;

/* Every prop the map generator can place, as a handful of primitives. */
const PROP_PARTS = {
  tree: [
    { shape: 'cyl', r1: 0.1, r2: 0.15, h: 0.9, y: 0.45, colour: '#43301f' },
    { shape: 'cards', w: 1.15, h: 1.9, y: 0.75, colour: '#2f6b45', cards: true },
    { shape: 'cards', w: 0.9, h: 1.5, y: 1.05, colour: '#2f6b45', cards: true },
  ],
  bush: [{ shape: 'sphere', r: 0.36, y: 0.26, colour: '#356b45', displace: 0.10, sss: 0.10 }],
  rock: [{ shape: 'dodeca', r: 0.4, y: 0.24, colour: '#6a6f78', displace: 0.08 }],
  pillar: [{ shape: 'box', w: 0.55, h: 2.2, d: 0.55, y: 1.1, colour: '#8a8296' }],
  cactus: [{ shape: 'cyl', r1: 0.16, r2: 0.16, h: 1.2, y: 0.6, colour: '#3f7a4a' }],
  stalagmite: [{ shape: 'cone', r: 0.34, h: 1.4, y: 0.7, colour: '#4a4458' }],
  reed: [{ shape: 'cyl', r1: 0.05, r2: 0.05, h: 0.95, y: 0.48, colour: '#5d7a4a' }],
  crystal: [{ shape: 'octa', r: 0.4, y: 0.5, colour: '#6fd6ff', emissive: '#1d5f7a' }],
  rubble: [{ shape: 'box', w: 0.5, h: 0.22, d: 0.5, y: 0.11, colour: '#5a5560' }],
  emberrock: [{ shape: 'dodeca', r: 0.45, y: 0.28, colour: '#7a3a2a', emissive: '#3a1208' }],
};

const MONSTER_MODEL = {
  slime: 'slime',
  wolf: 'wolf',
  skeleton: 'skeleton',
  golem: 'golem',
  wraith: 'wraith',
  warden: 'warden',
};

const MONSTER_LOOK = {
  slime: { shape: 'blob', colour: '#5ecf8a' },
  wolf: { shape: 'beast', colour: '#8b8f98' },
  skeleton: { shape: 'archer', colour: '#d9d3c2' },
  golem: { shape: 'heavy', colour: '#7b7468' },
  wraith: { shape: 'ghost', colour: '#8f7ad6' },
  warden: { shape: 'boss', colour: '#c1552f' },
};

const WILDLIFE_LOOK = {
  deer: { shape: 'beast', colour: '#b58a5e' },
  boar: { shape: 'beast', colour: '#6d5a4a' },
  bird: { shape: 'bird', colour: '#d8dde6' },
};

function partGeometry(part) {
  switch (part.shape) {
    case 'cyl': return new THREE.CylinderGeometry(part.r1, part.r2, part.h, 8);
    case 'cone': return new THREE.ConeGeometry(part.r, part.h, 8);
    case 'box': return new THREE.BoxGeometry(part.w, part.h, part.d);
    case 'sphere': return new THREE.SphereGeometry(part.r, 10, 8);
    case 'dodeca': return new THREE.DodecahedronGeometry(part.r, 0);
    case 'octa': return new THREE.OctahedronGeometry(part.r, 0);
    case 'cards': {
      // two quads crossed at 90 degrees: from any angle one of them faces you
      const w = part.w || 1.1;
      const h = part.h || 1.9;
      const hw = w / 2;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([
        -hw, 0, 0, hw, 0, 0, hw, h, 0, -hw, h, 0,
        0, 0, -hw, 0, 0, hw, 0, h, hw, 0, h, -hw,
      ]), 3));
      g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([
        0, 0, 1, 0, 1, 1, 0, 1,
        0, 0, 1, 0, 1, 1, 0, 1,
      ]), 2));
      g.setIndex([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]);
      g.computeVertexNormals();
      return g;
    }
    default: return new THREE.BoxGeometry(0.4, 0.4, 0.4);
  }
}

/* ---------------------------------------------------------- PBR textures ---
   Nothing is downloaded: each map is drawn into a canvas at boot. A detail map
   gives the surface a grain, a roughness map makes the grain catch the light
   differently, and a normal map makes the light bend across it. Three small
   textures, shared by every material that asks for the same name. */

const textureCache = new Map();

function noiseTexture(kind, size = 128) {
  const key = `${kind}:${size}`;
  if (textureCache.has(key)) return textureCache.get(key);

  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  const image = ctx.createImageData(size, size);
  const data = image.data;

  // a cheap value-noise: a few octaves of a hash, so it reads as grain and not
  // as static. Deterministic, so the same surface looks the same every boot.
  const hash = (x, y) => {
    let h = (x * 374761393 + y * 668265263) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177) | 0;
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  const value = (x, y) => {
    let v = 0;
    let amp = 0.5;
    let scale = 0.09;
    for (let o = 0; o < 4; o++) {
      const sx = x * scale;
      const sy = y * scale;
      const x0 = Math.floor(sx), y0 = Math.floor(sy);
      const fx = sx - x0, fy = sy - y0;
      const a = hash(x0, y0), b = hash(x0 + 1, y0);
      const c = hash(x0, y0 + 1), d = hash(x0 + 1, y0 + 1);
      const top = a + (b - a) * fx;
      const bottom = c + (d - c) * fx;
      v += (top + (bottom - top) * fy) * amp;
      amp *= 0.5;
      scale *= 2;
    }
    return v;
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const n = value(x, y);
      const i = (y * size + x) * 4;
      if (kind === 'colour') {
        const v = 0.72 + n * 0.5;
        data[i] = data[i + 1] = data[i + 2] = Math.min(255, v * 255);
      } else if (kind === 'rough') {
        const v = 0.55 + n * 0.45;
        data[i] = data[i + 1] = data[i + 2] = Math.min(255, v * 255);
      } else if (kind === 'ao') {
        // ambient occlusion: the dark where a surface dips. The same noise the
        // normal map uses, pushed down in the hollows - the crevice is what makes
        // a rock look like a rock and not a grey ball.
        const v = 0.45 + Math.pow(n, 0.7) * 0.55;
        data[i] = data[i + 1] = data[i + 2] = Math.min(255, v * 255);
      } else if (kind === 'height') {
        // a plain height field, for the displacement map to push vertices with
        const v = n * 255;
        data[i] = data[i + 1] = data[i + 2] = Math.min(255, v);
      } else {
        // a normal map from the same noise: the slope of the height field
        const dx = value(x + 1, y) - value(x - 1, y);
        const dy = value(x, y + 1) - value(x, y - 1);
        const nx = -dx * 4, ny = -dy * 4, nz = 1;
        const len = Math.hypot(nx, ny, nz) || 1;
        data[i] = Math.round((nx / len * 0.5 + 0.5) * 255);
        data[i + 1] = Math.round((ny / len * 0.5 + 0.5) * 255);
        data[i + 2] = Math.round((nz / len * 0.5 + 0.5) * 255);
      }
      data[i + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = 2;
  textureCache.set(key, texture);
  return texture;
}

/* An alpha map for a tree card: the canvas is transparent except for the
   needles. One flat card then reads as a whole branch, which is the whole point -
   modelling every needle would cost more than the rest of the forest put on top. */
let foliageTexture = null;
function pineCardTexture() {
  if (foliageTexture) return foliageTexture;
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, size, size);
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  // a conifer silhouette: a spine with needles fanning out, narrowing to the tip
  for (let i = 0; i < 110; i++) {
    const t = i / 110;
    const y = size * (1 - t);
    const half = size * 0.42 * (1 - t * 0.82);
    for (const side of [-1, 1]) {
      const len = half * (0.5 + rnd() * 0.5);
      ctx.strokeStyle = `rgba(${28 + (rnd() * 30) | 0}, ${88 + (rnd() * 55) | 0}, ${46 + (rnd() * 36) | 0}, 1)`;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(size / 2, y);
      ctx.lineTo(size / 2 + side * len, y - len * 0.4);
      ctx.stroke();
    }
  }
  // snow on the upper branches: white over the top third
  for (let i = 0; i < 26; i++) {
    const t = 0.66 + rnd() * 0.34;
    const y = size * (1 - t);
    const half = size * 0.42 * (1 - t * 0.82);
    ctx.strokeStyle = 'rgba(244, 250, 255, 0.92)';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(size / 2 - half * (0.5 + rnd() * 0.4), y - 1);
    ctx.lineTo(size / 2 + half * (0.5 + rnd() * 0.4), y - 3);
    ctx.stroke();
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.anisotropy = 2;
  foliageTexture = texture;
  return texture;
}

/** The maps that make a surface read as a material rather than a colour. */
function pbrMaps(repeat = 1) {
  const map = noiseTexture('colour').clone();
  const roughnessMap = noiseTexture('rough').clone();
  const normalMap = noiseTexture('normal').clone();
  const aoMap = noiseTexture('ao').clone();
  const displacementMap = noiseTexture('height').clone();
  for (const t of [map, roughnessMap, normalMap, aoMap, displacementMap]) {
    t.needsUpdate = true;
    t.repeat.set(repeat, repeat);
  }
  return { map, roughnessMap, normalMap, aoMap, displacementMap };
}

/* Sun-tinted fog. The air is warm toward the sun and blue away from it; three
   gives one fog colour, so the fragment shader is patched to mix a second one
   by how close the view ray is to the sun. Direction only - no extra pass. */
const fogSunDir = { value: new THREE.Vector3(0.3, 0.5, 0.2) };
const fogSunColour = { value: new THREE.Color('#ffd9a0') };

function sunFog(mat) {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uFogSunDir = fogSunDir;
    shader.uniforms.uFogSunColour = fogSunColour;
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        '#include <common>\nuniform vec3 uFogSunDir;\nuniform vec3 uFogSunColour;',
      )
      .replace(
        'gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );',
        'vec3 fogView = normalize(-vViewPosition);\n' +
        'vec3 sunView = normalize((viewMatrix * vec4(uFogSunDir, 0.0)).xyz);\n' +
        'float sunAmt = pow(max(dot(fogView, sunView), 0.0), 6.0);\n' +
        'gl_FragColor.rgb = mix(gl_FragColor.rgb, mix(fogColor, uFogSunColour, sunAmt), fogFactor);',
      );
  };
  mat.customProgramCacheKey = () => 'sunfog';
  return mat;
}

function material(colour, extra = {}) {
  const { pbr = true, repeat = 2, displace = 0, sss = 0, ...rest } = extra;
  if (!pbr) return new THREE.MeshLambertMaterial({ color: colour, ...rest });
  const maps = pbrMaps(repeat);
  const mat = new THREE.MeshStandardMaterial({
    color: colour,
    roughness: 0.85,
    metalness: 0.0,
    aoMapIntensity: 0.75,
    // the environment map lights the sky side of everything; kept low so the
    // sun and the hemisphere light still do the shaping
    envMapIntensity: 0.35,
    ...maps,
    ...rest,
  });
  // displacement: push the vertices along their normal by the height field, so a
  // rock has an edge and a bush has a lump instead of a clean primitive
  if (displace > 0) {
    mat.displacementMap = maps.displacementMap;
    mat.displacementScale = displace;
  }
  // subsurface scattering, the cheap version: skin and leaves are not opaque -
  // light gets in a little way and comes back out. That is a faint glow of the
  // material's own colour, strongest where the surface is thinnest.
  if (sss > 0) {
    mat.emissive = new THREE.Color(colour);
    mat.emissiveIntensity = sss;
  }
  return sunFog(mat);
}

/* ------------------------------------------------------------- the actors */

function contactShadow(radius = 0.42) {
  const shadow = new THREE.Mesh(
    new THREE.CircleGeometry(radius, 16),
    new THREE.MeshBasicMaterial({ color: '#000000', transparent: true, opacity: 0.26, depthWrite: false }),
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.02;
  return shadow;
}

function heroFigure() {
  // A figure, not a stack of shapes: shoulders, two arms, two legs, a neck and a
  // head that sits on it. Every part is a volume with three dimensions, lit from
  // one side, so the model reads as solid from any camera angle.
  const group = new THREE.Group();
  const skin = material('#e8b48a', { sss: 0.10 });
  const tunic = material('#4a7ec0');
  const cloth = material('#2f3b52');
  const leather = material('#6b4a2f');

  const mesh = (geometry, material_, x, y, z) => {
    const m = new THREE.Mesh(geometry, material_);
    m.position.set(x, y, z);
    m.castShadow = true;
    group.add(m);
    return m;
  };

  // legs: two tapered cylinders, feet slightly apart
  mesh(new THREE.CylinderGeometry(0.085, 0.075, 0.42, 10), cloth, -0.09, 0.21, 0);
  mesh(new THREE.CylinderGeometry(0.085, 0.075, 0.42, 10), cloth, 0.09, 0.21, 0);
  mesh(new THREE.BoxGeometry(0.13, 0.07, 0.2), leather, -0.09, 0.035, 0.03);
  mesh(new THREE.BoxGeometry(0.13, 0.07, 0.2), leather, 0.09, 0.035, 0.03);

  // hips and torso: a taper, widest at the shoulders
  mesh(new THREE.CylinderGeometry(0.17, 0.15, 0.14, 12), cloth, 0, 0.47, 0);
  const torso = mesh(new THREE.CylinderGeometry(0.22, 0.17, 0.44, 14), tunic, 0, 0.74, 0);
  torso.rotation.y = Math.PI / 14;

  // shoulders and arms, hanging at the sides
  mesh(new THREE.SphereGeometry(0.075, 10, 8), tunic, -0.2, 0.93, 0);
  mesh(new THREE.SphereGeometry(0.075, 10, 8), tunic, 0.2, 0.93, 0);
  mesh(new THREE.CylinderGeometry(0.055, 0.05, 0.34, 8), skin, -0.21, 0.74, 0.01);
  const rightArm = mesh(new THREE.CylinderGeometry(0.055, 0.05, 0.34, 8), skin, 0.21, 0.74, 0.01);

  // neck and head, with a face plane so the front is unmistakable
  mesh(new THREE.CylinderGeometry(0.05, 0.055, 0.08, 8), skin, 0, 0.99, 0);
  const head = mesh(new THREE.SphereGeometry(0.14, 16, 12), skin, 0, 1.12, 0);
  head.scale.set(1, 1.08, 0.95);
  const hair = mesh(new THREE.SphereGeometry(0.145, 16, 12), material('#3a2a1e'), 0, 1.15, -0.01);
  hair.scale.set(1, 0.82, 1);
  mesh(new THREE.BoxGeometry(0.05, 0.02, 0.02), material('#2a1c14'), -0.05, 1.14, 0.13);
  mesh(new THREE.BoxGeometry(0.05, 0.02, 0.02), material('#2a1c14'), 0.05, 1.14, 0.13);

  // the sword, held in the right hand, swinging on atkTimer
  const arm = new THREE.Group();
  arm.position.set(0.21, 0.62, 0.03);
  const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.14, 8), leather);
  grip.rotation.x = Math.PI / 2;
  const guard = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.03, 0.035), material('#8a6a3a'));
  guard.position.z = 0.07;
  const blade = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.012, 0.62), material('#cfd6e2'));
  blade.position.z = 0.4;
  blade.castShadow = true;
  arm.add(grip, guard, blade);
  group.add(arm);

  group.add(contactShadow());
  group.userData.arm = arm;
  group.userData.rightArm = rightArm;
  return group;
}

function monsterFigure(type) {
  const look = MONSTER_LOOK[type] || MONSTER_LOOK.slime;
  const group = new THREE.Group();
  const body = material(look.colour);

  switch (look.shape) {
    case 'blob': {
      const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.42, 12, 10), body);
      mesh.scale.set(1, 0.72, 1);
      mesh.position.y = 0.32;
      group.add(mesh);
      break;
    }
    case 'beast': {
      const torso = new THREE.Mesh(new THREE.BoxGeometry(0.86, 0.44, 0.46), body);
      torso.position.y = 0.36;
      const head = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.28, 0.3), body);
      head.position.set(0, 0.44, 0.42);
      group.add(torso, head);
      break;
    }
    case 'archer': {
      const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.22, 0.8, 8), body);
      torso.position.y = 0.42;
      const skull = new THREE.Mesh(new THREE.SphereGeometry(0.17, 10, 8), body);
      skull.position.y = 0.9;
      const bow = new THREE.Mesh(new THREE.TorusGeometry(0.28, 0.03, 6, 12), material('#8a6a3a'));
      bow.position.set(0.26, 0.55, 0.1);
      bow.rotation.y = Math.PI / 2;
      group.add(torso, skull, bow);
      break;
    }
    case 'heavy': {
      const torso = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.9, 0.7), body);
      torso.position.y = 0.55;
      const head = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.36, 0.4), body);
      head.position.y = 1.16;
      group.add(torso, head);
      break;
    }
    case 'ghost': {
      const body2 = new THREE.Mesh(
        new THREE.ConeGeometry(0.45, 1.2, 8),
        material(look.colour, { transparent: true, opacity: 0.72 }),
      );
      body2.position.y = 0.62;
      group.add(body2);
      break;
    }
    case 'boss': {
      const torso = new THREE.Mesh(new THREE.BoxGeometry(1.3, 1.3, 1.0), body);
      torso.position.y = 0.75;
      const head = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.44, 0.46), material('#e08a3c'));
      head.position.y = 1.55;
      const hornL = new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.4, 6), material('#2b1a12'));
      hornL.position.set(-0.2, 1.86, 0);
      const hornR = hornL.clone();
      hornR.position.x = 0.2;
      group.add(torso, head, hornL, hornR);
      break;
    }
    default:
      group.add(new THREE.Mesh(new THREE.SphereGeometry(0.4, 10, 8), body));
  }
  group.add(contactShadow(look.shape === 'boss' ? 0.9 : 0.4));
  return group;
}

function wildlifeFigure(type) {
  const look = WILDLIFE_LOOK[type] || WILDLIFE_LOOK.deer;
  const group = new THREE.Group();
  const body = material(look.colour);
  if (look.shape === 'bird') {
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.14, 8, 6), body);
    mesh.position.y = 0.55;
    group.add(mesh);
  } else {
    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.36, 0.34), body);
    torso.position.y = 0.42;
    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.34, 6), body);
    neck.position.set(0, 0.66, 0.26);
    group.add(torso, neck);
  }
  return group;
}

/** A name over a head, drawn into a texture: still no asset to download. */
function nameSprite(name) {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  ctx.font = 'bold 30px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const width = Math.min(240, ctx.measureText(name).width + 30);
  ctx.fillStyle = 'rgba(6, 10, 18, 0.55)';
  ctx.fillRect(128 - width / 2, 12, width, 40);
  ctx.fillStyle = '#eaf2ff';
  ctx.fillText(name, 128, 33);
  const texture = new THREE.CanvasTexture(canvas);
  const sprite = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false }),
  );
  sprite.scale.set(2.1, 0.52, 1);
  sprite.position.y = 1.6;
  return sprite;
}

/** Two players must not look alike: the name decides the coat. */
function peerTint(name) {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) | 0;
  const hue = Math.abs(hash) % 360;
  return `hsl(${hue}, 55%, 55%)`;
}

/* ------------------------------------------------------------- the shelf ---
   Every model in public/models/, by name. The primitive figure stays on screen
   until its model has arrived, so nothing waits on a download and a missing file
   is a silent fallback rather than a blank screen. */
/* What the device can afford. Filled in once the renderer knows what it is running on. */
const QUALITY = { grass: 5200, shadow: 1024, pixelRatio: 1 };

const MODEL_FILES = {
  arch: '/models/arch.glb',
  interior: '/models/interior.glb',
  watcher: '/models/watcher.glb',
  'pet-cat': '/models/pet-cat.glb',
  armour: '/models/armour.glb',
  bed: '/models/bed.glb',
  bones: '/models/bones.glb',
  bridge: '/models/bridge.glb',
  cat: '/models/cat.glb',
  child: '/models/child.glb',
  crops: '/models/crops.glb',
  deadwood: '/models/deadwood.glb',
  dog: '/models/dog.glb',
  door: '/models/door.glb',
  dune: '/models/dune.glb',
  hearth: '/models/hearth.glb',
  hedge: '/models/hedge.glb',
  helmet: '/models/helmet.glb',
  horse: '/models/horse.glb',
  palm: '/models/palm.glb',
  smith: '/models/smith.glb',
  stairs: '/models/stairs.glb',
  stall: '/models/stall.glb',
  sword: '/models/sword.glb',
  torch: '/models/torch.glb',
  villager_f: '/models/villager_f.glb',
  villager_m: '/models/villager_m.glb',
  wall: '/models/wall.glb',
  wheel: '/models/wheel.glb',
  barrel: '/models/barrel.glb',
  chest_old: '/models/chest.glb',
  tree_simple: '/models/tree.glb',

  hero: '/models/hero.glb',
  companion: '/models/companion-bird.glb',
  bird: '/models/bird.glb',
  hero_red: '/models/hero_red.glb',
  hero_green: '/models/hero_green.glb',
  hero_gold: '/models/hero_gold.glb',
  fox: '/models/fox.glb',
  house: '/models/house.glb',
  hut: '/models/hut.glb',
  chest: '/models/chest_real.glb',
  tree: '/models/tree_real.glb',
  mango: '/models/tree-mango.glb',
  cherry: '/models/tree-cherry.glb',
  apple: '/models/tree-apple.glb',
  spruce: '/models/tree-spruce.glb',
  rock: '/models/rock.glb',
  barrel: '/models/barrel_real.glb',
  cart: '/models/cart.glb',
  well: '/models/well.glb',
  lantern: '/models/lantern.glb',
  tent: '/models/tent.glb',
  campfire: '/models/campfire.glb',
  fence: '/models/fence.glb',
  gate: '/models/gate.glb',
  // These names were wired into the world and into the monsters before the files
  // were listed here. loadModel returns null for a name it cannot find, every
  // caller catches that, and the swap silently never happened.
  slime: '/models/slime.glb',
  wolf: '/models/wolf.glb',
  skeleton: '/models/skeleton.glb',
  golem: '/models/golem.glb',
  wraith: '/models/wraith.glb',
  warden: '/models/warden.glb',
  bush: '/models/bush.glb',
  ruin: '/models/ruin.glb',
  cactus: '/models/cactus.glb',
  // the camp's furniture: the same trap as the monsters - a name the registry does
  // not hold loads as null, and the caller quietly falls back to nothing at all
  chair: '/models/chair.glb',
  table: '/models/table.glb',
  camp: '/models/camp.glb',
};


/* --------------------------------------------------------- fetching files ---
   The deployed host will not send a model or three.js whole - a 23 KB .glb
   answers 500 while a 49 KB stylesheet answers 200 - so every file is asked for
   in 24 KB slices of base64 and put back together here. Slower, and it works. */

const modelCache = new Map();
let gltfModule = null;

/* Height in metres each model is normalised to. A model with its own idea of
   scale would be a giant or a toy next to the hero, so every one is measured
   and scaled to the size the object actually is. */
const MODEL_HEIGHT = {
  hero: 1.78, companion: 0.55, fox: 0.55, bird: 0.34,
  'pet-cat': 0.45, interior: 1.1, watcher: 2.44, arch: 3.4, bed: 0.6, bridge: 1.2, cat: 0.3, child: 1.2, crops: 0.6,
  deadwood: 1.4, dog: 0.6, door: 2.1, dune: 1.6, hearth: 1.2, hedge: 1.0,
  horse: 1.6, palm: 7.0, smith: 1.8, stairs: 1.2, stall: 2.2, torch: 1.6,
  villager_f: 1.7, villager_m: 1.75, wall: 2.4, wheel: 0.8, armour: 0.6,
  helmet: 0.3, sword: 0.9, bones: 0.4, barrel: 0.9, crops: 0.6,

  hero_red: 1.81, hero_green: 1.81, hero_gold: 1.81,
  house: 4.5, hut: 2.8, chest: 0.62, tree: 8.0,
  mango: 8.5, cherry: 8.0, apple: 5.5, spruce: 18.0,
  rock: 0.9, barrel: 0.9, cart: 1.3, well: 2.4,
  lantern: 2.2, tent: 1.4, campfire: 0.5, fence: 0.95, gate: 2.3,
  camp: 1.93,          // its true height: a grown hero cannot stand under it
};

async function loadModel(name) {
  if (modelCache.has(name)) return modelCache.get(name);
  const file = MODEL_FILES[name];
  if (!file) return null;
  if (!gltfModule) gltfModule = import('/vendor/loaders/GLTFLoader.js');
  const { GLTFLoader } = await gltfModule;
  const bytes = await fetchSliced('models', file.replace('/models/', ''));
  const gltf = await new Promise((resolve, reject) => {
    new GLTFLoader().parse(bytes, '', resolve, reject);
  });
  const model = gltf.scene;
  const target = MODEL_HEIGHT[name] || 1;
  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  model.scale.setScalar(target / Math.max(size.y || 1, 0.0001));
  // feet on the ground, middle over the spot - a model's own origin is arbitrary
  const scaled = new THREE.Box3().setFromObject(model);
  const centre = scaled.getCenter(new THREE.Vector3());
  model.position.set(-centre.x, -scaled.min.y, -centre.z);
  model.traverse((node) => {
    if (node.isMesh) {
      node.castShadow = true;
      node.receiveShadow = true;
    }
  });
  modelCache.set(name, model);
  if (typeof window !== 'undefined') {
    window.__models = { ...(window.__models || {}), [name]: 'loaded' };
  }
  return model;
}



/* The lobby stands on its own ground. It is not the game's field with the props
   removed - it is paving and a road, so a player can tell at a glance that they
   are home and not out in the wilds. */
function buildLobbyGround(group) {
  const paving = new THREE.Mesh(
    new THREE.PlaneGeometry(120, 120),
    new THREE.MeshStandardMaterial({ color: '#3f6b32', roughness: 1 }),
  );
  paving.rotation.x = -Math.PI / 2;
  paving.receiveShadow = true;
  group.add(paving);

  const road = new THREE.Mesh(
    new THREE.BoxGeometry(9, 0.04, 60),
    new THREE.MeshStandardMaterial({ color: '#5a5148', roughness: 1 }),
  );
  road.position.set(0, 0.02, 0);
  road.receiveShadow = true;
  group.add(road);

  /* Grass, laid like a carpet: a scatter of small blades over the paving, thick
     enough that the ground reads as ground rather than as a grey floor. One
     instanced mesh, so a few thousand blades cost one draw call. */
  const blades = QUALITY.grass;
  const grass = new THREE.InstancedMesh(
    new THREE.ConeGeometry(0.055, 0.30, 4),
    new THREE.MeshStandardMaterial({ color: '#4f7a3a', roughness: 1 }),
    blades,
  );
  const gm = new THREE.Matrix4();
  const gq = new THREE.Quaternion();
  const gs = new THREE.Vector3();
  const gp = new THREE.Vector3();
  let planted = 0;
  let guard = 0;
  while (planted < blades && guard < blades * 6) {
    guard++;
    // two thirds of the blades go where the camera actually looks, so the lawn
    // is thick under the hero and thins out toward the edge of the street
    const near = Math.random() < 0.66;
    const spread = near ? 16 : 46;
    const x = (Math.random() - 0.5) * spread;
    const z = (Math.random() - 0.5) * spread;
    if (Math.abs(x) < 2.2) continue;            // keep the road clear
    const scale = 0.7 + Math.random() * 0.9;
    gp.set(x, 0.15 * scale, z);
    gs.set(scale, scale, scale);
    gq.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.random() * Math.PI);
    gm.compose(gp, gq, gs);
    grass.setMatrixAt(planted, gm);
    planted++;
  }
  grass.count = planted;
  grass.instanceMatrix.needsUpdate = true;
  grass.receiveShadow = true;
  group.add(grass);

  // a kerb either side of the road, so it reads as a street and not a stripe
  for (const side of [-1, 1]) {
    const kerb = new THREE.Mesh(
      new THREE.BoxGeometry(0.4, 0.12, 60),
      new THREE.MeshStandardMaterial({ color: '#6b6257', roughness: 1 }),
    );
    kerb.position.set(side * 4.7, 0.06, 0);
    kerb.receiveShadow = true;
    group.add(kerb);
  }
}

/* ---------------------------------------------------------- lobby village ---
   The lobby is a place, not a backdrop. Once the models are in, the street gets
   real houses, trees, lanterns and a market around the hero, laid out once at
   the spot the hero is standing on and then left alone. */
const LOBBY_NPCS = [
  // travellers and townsfolk: the street has people in it, and each one is a model
  // that was sitting in the folder unread
  ['hero_red', -2.4, 2.2, 2.6],
  ['hero_green', 2.6, 2.6, -2.5],
  ['hero_gold', -4.2, -0.6, 1.4],
  ['villager_m', -1.2, -3.4, 0.4],
  ['villager_f', 1.4, -3.6, -0.5],
  ['smith', -3.0, 1.0, 1.9],
  ['child', 0.8, 3.2, 2.9],
  ['horse', 4.6, -2.2, 1.1],
  ['dog', -1.8, 1.6, 0.9],
  ['cat', 2.2, 1.2, 2.2],
  ['watcher', 0, -6.2, 3.14],
];

const LOBBY_PROPS = [
  // The four buildings stood behind the hero as big flat slabs - at this camera
  // distance an untextured box reads as a blue rectangle, not as a house. A hedge
  // and a line of trees do the same job of closing the street without that.
  ['bush', -7, -6, 0.0], ['bush', 7, -7, 3.14], ['bush', -8, 5, 1.57], ['bush', 8, 6, -1.57],
  ['cherry', -4.5, -3.5, 0.4], ['mango', 5.0, -4.0, 1.2], ['apple', -5.0, 4.0, 2.0],
  ['spruce', 9.5, 2.0, 0.8], ['tree', -10, 0.5, 1.6], ['cherry', 4.0, 5.5, 2.7],
  ['lantern', -2.6, -1.2, 0], ['lantern', 2.6, -1.2, 0], ['lantern', -2.6, 2.6, 0], ['lantern', 2.6, 2.6, 0],
  ['well', 3.2, 1.0, 0], ['stall', -3.2, 1.4, 0.3], ['barrel', -2.0, 2.2, 0], ['barrel', 2.0, 2.2, 0],
  ['campfire', 0, 3.4, 0], ['cart', -4.6, 0.2, 1.1], ['fence', -1.5, -2.6, 0], ['fence', 1.5, -2.6, 0],
  // the street's furniture: an arch to walk under, torches to see by, a hedge to
  // close the edge, and a stall's stock on the ground beside it
  ['arch', 0, -5.2, 0], ['torch', -3.4, -1.8, 0], ['torch', 3.4, -1.8, 0],
  ['hedge', -6.5, 1.5, 1.57], ['hedge', 6.5, 1.5, 1.57], ['hedge', 0, -7.5, 0],
  ['wheel', -5.4, 0.9, 0.4], ['crops', -4.2, 3.4, 0], ['crops', -3.0, 3.4, 0],
  ['palm', 8.5, -3.0, 0.6], ['deadwood', -8.0, -4.0, 1.2], ['bones', 5.8, 4.2, 0.7],
];

let lobbyBuilt = false;
let lobbyMode = null;

async function buildLobbyNpcs(group, cx, cz) {
  // all at once, not one after another: ten models fetched in sequence meant the
  // street filled in slowly enough to watch, and the last ones were still missing
  // when the player had already started reading the menu
  await Promise.all(LOBBY_NPCS.map(async ([name, dx, dz, ry]) => {
    try {
      const model = await loadModel(name);
      if (!model) return;
      const node = model.clone(true);
      node.position.set(cx + dx, 0, cz + dz);
      node.rotation.y = ry;
      node.traverse((n) => { if (n.isMesh) { n.castShadow = true; n.receiveShadow = true; } });
      // joints, if this model has them, plus a phase so neighbours do not breathe
      // in time with each other
      node.userData.joints = {
        head: node.getObjectByName('head'),
        legL: node.getObjectByName('leg_l'),
        legR: node.getObjectByName('leg_r'),
        fl: node.getObjectByName('leg_fl'),
        fr: node.getObjectByName('leg_fr'),
        bl: node.getObjectByName('leg_bl'),
        br: node.getObjectByName('leg_br'),
      };
      node.userData.phase = Math.random() * 6.28;
      lobbyFolk.push(node);
      group.add(node);
      if (name === 'watcher') {
        // the watcher faces the door, so whoever walks in is seen
        node.rotation.y = Math.PI;
      }
    } catch { /* no model: the lobby simply has one fewer traveller */ }
  }));
}


async function buildLobbyProps(group, cx, cz) {
  if (lobbyBuilt) return;
  lobbyBuilt = true;
  const placed = [];
  const built = await Promise.all(LOBBY_PROPS.map(async ([name, dx, dz, ry]) => {
    try {
      const model = await loadModel(name);
      if (!model) return null;
      const node = model.clone(true);
      node.position.x += dx;
      node.position.z += dz;
      node.rotation.y = ry;
      node.traverse((n) => { if (n.isMesh) { n.castShadow = true; n.receiveShadow = true; } });
      return node;
    } catch {
      return null;      // one missing prop is not a broken street
    }
  }));
  for (const node of built) {
    if (!node) continue;
    placed.push(node);
    group.add(node);
  }
  if (typeof window !== 'undefined') window.__lobbyProps = placed.length;
}

/* A real glTF model for the companion, fetched once and reused. The primitive
   fox stays on screen until it lands, so nothing waits on a download. */
let companionModel = null;
let companionAsked = false;

function askForCompanion(onLoaded, url = '/models/companion-bird.glb') {
  if (companionAsked) return;
  companionAsked = true;
  import('/vendor/loaders/GLTFLoader.js')
    .then(({ GLTFLoader }) => new Promise((resolve, reject) => {
      new GLTFLoader().load(url, resolve, undefined, reject);
    }))
    .then((gltf) => {
      const model = gltf.scene;
      const box = new THREE.Box3().setFromObject(model);
      const size = box.getSize(new THREE.Vector3());
      const scale = 0.55 / Math.max(size.y || 1, 0.0001);
      model.scale.setScalar(scale);
      // A downloaded model has its own idea of where the origin is. Put its feet
      // on the ground and its middle over the spot, or it floats out of frame.
      const scaled = new THREE.Box3().setFromObject(model);
      const centre = scaled.getCenter(new THREE.Vector3());
      model.position.set(-centre.x, -scaled.min.y, -centre.z);
      model.traverse((node) => {
        if (node.isMesh) {
          node.castShadow = true;
          if (node.material) node.material.side = THREE.FrontSide;
        }
      });
      companionModel = model;
      onLoaded?.(model);
    })
    .catch(() => { companionModel = null; });
}

function petFigure(petId) {
  const pet = PETS[petId] || PETS.fox;
  const group = new THREE.Group();
  const body = material(pet.colour);
  const trim = material(pet.trim);
  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.3, 0.3), body);
  torso.position.y = 0.24;
  const head = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.22, 0.24), body);
  head.position.set(0, 0.34, 0.28);
  const tail = new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.4, 6), trim);
  tail.position.set(0, 0.3, -0.28);
  tail.rotation.x = Math.PI / 2.6;
  group.add(torso, head, tail, contactShadow(0.28));
  return group;
}

/* --------------------------------------------------------------- renderer */

export function createRenderer3D(canvas, { onContextLost } = {}) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });

  // Colour grading. Without a tone map the fire clips to flat white and the night
  // is crushed to black; ACES rolls the highlights off and keeps the shadows.
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  // A phone at ratio 3 draws nine times the pixels of ratio 1 for no visible
  // gain at this camera distance. Cap it, and lower the cap on touch.
  const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, coarse ? 1.5 : 2));

  // Android drops the GL context when the app goes to the background. Without
  // this, the player comes back to a black rectangle.
  let contextLost = false;
  canvas.addEventListener('webglcontextlost', (event) => {
    event.preventDefault();
    contextLost = true;
    onContextLost?.();
  }, false);
  canvas.addEventListener('webglcontextrestored', () => { contextLost = false; }, false);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#0b1220');
  // Fog is the sightline: everything inside FOG_NEAR is drawn at full clarity,
  // and past FOG_FAR the world has dissolved into the sky. The camera moves with
  // the hero, so what is ahead clears as he walks and what he leaves behind fades
  // at the same rate.
  const FOG_NEAR = 18;
  const FOG_FAR = 46;
  scene.fog = new THREE.Fog('#0b1220', FOG_NEAR, FOG_FAR);

  const camera = new THREE.PerspectiveCamera(54, 1, 0.1, 400);
  camera.position.set(0, CAM_UP, CAM_BACK);
  camera.lookAt(0, 0.8, 0);


/* ------------------------------------------------------------------- the sky ---
   The world had a light but nothing to look at: no sun, no moon, and the same flat
   navy whatever the hour. These two are the cheapest objects in the scene - a
   sphere each - and they are what makes a day look like a day. */
const skyBodies = { sun: null, moon: null, dome: null };

/* The sky is a dome, not a colour. Rayleigh scattering makes the zenith deep and
   the horizon pale, and the sun warms the side it is on. This shader is that
   gradient: three colours mixed by height and by how close the view is to the sun. */
function buildSkyDome() {
  const uniforms = {
    top: { value: new THREE.Color('#3f74b8') },
    horizon: { value: new THREE.Color('#c9dcf0') },
    sunDir: { value: new THREE.Vector3(0.4, 0.5, 0.3) },
    sunTint: { value: new THREE.Color('#ffd9a0') },
    sunStrength: { value: 0.6 },
  };
  const material = new THREE.ShaderMaterial({
    uniforms,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 top;
      uniform vec3 horizon;
      uniform vec3 sunDir;
      uniform vec3 sunTint;
      uniform float sunStrength;
      varying vec3 vDir;
      void main() {
        vec3 dir = normalize(vDir);
        // height above the horizon: 0 at the horizon, 1 straight up
        float h = clamp(dir.y, 0.0, 1.0);
        vec3 sky = mix(horizon, top, pow(h, 0.55));
        // the sun's side of the sky is warmer
        float toward = max(dot(dir, normalize(sunDir)), 0.0);
        sky += sunTint * pow(toward, 6.0) * sunStrength;
        gl_FragColor = vec4(sky, 1.0);
      }
    `,
  });
  const dome = new THREE.Mesh(new THREE.SphereGeometry(300, 24, 16), material);
  dome.renderOrder = -3;
  scene.add(dome);
  skyBodies.dome = dome;
  return dome;
}



/* The sun used to be a plain yellow ball: a disc and nothing else, which is not what
   a sun looks like. Looking straight at one, you see a hard white core, a warm halo
   bleeding out of it, and spikes - the rays that come from squinting. Three sprites
   on one canvas: the core, the halo, the spikes. Cheap, and it is the brightest
   thing in the sky by a long way. */
function sunGlowTexture() {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  const c = size / 2;

  // the halo: a radial gradient that is white at the middle and gone at the rim
  const halo = ctx.createRadialGradient(c, c, 0, c, c, c);
  halo.addColorStop(0, 'rgba(255, 255, 255, 1)');
  halo.addColorStop(0.10, 'rgba(255, 248, 214, 0.95)');
  halo.addColorStop(0.22, 'rgba(255, 226, 150, 0.55)');
  halo.addColorStop(0.48, 'rgba(255, 196, 96, 0.16)');
  halo.addColorStop(1, 'rgba(255, 180, 70, 0)');
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, size, size);

  // the spikes: sixteen rays, long and short alternating, fading out along their length
  ctx.globalCompositeOperation = 'lighter';
  ctx.translate(c, c);
  for (let i = 0; i < 16; i++) {
    const angle = (i / 16) * Math.PI * 2;
    const len = c * (i % 2 === 0 ? 0.98 : 0.62);
    const width = i % 2 === 0 ? 0.055 : 0.04;
    ctx.save();
    ctx.rotate(angle);
    const ray = ctx.createLinearGradient(0, 0, len, 0);
    ray.addColorStop(0, 'rgba(255, 244, 200, 0.55)');
    ray.addColorStop(0.35, 'rgba(255, 226, 150, 0.22)');
    ray.addColorStop(1, 'rgba(255, 210, 120, 0)');
    ctx.fillStyle = ray;
    ctx.beginPath();
    ctx.moveTo(0, -c * width);
    ctx.lineTo(len, 0);
    ctx.lineTo(0, c * width);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function buildSky() {
  const sunGlow = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: sunGlowTexture(),
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
      transparent: true,
    }),
  );
  sunGlow.scale.set(96, 96, 1);
  sunGlow.renderOrder = -2;

  const sunCore = new THREE.Mesh(
    new THREE.SphereGeometry(3.4, 20, 20),
    new THREE.MeshBasicMaterial({ color: '#fffbe8', fog: false }),
  );
  const sun = new THREE.Group();
  sun.add(sunGlow, sunCore);
  sun.position.set(70, 78, -95);
  sun.renderOrder = -1;
  scene.add(sun);

  const moon = new THREE.Mesh(
    new THREE.SphereGeometry(5.2, 20, 20),
    new THREE.MeshBasicMaterial({ color: '#e8eefc', fog: false }),
  );
  moon.position.set(-64, 74, -92);
  moon.renderOrder = -1;
  scene.add(moon);

  skyBodies.sun = sun;
  skyBodies.moon = moon;
  buildSkyDome();
}

/* Clouds: one plane, high up, with fbm noise in the fragment shader. The edges are
   faded so the plane has no border, and the whole thing drifts with time. */
let cloudLayer = null;
let waterSurface = null;

function buildClouds() {
  const geometry = new THREE.PlaneGeometry(700, 700, 1, 1);
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uTop: { value: new THREE.Color('#ffffff') },
      uShade: { value: new THREE.Color('#aebfd4') },
      uOpacity: { value: 0.55 },
    },
    transparent: true,
    depthWrite: false,
    fog: false,
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uTop;
      uniform vec3 uShade;
      uniform float uOpacity;
      varying vec2 vUv;

      float hash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
      }
      float noise(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
                   mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
      }
      float fbm(vec2 p) {
        float v = 0.0, a = 0.5;
        for (int i = 0; i < 5; i++) {
          v += a * noise(p);
          p *= 2.03;
          a *= 0.5;
        }
        return v;
      }

      void main() {
        vec2 p = vUv * 7.0 + vec2(uTime * 0.006, uTime * 0.002);
        float n = fbm(p);
        // the density: noise with a soft threshold, so there are open patches
        float density = smoothstep(0.48, 0.78, n);
        // the edges of the plane fade out, so it never shows a border
        float edge = smoothstep(0.0, 0.22, vUv.x) * smoothstep(1.0, 0.78, vUv.x)
                   * smoothstep(0.0, 0.22, vUv.y) * smoothstep(1.0, 0.78, vUv.y);
        float alpha = density * edge * uOpacity;
        if (alpha < 0.01) discard;
        // lighter on top, shaded at the bottom of each puff
        vec3 colour = mix(uShade, uTop, smoothstep(0.5, 0.95, n));
        gl_FragColor = vec4(colour, alpha);
      }
    `,
  });
  cloudLayer = new THREE.Mesh(geometry, material);
  cloudLayer.rotation.x = -Math.PI / 2;
  cloudLayer.position.set(48, 62, 36);
  cloudLayer.renderOrder = -2;
  scene.add(cloudLayer);
}

function stepClouds(dt) {
  if (cloudLayer) cloudLayer.material.uniforms.uTime.value += dt;
}

function stepWater(dt) {
  if (waterSurface) waterSurface.material.uniforms.uTime.value += dt;
}

function isNightHour(date = new Date()) {
  const hour = date.getHours();
  return hour >= 19 || hour < 5;
}

function applySky(fixedHour = null) {
  // the lobby is a place out of time: one hour, always, so the light never changes
  // under a player who is reading a menu
  const night = fixedHour === null ? isNightHour() : (fixedHour >= 19 || fixedHour < 5);
  if (skyBodies.sun) skyBodies.sun.visible = !night;
  if (skyBodies.moon) skyBodies.moon.visible = night;
  const sky = night ? '#0b1220' : '#8fb6dd';
  const ground = night ? '#2a2418' : '#5b5136';
  scene.background.set(sky);
  scene.fog.color.set(sky);
  // the dome carries the gradient; the flat colour stays behind it for the
  // moment before the shader compiles and as the fog's far colour
  if (cloudLayer) {
    cloudLayer.material.uniforms.uTop.value.set(night ? '#26324a' : '#ffffff');
    cloudLayer.material.uniforms.uShade.value.set(night ? '#141d2e' : '#aebfd4');
    cloudLayer.material.uniforms.uOpacity.value = night ? 0.35 : 0.55;
  }
  if (skyBodies.dome) {
    const u = skyBodies.dome.material.uniforms;
    u.top.value.set(night ? '#070c18' : '#3f74b8');
    u.horizon.value.set(night ? '#101a2c' : '#c9dcf0');
    u.sunTint.value.set(night ? '#7f9ad0' : '#ffd9a0');
    u.sunStrength.value = night ? 0.25 : 0.6;
    u.sunDir.value.set(night ? -0.5 : 0.24, night ? 0.6 : 0.42, night ? -0.7 : 0.16);
  }
  hemi.color.set(night ? '#7d90b8' : '#cfe2f7');
  hemi.groundColor.set(ground);
  hemi.intensity = night ? 0.75 : 1.15;
  sun.intensity = night ? 0.35 : 1.25;
  sun.color.set(night ? '#9fb6e0' : '#ffe8c4');
  sun.position.set(night ? -50 : 24, night ? 60 : 42, night ? -70 : 16);
  // the fog's sun side: the direction of the sun, and the colour it takes there
  fogSunDir.value.copy(sun.position).normalize();
  fogSunColour.value.set(night ? '#26324a' : '#ffd9a0');
  refreshEnvironment(night);
}

/* The sky is not only a backdrop. The same dome, prefiltered into a PMREM
   environment map, is what a glossy surface reflects and what every standard
   material takes its sky light from - the difference between a grey panel and
   glass. Built once per day/night change, not per frame. */
let envTarget = null;
let envNight = null;

function refreshEnvironment(night) {
  if (!skyBodies.dome || envNight === night) return;
  envNight = night;
  try {
    const pmrem = new THREE.PMREMGenerator(renderer);
    const skyScene = new THREE.Scene();
    skyScene.add(new THREE.Mesh(skyBodies.dome.geometry, skyBodies.dome.material));
    const target = pmrem.fromScene(skyScene, 0.04, 0.1, 500);
    pmrem.dispose();
    if (envTarget) envTarget.dispose();
    envTarget = target;
    scene.environment = target.texture;
  } catch { /* the sky light is a nicety, never a failure */ }
}


/* ------------------------------------------------------------------ weather ---
   The snow, petals, embers and leaves used to fall on a 2D canvas laid over the
   scene. That canvas is gone: the same particles are points inside the world now,
   so they sit behind a tree when they should and in front when they should not. */
const WEATHER_LOOK = {
  snow: { colour: '#eef4ff', size: 0.09, fall: 1.1, sway: 0.5 },
  petal: { colour: '#ffc0d8', size: 0.10, fall: 0.7, sway: 1.1 },
  ember: { colour: '#ff9a5c', size: 0.07, fall: -0.5, sway: 0.8 },
  leaf: { colour: '#d98b3f', size: 0.11, fall: 0.8, sway: 1.4 },
};

let weather = null;

function setWeather(kind) {
  if (weather) {
    scene.remove(weather.points);
    weather.points.geometry.dispose();
    weather.points.material.dispose();
    weather = null;
  }
  const look = WEATHER_LOOK[kind];
  if (!look) return;

  const count = 900;
  const positions = new Float32Array(count * 3);
  const drift = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    positions[i * 3] = (Math.random() - 0.5) * 44;
    positions[i * 3 + 1] = Math.random() * 18;
    positions[i * 3 + 2] = (Math.random() - 0.5) * 44;
    drift[i] = Math.random() * Math.PI * 2;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));

  const material = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uFall: { value: look.fall },
      uSway: { value: look.sway },
      uSize: { value: look.size },
      uColour: { value: new THREE.Color(look.colour) },
    },
    transparent: true,
    depthWrite: false,
    vertexShader: `
      uniform float uTime;
      uniform float uFall;
      uniform float uSway;
      uniform float uSize;
      attribute float drift;
      varying float vFade;
      void main() {
        // the fall is a modulo, so a flake that leaves the bottom comes back at
        // the top without the CPU ever touching the buffer
        float span = 19.0;
        float y = mod(position.y - uTime * uFall, span) - 1.0;
        float x = position.x + sin(drift + uTime * 0.9) * uSway * 0.6;
        vec4 mv = modelViewMatrix * vec4(x, y, position.z, 1.0);
        gl_PointSize = uSize * 320.0 / max(1.0, -mv.z);
        vFade = smoothstep(-1.0, 1.5, y);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      uniform vec3 uColour;
      varying float vFade;
      void main() {
        // a round flake, soft at the edge, instead of the square a point draws
        vec2 c = gl_PointCoord - vec2(0.5);
        float d = length(c);
        if (d > 0.5) discard;
        gl_FragColor = vec4(uColour, (1.0 - d * 2.0) * 0.85 * vFade);
      }
    `,
  });
  geometry.setAttribute('drift', new THREE.BufferAttribute(drift, 1));

  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  scene.add(points);
  weather = { points, look, positions, drift, count, kind, material };
}

let weatherTime = 0;
function stepWeather(dt) {
  if (!weather) return;
  // one uniform instead of nine hundred positions: the shader moves them
  weatherTime += dt;
  weather.material.uniforms.uTime.value = weatherTime;
}

  window.__scene = scene;   // debug hook: lets a probe name what is in the scene
  window.__THREE = THREE;
  window.__renderer = renderer;   // debug hook: draw calls and triangles
  window.__camera = camera;       // debug hook: where the view is pointing
  const hemi = new THREE.HemisphereLight('#a9c4e6', '#2a2418', 1.05);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight('#ffe8c4', 1.15);
  sun.position.set(24, 42, 16);
  // A shadow is what tells the eye a thing has depth. Without it every shape
  // looks pasted onto the ground, however many triangles it has.
  sun.castShadow = true;
  sun.shadow.mapSize.set(QUALITY.shadow, QUALITY.shadow);
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = 120;
  sun.shadow.camera.left = -40;
  sun.shadow.camera.right = 40;
  sun.shadow.camera.top = 40;
  sun.shadow.camera.bottom = -40;
  sun.shadow.bias = -0.0015;
  scene.add(sun);
  // `?lowfx=1` halves the pixels and drops the shadow map. That is what makes the
  // difference on a phone without a GPU - and on a software renderer it is the
  // difference between a still picture and a moving one.
  const lowfx = typeof location !== 'undefined' && /(?:^|[?&])lowfx=1/.test(location.search);
  // a phone is not a desktop: the same scene at the same settings ran at 3 FPS on a
  // real handset. These are the three costs that matter, so they scale with the device
  const smallScreen = typeof window !== 'undefined' &&
    (Math.min(window.innerWidth, window.innerHeight) < 500 || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent));
  QUALITY.grass = smallScreen ? 2600 : 5200;
  QUALITY.shadow = smallScreen ? 768 : 1024;
  QUALITY.pixelRatio = lowfx ? 0.7 : smallScreen ? 1.25 : Math.min(window.devicePixelRatio || 1, 2);
  renderer.setPixelRatio(QUALITY.pixelRatio);
  renderer.shadowMap.enabled = !lowfx;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  if (lowfx) {
    renderer.setPixelRatio(0.7);
    sun.castShadow = false;
  }
  buildSky();
  buildClouds();
  applySky();

  // ---- emissive bloom -------------------------------------------------------
  // The fire, the lanterns and the embers are drawn bright already; without a bloom
  // pass they are just flat bright polygons. The composer renders the scene to a
  // target, blurs what is above the threshold, and adds it back.
  //
  // It costs a full-screen pass, so low-effects mode skips it entirely.
  let composer = null;
  let bloomPass = null;
  if (!lowfx) {
    // createRenderer3D is not async, so the modules arrive on their own and the
    // composer is switched on the moment it is ready. Until then the frame draws
    // straight to the canvas, exactly as before.
    Promise.all([
      import('/vendor/postprocessing/EffectComposer.js'),
      import('/vendor/postprocessing/RenderPass.js'),
      import('/vendor/postprocessing/UnrealBloomPass.js'),
      import('/vendor/postprocessing/AfterimagePass.js'),
      import('/vendor/postprocessing/OutputPass.js'),
    ]).then(([ec, rp, ub, ai, op]) => {
      composer = new ec.EffectComposer(renderer);
      composer.addPass(new rp.RenderPass(scene, camera));
      bloomPass = new ub.UnrealBloomPass(
        new THREE.Vector2(window.innerWidth, window.innerHeight), 0.45, 0.6, 0.82
      );
      composer.addPass(bloomPass);
      // motion blur: the last frame is kept and mixed in at a low weight, so a
      // fast turn leaves a short trail instead of a hard cut. damp is the weight
      // of the history - 0.72 is a visible smear at a run, nothing at a standstill
      const afterimage = new ai.AfterimagePass(0.72);
      composer.addPass(afterimage);
      composer.addPass(new op.OutputPass());
      composer.setSize(window.innerWidth, window.innerHeight);
    }).catch(() => { composer = null; });
  }

  const worldGroup = new THREE.Group();
  // the lobby is its own place, not the run world from another angle
  const lobbyGroup = new THREE.Group();
  scene.add(lobbyGroup);
  scene.add(worldGroup);

  const actors = new THREE.Group();
  scene.add(actors);

  /* ------------------------------------------------------------ the turn ---
     The lobby can be turned all the way round. Dragging turns the view about the
     hero, and he turns with it so he always faces the player; a click on him or
     on the pet spins that one on its own axis. */
  let lobbyOrbit = 0;
  let lastWalkPhase = 0;
  let cameraMode = 'tp';   // 'tp' over the shoulder, 'fp' at the eye
  let heroSpin = 0;
  let heroSpinVel = 0;
  let dragging = false;
  let dragMoved = 0;
  let lastX = 0;
  let pointerAt = { x: 0, y: 0 };

  const raycaster = new THREE.Raycaster();
  const pointerNdc = new THREE.Vector2();

  function inLobbyNow() {
    return !document.getElementById('screenTitle')?.classList.contains('hidden');
  }

  function hitTest(x, y, heroObj) {
    const rect = canvas.getBoundingClientRect();
    pointerNdc.x = ((x - rect.left) / rect.width) * 2 - 1;
    pointerNdc.y = -((y - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointerNdc, camera);
    const targets = [];
    if (heroObj) targets.push(heroObj);
    if (petFigureObj) targets.push(petFigureObj);
    const hits = raycaster.intersectObjects(targets, true);
    return hits.length ? hits[0].object : null;
  }

  let petFigureObj = null;

  /* Only real controls block a drag. It used to block anything inside .panel or
     .card, and the lobby's own containers are those - so a drag across the empty
     part of the screen was thrown away and every press read as a tap, which spun
     the hero a little instead of turning the world. */
  function onUiTarget(target) {
    if (!target || !target.closest) return false;
    return !!target.closest('button, a, input, textarea, select, [role="button"], .rail-btn, .dock-btn, .rank-next, .start');
  }

  document.addEventListener('pointerdown', (event) => {
    if (!inLobbyNow() || onUiTarget(event.target)) return;
    dragging = true;
    dragMoved = 0;
    lastX = event.clientX;
    pointerAt = { x: event.clientX, y: event.clientY };
  });

  document.addEventListener('pointermove', (event) => {
    if (!dragging) return;
    const dx = event.clientX - lastX;
    lastX = event.clientX;
    dragMoved += Math.abs(dx);
    lobbyOrbit -= dx * 0.008;      // a full turn is a comfortable sweep
  });

  document.addEventListener('pointerup', (event) => {
    if (!dragging) return;
    dragging = false;
    if (dragMoved > 6) return;     // that was a turn, not a tap
    const hit = hitTest(event.clientX, event.clientY, hero);
    if (hit) heroSpinVel = 9;      // a tap spins him a full circle
  });

  document.addEventListener('pointercancel', () => { dragging = false; });

  // ask once, before the first frame, and swap the slot when the model lands
  function onCompanionModel(model) {
    const slot = 'companion';
    const old = pets.get(slot);
    if (old) actors.remove(old);
    const fresh = model.clone(true);
    fresh.add(contactShadow(0.3));
    pets.set(slot, fresh);
    actors.add(fresh);
  }
  askForCompanion(onCompanionModel);

  let hero = heroFigure();
  actors.add(hero);

  // The modelled hero replaces the primitive the moment it lands. If the file is
  // missing the primitive stays, which is a worse hero but never a blank screen.
  loadModel('hero')
    .then((model) => {
      if (!model) return;
      const fresh = model.clone(true);
      fresh.add(contactShadow(0.55));
      // the limbs are separate nodes with their pivots at the joints, so turning one
      // swings the limb from the shoulder or the hip rather than around the world
      fresh.userData.joints = {
        head: fresh.getObjectByName('head'),
        armL: fresh.getObjectByName('arm_l'),
        armR: fresh.getObjectByName('arm_r'),
        legL: fresh.getObjectByName('leg_l'),
        legR: fresh.getObjectByName('leg_r'),
      };
      actors.remove(hero);
      actors.add(fresh);
      hero = fresh;
      if (typeof window !== 'undefined') window.__models = { ...(window.__models || {}), heroSwap: 'done' };
    })
    .catch((e) => {
      if (typeof window !== 'undefined') window.__models = { ...(window.__models || {}), heroSwap: 'failed: ' + String(e).slice(0, 80) };
    });

  const peers = new Map();     // peer name -> { group, sprite }
  const lobbyFolk = [];
  const watchers = [];   // the figures that walk the ring of houses
  let birdModel = null;
  loadModel('bird').then((m) => { birdModel = m || null; }).catch(() => { /* primitive stays */ });

  const pets = new Map();      // petId -> figure
  const monsters = new Map();  // monster id -> figure
  const wildlife = new Map();  // index -> figure
  const chests = new Map();    // chest id -> figure
  const drops = [];            // reused pool of drop meshes
  let dropCount = 0;
  const projectiles = [];
  let projectileCount = 0;
  // Every instanced prop set registers here: the instanced mesh, and the x/z of
  // each instance in scene units. Each frame the ones behind the camera or past
  // the fog are collapsed to zero scale, and restored when they come back.
  const cullSets = [];
  const CULL_MATRIX = new THREE.Matrix4().makeScale(0, 0, 0);
  const CULL_BASE = new WeakMap();   // inst -> Float32Array of its full matrices
  let cullAt = 0;

  function registerCull(inst, props) {
    const base = inst.instanceMatrix.array.slice();
    CULL_BASE.set(inst, base);
    // the instance's own bounding sphere, so a frustum test has something to
    // test: the geometry's sphere, scaled by the matrix that instance carries
    const geo = inst.geometry;
    if (!geo.boundingSphere) geo.computeBoundingSphere();
    const bs = geo.boundingSphere;
    const cy = new Float32Array(props.length);
    const rad = new Float32Array(props.length);
    for (let i = 0; i < props.length; i++) {
      const o = i * 16;
      const sc = Math.hypot(base[o], base[o + 1], base[o + 2]) || 1;
      cy[i] = base[o + 13] + bs.center.y * sc;
      rad[i] = (bs.radius || 0.5) * sc;
    }
    cullSets.push({
      inst,
      base,
      xs: Float32Array.from(props, (q) => q.x * U),
      zs: Float32Array.from(props, (q) => q.y * U),
      cy,
      rad,
      count: props.length,
      hidden: new Uint8Array(props.length),
    });
  }

  /* The height of the ground at a tile, in scene units: the same table the
     ground boxes were built from. */
  function tileTop(tiles, tx, ty) {
    if (tx < 0 || ty < 0 || tx >= MAP_W || ty >= MAP_H) return 0;
    const t = tiles[ty * MAP_W + tx];
    return TILE_HEIGHT[t] ?? GROUND_HEIGHT;
  }

  /* Occlusion: walk the ray from the camera to the instance and see whether the
     ground rises above it anywhere on the way. Cheap because the world is a
     height field - one table lookup a step, no depth buffer to read back. */
  function occluded(tiles, camX, camY, camZ, tx, ty, tz) {
    const dx = tx - camX;
    const dy = ty - camY;
    const dz = tz - camZ;
    const steps = Math.ceil(Math.hypot(dx, dz) / 0.75);
    for (let k = 1; k < steps; k++) {
      const f = k / steps;
      const px = camX + dx * f;
      const py = camY + dy * f;
      const pz = camZ + dz * f;
      if (tileTop(tiles, Math.floor(px), Math.floor(pz)) > py + 0.12) return true;
    }
    return false;
  }

  const cullFrustum = new THREE.Frustum();
  const cullProj = new THREE.Matrix4();
  const cullSphere = new THREE.Sphere();

  function cullByView(camX, camY, camZ, world) {
    const now = performance.now();
    if (now - cullAt < 140) return;          // four checks a second is plenty
    cullAt = now;
    // the camera's own frustum: everything outside it is not drawn, whichever
    // way it faces - a half-plane test missed the sides of a wide phone view
    camera.updateMatrixWorld();
    cullProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    cullFrustum.setFromProjectionMatrix(cullProj);
    const tiles = world && world.tiles ? world.tiles : null;
    const far = FOG_FAR + 4;
    for (const set of cullSets) {
      let changed = false;
      const arr = set.inst.instanceMatrix.array;
      for (let i = 0; i < set.count; i++) {
        const cx = set.xs[i];
        const cz = set.zs[i];
        const dist = Math.hypot(cx - camX, cz - camZ);
        let hide = dist > far;
        if (!hide) {
          cullSphere.center.set(cx, set.cy[i], cz);
          cullSphere.radius = set.rad[i];
          if (!cullFrustum.intersectsSphere(cullSphere)) hide = true;
          else if (tiles && occluded(tiles, camX, camY, camZ, cx, set.cy[i], cz)) hide = true;
        }
        const hidden = hide ? 1 : 0;
        if (hidden === set.hidden[i]) continue;
        set.hidden[i] = hidden;
        changed = true;
        if (hide) {
          arr.set(CULL_MATRIX.elements, i * 16);
        } else {
          arr.set(set.base.subarray(i * 16, i * 16 + 16), i * 16);
        }
      }
      if (changed) set.inst.instanceMatrix.needsUpdate = true;
    }
  }

  let builtWorld = null;
  let campLight = null;
  let campTent = null;
  let first = true;

  function clearGroup(group) {
    if (group === worldGroup) cullSets.length = 0;
    for (const child of [...group.children]) {
      group.remove(child);
      child.traverse?.((node) => {
        if (node.geometry) node.geometry.dispose();
        if (node.material && node.material.dispose) node.material.dispose();
      });
    }
  }

  let worldBuildToken = 0;

  /* ------------------------------------------------------------- (খ) FP hands ---
     A first-person camera with no hands is a floating eye. This is the weapon the
     hero is holding, drawn where a hand would be: bottom right, tilted, catching the
     light. It belongs to the camera, so it never lags behind the view. */
  let fpArms = null;

  function buildFpArms() {
    const group = new THREE.Group();
    const steel = new THREE.MeshStandardMaterial({ color: '#cfd8e6', metalness: 0.75, roughness: 0.35 });
    const grip = new THREE.MeshStandardMaterial({ color: '#5b3a22', roughness: 0.9 });

    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.72, 0.012), steel);
    blade.position.set(0, 0.36, 0);
    const guard = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.022, 0.026), steel);
    const hilt = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.16, 0.035), grip);
    hilt.position.set(0, -0.09, 0);
    const hand = new THREE.Mesh(
      new THREE.BoxGeometry(0.075, 0.11, 0.075),
      new THREE.MeshStandardMaterial({ color: '#c99a72', roughness: 0.85 }),
    );
    hand.position.set(0, -0.18, 0.01);

    group.add(blade, guard, hilt, hand);
    group.position.set(0.34, -0.34, -0.58);   // bottom right of the view
    group.rotation.set(-0.75, -0.3, 0.45);    // tilted, the way a hand holds a blade
    group.scale.setScalar(0.55);              // a hand's length, not a billboard
    group.visible = false;
    camera.add(group);
    scene.add(camera);                        // a camera's children need it in the graph
    fpArms = group;
    return group;
  }

  /* --------------------------------------------------------- adaptive sharpness ---
     The phone budget was set for a worst case, and the handset measured 47 FPS - so
     there is headroom the player never sees. The pixel ratio follows the measured
     frame rate instead: raise it while frames come easily, drop it the moment they
     do not. The scene stays the same; only the resolution it is drawn at moves. */
  let perfFrames = 0;
  let perfSince = 0;
  let perfRatio = QUALITY.pixelRatio;

  function adaptQuality(now) {
    if (!perfSince) { perfSince = now; return; }
    perfFrames += 1;
    if (now - perfSince < 1500) return;
    const fps = (perfFrames * 1000) / (now - perfSince);
    perfFrames = 0;
    perfSince = now;
    const max = Math.min(window.devicePixelRatio || 1, 2);
    // the target is sixty. Sharpness climbs while the frames are there and gives back
    // the moment they are not, so a good phone stays at sixty and a weak one stays
    // smooth rather than pretty.
    if (fps > 58 && perfRatio < max) {
      perfRatio = Math.min(max, perfRatio + 0.12);
      renderer.setPixelRatio(perfRatio);
    } else if (fps < 55 && perfRatio > 0.65) {
      perfRatio = Math.max(0.65, perfRatio - 0.12);
      renderer.setPixelRatio(perfRatio);
    }
  }

  /* ------------------------------------------------------------ the camp fire ---
     The fire in the model is geometry: it cannot burn. These are the flames that
     move, and the light they throw - which is what makes the ground around a camp
     change colour as it burns, and what a still picture can never show. */
  let campFlame = null;

  function buildCampFlame(x, z) {
    const group = new THREE.Group();
    const tongue = (h, r, colour, y) => {
      const mesh = new THREE.Mesh(
        new THREE.ConeGeometry(r, h, 6),
        new THREE.MeshBasicMaterial({
          color: colour, transparent: true, opacity: 0.85,
          blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
        }),
      );
      mesh.position.y = y;
      group.add(mesh);
      return mesh;
    };
    const outer = tongue(0.75, 0.28, '#ff7a2a', 0.38);
    const inner = tongue(0.5, 0.16, '#ffc45c', 0.28);
    const core = tongue(0.3, 0.09, '#fff2c0', 0.2);

    const light = new THREE.PointLight('#ff9a4c', 2.4, 11, 2);
    light.position.set(0, 0.7, 0);
    group.add(light);

    // the shaft: a cone of light in the air above the fire. Additive, no depth
    // write, and a gradient that fades to nothing at the top so there is no hard edge.
    const shaftGeo = new THREE.CylinderGeometry(0.12, 0.85, 3.4, 16, 1, true);
    const shaftMat = new THREE.MeshBasicMaterial({
      color: '#ff9a4c', transparent: true, opacity: 0.10,
      blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false,
    });
    const shaft = new THREE.Mesh(shaftGeo, shaftMat);
    shaft.position.y = 1.7;
    group.add(shaft);

    group.position.set(x, 0.06, z);
    worldGroup.add(group);
    campFlame = { group, outer, inner, core, light, shaft, t: 0 };
    return group;
  }

  function stepCampFlame(dt) {
    if (!campFlame) return;
    const f = campFlame;
    f.t += dt;
    // three speeds that never line up, so the fire never repeats on a beat
    const a = Math.sin(f.t * 11) * 0.5 + Math.sin(f.t * 7.3) * 0.3;
    const b = Math.sin(f.t * 13.7 + 1.1) * 0.5 + Math.sin(f.t * 5.1) * 0.3;
    f.outer.scale.set(1 + a * 0.16, 1 + b * 0.22, 1 + a * 0.16);
    f.inner.scale.set(1 + b * 0.2, 1 + a * 0.26, 1 + b * 0.2);
    f.core.scale.set(1 + a * 0.24, 1 + b * 0.3, 1 + a * 0.24);
    if (f.shaft) f.shaft.material.opacity = 0.085 + Math.abs(a) * 0.03;
    f.outer.rotation.y += dt * 1.6;
    f.inner.rotation.y -= dt * 2.2;
    f.light.intensity = 2.1 + a * 0.5 + b * 0.35;
    f.light.distance = 10.5 + b * 1.2;
  }

  /* ----------------------------------------------------- the world's models ---
     The run used to be primitives from edge to edge: cone trees, dodecahedron
     rocks. Now the props that have a model get one, and the primitive for that
     type is hidden rather than removed, so the world never has a hole in it while
     the models are still arriving over the wire. */
  const PROP_MODEL = { tree: 'tree', rock: 'rock', cactus: 'cactus', bush: 'bush', pillar: 'ruin' };

  async function dressProps(byType, propMeshes, token, campX, campY) {
    for (const [type, modelName] of Object.entries(PROP_MODEL)) {
      let props = byType.get(type);
      if (!props || !props.length) continue;

      // 10.5 million triangles a frame was the real reason for 3 FPS. A phone only
      // dresses what it can actually see: the props near the hero, not the whole map.
      if (QUALITY.grass < 5200) {   // phones dress less; desktops keep their radius
        const limit = 20 / U;                      // metres, in world units - the fog hides the edge
        const near = props.filter((p) => Math.hypot(p.x - (campX || 0), p.y - (campY || 0)) < limit);
        if (near.length) props = near;
        // a hard cap as well: 22 metres of forest is still a few hundred trunks, and
        // the phone does not need every one of them to feel like a forest
        const cap = type === 'tree' ? 80 : 35;
        if (props.length > cap) props = props.slice(0, cap);
      }
      let model;
      try {
        model = await loadModel(modelName);
      } catch {
        continue;                     // no model: the primitive stays, which is fine
      }
      if (!model || token !== worldBuildToken) return;   // the world changed under us

      // 400 trees used to be 400 separate meshes: 400 draw calls every frame, which
      // is most of why a phone sat at 3 FPS. One InstancedMesh per part of the model
      // turns the whole forest into one call.
      const parts = [];
      model.updateMatrixWorld(true);
      model.traverse((n) => { if (n.isMesh) parts.push(n); });
      const base = new THREE.Matrix4();
      for (const part of parts) {
        const inst = new THREE.InstancedMesh(part.geometry, part.material, props.length);
        inst.castShadow = true;
        inst.receiveShadow = true;
        const local = part.matrixWorld.clone();
        props.forEach((prop, i) => {
          const s = prop.size || 1;
          const turn = (((prop.x * 31 + prop.y * 17) % 360) * Math.PI) / 180;
          const m = new THREE.Matrix4()
            .makeTranslation(prop.x * U, 0, prop.y * U)
            .multiply(new THREE.Matrix4().makeRotationY(turn))
            .multiply(new THREE.Matrix4().makeScale(s, s, s))
            .multiply(local);
          inst.setMatrixAt(i, m);
        });
        inst.instanceMatrix.needsUpdate = true;
        worldGroup.add(inst);
        registerCull(inst, props);
      }
      for (const mesh of propMeshes.get(type) || []) mesh.visible = false;
      if (typeof window !== 'undefined') {
        window.__worldModels = { ...(window.__worldModels || {}), [type]: props.length };
      }
    }
  }

  /* The chest body is modelled; the lid stays the primitive, because the lid is
     what the engine animates when a chest opens. */
  async function dressChests(world, token) {
    const list = world.chests || [];
    if (!list.length) return;
    let model;
    try {
      model = await loadModel('chest');
    } catch {
      return;
    }
    if (!model || token !== worldBuildToken) return;
    for (const chest of list) {
      const figure = chests.get(chest.id ?? `${chest.x},${chest.y}`);
      if (!figure) continue;
      const node = model.clone(true);
      node.position.set(chest.x * U, 0, chest.y * U);
      node.rotation.y = (((chest.x * 13 + chest.y * 7) % 360) * Math.PI) / 180;
      worldGroup.add(node);
      // the primitive box was the body; hide it and keep the swinging lid
      const body = figure.children.find((c) => c.isMesh && c.userData.lid !== true);
      if (body) body.visible = false;
      figure.userData.lid.visible = false;
    }
    if (typeof window !== 'undefined') {
      window.__worldModels = { ...(window.__worldModels || {}), chest: list.length };
    }
  }

  function buildWorld(state) {
    clearGroup(worldGroup);
    const world = state.world;
    const w = world.w || MAP_W;
    const h = world.h || MAP_H;

    // --- ground: one instanced box per tile, coloured by the 2D palette
    const ground = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshLambertMaterial(),
      w * h,
    );
    const matrix = new THREE.Matrix4();
    const cardScale = new THREE.Vector3();
    const colour = new THREE.Color();

    // The ground is ~7,000 boxes. Filling them in one go froze the first frame
    // for a few hundred milliseconds, which is the first thing a player notices
    // when they press 3D. So it fills in slices across frames instead, and the
    // mesh draws only what has been filled so far.
    ground.count = 0;
    ground.receiveShadow = true;
    worldGroup.add(ground);

    const total = w * h;
    const buildToken = ++worldBuildToken;
    let filled = 0;
    const slice = () => {
      if (buildToken !== worldBuildToken) return;   // the world changed under us
      const end = Math.min(total, filled + 900);
      for (let n = filled; n < end; n++) {
        const ty = Math.floor(n / w);
        const tx = n - ty * w;
        const tile = world.tiles[ty * w + tx];
        const height = TILE_HEIGHT[tile] ?? GROUND_HEIGHT;
        matrix.makeScale(1, height, 1);
        matrix.setPosition(tx + 0.5, height / 2, ty + 0.5);
        ground.setMatrixAt(n, matrix);
        colour.set(PALETTE[tile]?.[0] || '#2d573a');
        const grain = 1 + ((((tx * 73856093) ^ (ty * 19349663)) >>> 0) % 11 - 5) / 90;
        colour.multiplyScalar(grain);
        ground.setColorAt(n, colour);
      }
      filled = end;
      ground.count = filled;
      ground.instanceMatrix.needsUpdate = true;
      if (ground.instanceColor) ground.instanceColor.needsUpdate = true;
      if (filled < total) requestAnimationFrame(slice);
    };
    slice();

    // Water: the mirror gave it the reflection, this is the surface. Two
    // crossing ripple trains bend the reflection, and a Fresnel term decides how
    // much of the sky you see against the depth below. Without it the lake was a
    // flat sheet of glass.
    const WATER_SHADER = {
      name: 'WaterShader',
      uniforms: {
        color: { value: null },
        tDiffuse: { value: null },
        textureMatrix: { value: null },
        uTime: { value: 0 },
        uDeep: { value: new THREE.Color('#0d2a3a') },
        uShallow: { value: new THREE.Color('#4f93a8') },
      },
      vertexShader: `
        uniform mat4 textureMatrix;
        varying vec4 vUv;
        varying vec2 vPos;
        varying vec3 vWorld;
        void main() {
          vUv = textureMatrix * vec4(position, 1.0);
          vPos = position.xy;
          vWorld = (modelMatrix * vec4(position, 1.0)).xyz;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 color;
        uniform sampler2D tDiffuse;
        uniform float uTime;
        uniform vec3 uDeep;
        uniform vec3 uShallow;
        varying vec4 vUv;
        varying vec2 vPos;
        varying vec3 vWorld;

        vec2 ripple(vec2 p, float t) {
          float a = sin(p.x * 1.9 + t * 1.1) * 0.6 + sin(p.y * 2.7 - t * 0.8) * 0.4;
          float b = sin(p.y * 3.3 + t * 1.5) * 0.6 + sin((p.x + p.y) * 2.1 - t * 1.2) * 0.4;
          return vec2(a, b);
        }

        void main() {
          vec2 r = ripple(vPos, uTime);
          // the wave is a slope, and a slope moves what you see in the mirror
          vec2 uv = vUv.xy / vUv.w + r * 0.012;
          vec3 refl = texture2D(tDiffuse, uv).rgb;
          vec3 n = normalize(vec3(r.x * 0.16, 1.0, r.y * 0.16));
          vec3 view = normalize(cameraPosition - vWorld);
          float fres = pow(1.0 - max(dot(view, n), 0.0), 3.0);
          vec3 body = mix(uDeep, uShallow, 0.25 + fres * 0.5);
          vec3 col = mix(body, refl, clamp(0.22 + fres * 0.78, 0.0, 1.0));
          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    };

    // Mirror Lake reflects the world. One extra camera pass, only where there is
    // water, and only when the low-effects mode is off.
    if (!lowfx) {
      import('/vendor/objects/Reflector.js').then(({ Reflector }) => {
        const lake = REGIONS.find((r) => r.key === 'lake');
        if (!lake) return;
        const geo = new THREE.PlaneGeometry(lake.w, lake.h);
        const mirror = new Reflector(geo, {
          clipBias: 0.003,
          textureWidth: 512,
          textureHeight: 512,
          color: 0x8899aa,
          shader: WATER_SHADER,
        });
        mirror.rotation.x = -Math.PI / 2;
        mirror.position.set(lake.x + lake.w / 2, TILE_HEIGHT[T.WATER] + 0.01, lake.y + lake.h / 2);
        worldGroup.add(mirror);
        waterSurface = mirror;
      }).catch(() => {});
    }

    // A floor wider than the map: without it the camera sees past the last
    // tile and the world appears to float on nothing.
    const base = new THREE.Mesh(
      new THREE.PlaneGeometry(400, 400),
      material('#0e1622'),
    );
    base.rotation.x = -Math.PI / 2;
    base.position.set(w / 2, -0.02, h / 2);
    base.receiveShadow = true;
    worldGroup.add(base);

    // --- props, one instanced mesh per primitive of each type
    const byType = new Map();
    const campX = state.campX || 0;
    const campY = state.campY || 0;
    const clearR = 7.5 / U;        // metres to world units; the camp is 5.5 wide
    for (const prop of world.decor || []) {
      if (prop.type === 'chest' || prop.type === 'gate') continue;
      // nothing grows in the clearing: a tree through the tent is the first thing
      // a player would notice and the last thing they would forgive
      if (Math.hypot(prop.x - campX, prop.y - campY) < clearR) continue;
      if (!PROP_PARTS[prop.type]) continue;
      if (!byType.has(prop.type)) byType.set(prop.type, []);
      byType.get(prop.type).push(prop);
    }
    // The props are built one type per frame for the same reason as the ground:
    // a single pass over every tree, pillar and crystal is a visible stop.
    const propJobs = [];
    for (const [type, props] of byType) {
      for (const part of PROP_PARTS[type]) propJobs.push({ part, props, type });
    }
    const propMeshes = new Map();   // type -> the primitive meshes standing in for it
    let job = 0;
    const buildProps = () => {
      if (buildToken !== worldBuildToken) return;
      const sliceEnd = Math.min(propJobs.length, job + 4);
      for (; job < sliceEnd; job++) {
        const { part, props, type } = propJobs[job];
        const mesh = new THREE.InstancedMesh(
          partGeometry(part),
          part.cards
            ? material(part.colour, {
                pbr: false,
                map: pineCardTexture(),
                alphaTest: 0.42,
                side: THREE.DoubleSide,
              })
            : material(part.colour, {
                ...(part.emissive ? { emissive: part.emissive } : {}),
                ...(part.displace ? { displace: part.displace } : {}),
                ...(part.sss ? { sss: part.sss } : {}),
              }),
          props.length,
        );
        props.forEach((prop, index) => {
          const s = prop.size || 1;
          if (part.cards) {
            // every tree is turned a little differently: a forest of identical
            // cards all facing the same way is the tell that it is a card
            const turn = (((prop.x * 31 + prop.y * 17) % 360) * Math.PI) / 180;
            matrix.makeRotationY(turn);
            matrix.scale(cardScale.set(s, s, s));
            matrix.setPosition(prop.x * U, part.y * s, prop.y * U);
          } else {
            matrix.makeScale(s, s, s);
            matrix.setPosition(prop.x * U, part.y * s, prop.y * U);
          }
          mesh.setMatrixAt(index, matrix);
        });
        mesh.instanceMatrix.needsUpdate = true;
        worldGroup.add(mesh);
        registerCull(mesh, props);
        if (!propMeshes.has(type)) propMeshes.set(type, []);
        propMeshes.get(type).push(mesh);
      }
      if (job < propJobs.length) requestAnimationFrame(buildProps);
      else dressProps(byType, propMeshes, buildToken, campX, campY);
    };
    buildProps();

    dressChests(world, buildToken);

    // --- the gate, which opens when the hero is strong enough
    const gate = (world.decor || []).find((p) => p.type === 'gate');
    if (gate) {
      // The gate is a 3.2 x 2.6 slab of dark bars. When it lands beside the camp it
      // reads as a brown crate the hero is standing against - which is what it looked
      // like on the phone. It is pushed out until it is a landmark, not furniture.
      const away = Math.hypot(gate.x - campX, gate.y - campY);
      if (away < 14 / U) {
        const dx = (gate.x - campX) || 1;
        const dy = (gate.y - campY) || 1;
        const len = Math.hypot(dx, dy) || 1;
        gate.x = campX + (dx / len) * (14 / U);
        gate.y = campY + (dy / len) * (14 / U);
      }
      const bars = new THREE.Mesh(new THREE.BoxGeometry(3.2, 2.6, 0.4), material('#2a2f3a'));
      bars.position.set(gate.x * U, 1.3, gate.y * U);
      worldGroup.add(bars);
      worldGroup.userData.gate = bars;

      // the modelled gate stands beside the bars rather than replacing them: the
      // bars are what the engine hides when the gate opens, and a model has no
      // idea what "open" means
      (async () => {
        try {
          const model = await loadModel('gate');
          if (!model || buildToken !== worldBuildToken) return;
          const node = model.clone(true);
          node.position.set(gate.x * U, 0, gate.y * U);
          node.rotation.y = Math.PI / 2;
          worldGroup.add(node);
        } catch {
          /* no model: the bars stand on their own, as before */
        }
      })();
    }

    // --- chests, one figure each, so an opened lid can show
    for (const chest of world.chests || []) {
      // a chest inside the camp reads as a crate someone left in the fire
      if (Math.hypot(chest.x - campX, chest.y - campY) < clearR) continue;
      const figure = new THREE.Group();
      const box = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.34, 0.44), material('#8a5a2a'));
      box.position.y = 0.17;
      const lid = new THREE.Mesh(new THREE.BoxGeometry(0.64, 0.12, 0.48), material('#c9a34a'));
      lid.position.set(0, 0.38, -0.02);
      figure.add(box, lid);
      figure.position.set(chest.x * U, 0, chest.y * U);
      figure.userData.lid = lid;
      chests.set(chest.id ?? `${chest.x},${chest.y}`, figure);
      actors.add(figure);
    }

    // --- the camp. One model carries the tent, the fire ring, the chairs and the
    // table. The cone below is a fallback that stays hidden unless that model fails
    // to arrive - the separate tent.glb that used to stand here was a second tent
    // beside the first, and read as a brown crate the hero was leaning on.
    campTent = new THREE.Mesh(new THREE.ConeGeometry(1.1, 1.4, 5), material('#2f5f8a'));
    campTent.position.set(state.campX * U, 0.7, (state.campY - 2.6 / U) * U);
    campTent.visible = false;
    actors.add(campTent);

    (async () => {
      try {
        const camp = await loadModel('camp').catch(() => null);
        if (camp) {
          const node = camp.clone(true);
          node.position.set(state.campX * U, 0, (state.campY - 2.6 / U) * U);
          // the door faces the camera, the bedroll falls to the left and the table
          // to the right - the same arrangement as the picture of the model
          node.rotation.y = 0;
          worldGroup.add(node);
          // the model's fire sits at the node's own origin, so the flame goes there
          buildCampFlame(node.position.x, node.position.z);

          // A small village around the fire: four houses, each with an inside and
          // walls you have to walk round. The door of each faces the camp, so the
          // street between them is the way in.
          const PX = 1 / U;                     // pixels per metre
          const homes = [
            [-9.0, -4.0, 0.50],
            [8.5, -5.5, -0.62],
            [-7.0, 7.5, 2.55],
            [9.5, 6.0, 3.60],
          ];
          Promise.all([
            loadModel('house').catch(() => null),
            loadModel('interior').catch(() => null),
          ]).then(([house, inside]) => {
            if (!house) return;
            for (const [ox, oz, turn] of homes) {
              const hx = node.position.x + ox;
              const hz = node.position.z + oz;

              const home = house.clone(true);
              home.position.set(hx, 0, hz);
              home.rotation.y = turn;
              worldGroup.add(home);

              // the inside, so walking through the door leads somewhere
              if (inside) {
                const room = inside.clone(true);
                room.position.set(hx, 0.02, hz);
                room.rotation.y = turn;
                worldGroup.add(room);
              }

              // walls that stop the hero, with a gap where the door is. The engine
              // owns collision, so these go into its blocker list in pixels - one
              // circle per step, because a blocker is a circle and a wall is a line.
              const cos = Math.cos(turn), sin = Math.sin(turn);
              const halfW = 3.0, halfD = 2.5, step = 0.6;
              const walls = [];
              for (let x = -halfW; x <= halfW; x += step) {
                walls.push([x, -halfD, true]);      // front, with the door gap
                walls.push([x, halfD, false]);      // back
              }
              for (let z = -halfD; z <= halfD; z += step) {
                walls.push([-halfW, z, false]);     // left
                walls.push([halfW, z, false]);      // right
              }
              for (const [lx, lz, isDoorWall] of walls) {
                if (isDoorWall && Math.abs(lx) < 0.75) continue;   // the doorway
                const wx = hx + lx * cos + lz * sin;
                const wz = hz - lx * sin + lz * cos;
                state.world.blockers.push({ x: wx * PX, y: wz * PX, r: 0.34 * PX });
              }
            }
          }).catch(() => {});

          // the watcher: one figure that walks the ring of houses and never stops,
          // so there is always someone looking at the walls
          loadModel('watcher').then((w) => {
            if (!w) return;
            const guard = w.clone(true);
            guard.scale.setScalar(1.0);
            worldGroup.add(guard);
            watchers.push({
              node: guard,
              cx: node.position.x, cz: node.position.z,
              radius: 11.5, angle: 0, speed: 0.16,
            });
          }).catch(() => {});
        }

        else campTent.visible = true;   // no model: the cone is the camp
      } catch {
        campTent.visible = true;
      }
    })();
    campLight = new THREE.PointLight('#ffb066', 2.2, 12, 2);
    campLight.position.set(state.campX * U, 0.8, state.campY * U);
    scene.add(campLight);

    builtWorld = world;
  }

  function resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    renderer.setSize(w, h, false);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    camera.aspect = w / Math.max(1, h);
    camera.updateProjectionMatrix();
    if (composer) composer.setSize(w, h);
  }

  function place(group, x, y, lift = 0) {
    group.position.set(x * U, lift, y * U);
  }

  function draw(state, cam, now, peerList = [], inLobby = false) {
    adaptQuality(now || performance.now());
    if (!state || !state.world) return;
    // the hour can turn while the game is open, so the sky is read every frame
    applySky(inLobby ? LOBBY_HOUR : null);
    stepWeather(1 / 60);
    stepClouds(1 / 60);
    stepWater(1 / 60);
    stepCampFlame(1 / 60);
    // The lobby and the game are two different places. The lobby used to be the
    // game's field with the props swapped, which is why it looked like the
    // wilds - so the mode now decides what the world group holds.
    lobbyGroup.visible = inLobby;
    worldGroup.visible = !inLobby;
    if (inLobby !== lobbyMode) {
      lobbyMode = inLobby;
      clearGroup(worldGroup);
      builtWorld = null;
      lobbyBuilt = false;
      if (inLobby) buildLobbyGround(lobbyGroup);
    }
    if (!inLobby && builtWorld !== state.world) buildWorld(state);
    resizeIfNeeded();

    const player = state.player;
    if (!lobbyBuilt && inLobby) { buildLobbyProps(lobbyGroup, player.x * U, player.y * U); buildLobbyNpcs(lobbyGroup, player.x * U, player.y * U); }
    place(hero, player.x, player.y);
    // Two separate turns, which is what was asked for: dragging the world moves the
    // camera around a hero who keeps facing the same way - walk round him and you see
    // his back, because that is what walking round someone does. Tapping him turns
    // him and nothing else.
    hero.rotation.y = inLobby
      ? Math.PI + heroSpin                       // his own facing, camera-independent
      : Math.atan2(player.facing.x, player.facing.y);
    // in first person the camera is inside his head, so he is not drawn at all
    hero.visible = inLobby || cameraMode !== 'fp';

    // the companion bird flaps: wings are nodes, so this is two rotations
    for (const figure of pets.values()) {
      const wings = figure.userData.wings;
      if (!wings || !wings.l) continue;
      const beat = Math.sin(now * 0.012) * 0.7;
      wings.l.rotation.x = beat;
      wings.r.rotation.x = -beat;
    }

    // the watcher walks its ring, always turning to face the way it is going
    for (const w of watchers) {
      w.angle += w.speed * (now - (w.last || now)) * 0.001;
      w.last = now;
      const x = w.cx + Math.cos(w.angle) * w.radius;
      const z = w.cz + Math.sin(w.angle) * w.radius;
      w.node.position.set(x, 0, z);
      w.node.rotation.y = -w.angle + Math.PI / 2;
      w.node.position.y = Math.abs(Math.sin(w.angle * 6)) * 0.02;
    }

    // the townsfolk breathe and shift their weight; a street of frozen figures reads
    // as a screenshot rather than a place
    for (const folk of lobbyFolk) {
      const j = folk.userData.joints;
      if (!j) continue;
      const t = now * 0.0016 + (folk.userData.phase || 0);
      if (j.head) j.head.rotation.x = Math.sin(t) * 0.04;
      const shift = Math.sin(t * 0.7) * 0.06;
      if (j.legL) j.legL.rotation.x = shift;
      if (j.legR) j.legR.rotation.x = -shift;
      if (j.fl) { j.fl.rotation.x = shift; j.br.rotation.x = shift; j.fr.rotation.x = -shift; j.bl.rotation.x = -shift; }
      folk.position.y = Math.abs(Math.sin(t * 1.3)) * 0.012;
    }

    // the walk cycle. The legs are the walk: one forward as the other goes back, with
    // the arms opposite them, which is what stops a figure sliding across the ground.
    const walk = Math.sin(player.walkPhase || 0);
    hero.position.y = Math.abs(walk) * 0.045;
    const j = hero.userData?.joints;
    if (j) {
      // the engine advances walkPhase only while the hero is moving, so a change
      // in it is the walk signal - there is no `anim` field on the player
      const phase = player.walkPhase || 0;
      const moving = Math.abs(phase - lastWalkPhase) > 1e-4 ? 1 : 0;
      lastWalkPhase = phase;
      const swing = walk * 0.55 * moving;
      if (j.legL) j.legL.rotation.x = swing;
      if (j.legR) j.legR.rotation.x = -swing;
      if (j.armL) j.armL.rotation.x = -swing * 0.8;
      if (j.armR) j.armR.rotation.x = swing * 0.8;
      // an attack throws the right arm up and forward, then lets it fall back
      const hit = player.atkTimer > 0 ? Math.sin((1 - player.atkTimer / 0.26) * Math.PI) : 0;
      if (j.armR) j.armR.rotation.x = swing * 0.8 - hit * 1.7;
      if (j.head) j.head.rotation.x = -hit * 0.15;
    }
    // the primitive fallback still has its own arm
    const arm = hero.userData?.arm;
    if (arm) {
      const swing = player.atkTimer > 0 ? Math.sin((1 - player.atkTimer / 0.26) * Math.PI) : 0;
      arm.rotation.y = -swing * 1.9;
      arm.rotation.x = -0.15 - swing * 0.4;
    }

    // monsters: created once per id, hidden when dead
    const seen = new Set();
    for (const monster of state.monsters || []) {
      seen.add(monster.id);
      let figure = monsters.get(monster.id);
      if (!figure) {
        figure = monsterFigure(monster.type);
        monsters.set(monster.id, figure);
        actors.add(figure);

        const modelName = MONSTER_MODEL[monster.type];
        if (modelName) {
          const target = figure;
          loadModel(modelName)
            .then((model) => {
              if (!model || target.userData.modelAdded) return;
              const node = model.clone(true);
              target.add(node);
              for (const child of target.children) {
                if (child !== node) child.visible = false;
              }
              // the four monsters that were rebuilt with joints get their legs back
              target.userData.joints = {
                head: node.getObjectByName('head'),
                fl: node.getObjectByName('leg_fl'),
                fr: node.getObjectByName('leg_fr'),
                bl: node.getObjectByName('leg_bl'),
                br: node.getObjectByName('leg_br'),
              };
              target.userData.modelAdded = true;
            })
            .catch(() => { /* the primitive monster stands, as before */ });
        }
      }
      figure.visible = !monster.dead;
      if (monster.dead) continue;
      place(figure, monster.x, monster.y);
      figure.rotation.y = Math.atan2(
        player.x - monster.x,
        player.y - monster.y,
      );
      // a step bob and a lean, from the distance it has covered - no bones needed
      const moved = Math.hypot(monster.x - (figure.userData.lastX ?? monster.x),
                               monster.y - (figure.userData.lastY ?? monster.y));
      figure.userData.lastX = monster.x;
      figure.userData.lastY = monster.y;
      const stride = (figure.userData.stride = (figure.userData.stride || Math.random() * 6) + moved * 0.05);
      figure.position.y = Math.abs(Math.sin(stride)) * 0.06;
      figure.rotation.z = Math.sin(stride) * 0.05;
      const legs = figure.userData.joints;
      if (legs && legs.fl) {
        // diagonal pairs move together: front-left with back-right
        const swing = Math.sin(stride) * 0.5;
        legs.fl.rotation.x = swing;
        legs.br.rotation.x = swing;
        legs.fr.rotation.x = -swing;
        legs.bl.rotation.x = -swing;
        if (legs.head) legs.head.rotation.x = Math.sin(stride * 2) * 0.05;
      }
      const hurt = monster.hp / monster.maxHp;
      figure.scale.setScalar(0.82 + 0.18 * Math.max(0, hurt));
      if (monster.type === 'slime') figure.position.y = 0.06 + Math.sin(now * 0.004 + monster.id) * 0.05;
    }
    for (const [id, figure] of monsters) {
      if (!seen.has(id)) {
        actors.remove(figure);
        monsters.delete(id);
      }
    }

    // wildlife grazes and bolts; the engine owns where it is
    const seenWild = new Set();
    (state.wildlife || []).forEach((animal, index) => {
      seenWild.add(index);
      let figure = wildlife.get(index);
      if (!figure) {
        // birds use the bird model when it has arrived; the primitive is the
        // fallback, and a 14 cm sphere is what made them invisible before
        if (animal.type === 'bird' && birdModel) {
          figure = birdModel.clone(true);
          figure.scale.setScalar(0.9);
        } else {
          figure = wildlifeFigure(animal.type);
        }
        wildlife.set(index, figure);
        actors.add(figure);
      }
      place(figure, animal.x, animal.y);
      figure.rotation.y = Math.atan2(animal.vx || 0, animal.vy || 0) || figure.rotation.y;
    });
    for (const [index, figure] of wildlife) {
      if (!seenWild.has(index)) {
        actors.remove(figure);
        wildlife.delete(index);
      }
    }

    // the companion
    if (state.pet) {
      // One slot, one key. The old code keyed this map by the pet's id, which is
      // regenerated whenever the world is rebuilt - so a fresh primitive was made
      // on every rebuild and the model, once loaded, sat underneath it.
      const slot = 'companion';
      let figure = pets.get(slot);
      if (!figure) {
        if (companionModel) {
          figure = companionModel.clone(true);
          figure.add(contactShadow(0.3));
          figure.userData.wings = {
            l: figure.getObjectByName('wing_l'),
            r: figure.getObjectByName('wing_r'),
          };
        } else {
          figure = petFigure(state.pet.id);
        }
        pets.set(slot, figure);
        actors.add(figure);
        petFigureObj = figure;
      }
      // In the lobby the pet stands in front of the hero and turns to him, so its
      // face is what the player sees. In a run it just follows and looks ahead.
      if (inLobby) {
        // Hovering in front of the hero and turned to the player, so the lobby
        // shows the pet's face rather than its back. The bob is what makes it
        // read as flying instead of floating.
        place(figure, player.x - 16, player.y - 22, 0.52 + Math.sin(now * 0.0022) * 0.045);
        // Same facing as the hero, plus the half turn its own model needs: the
        // bird's forward is the opposite of the hero's, so copying his angle alone
        // left it looking into the screen while he looked at the player.
        figure.rotation.y = hero.rotation.y + Math.PI;
        figure.rotation.z = Math.sin(now * 0.0022) * 0.06;
      } else {
        place(figure, state.pet.x, state.pet.y);
        figure.rotation.y = Math.atan2(player.x - state.pet.x, player.y - state.pet.y);
        figure.rotation.z = 0;
      }
    }

    // chests open as the hero opens them
    for (const chest of state.world.chests || []) {
      const figure = chests.get(chest.id ?? `${chest.x},${chest.y}`);
      if (!figure) continue;
      const lid = figure.userData.lid;
      if (lid) lid.rotation.x = chest.opened ? -1.1 : 0;
    }

    // loot and projectiles: pooled, so a busy fight allocates nothing
    (state.drops || []).forEach((drop, index) => {
      let mesh = drops[index];
      if (!mesh) {
        mesh = new THREE.Mesh(
          new THREE.OctahedronGeometry(0.14, 0),
          material(drop.type === 'gold' ? '#f2c14a' : drop.type === 'potion' ? '#e0574a' : '#cfe3ff'),
        );
        drops[index] = mesh;
        actors.add(mesh);
      }
      mesh.visible = true;
      mesh.position.set(drop.x * U, 0.3 + Math.sin(now * 0.006 + index) * 0.06, drop.y * U);
      mesh.rotation.y = now * 0.003;
      dropCount = Math.max(dropCount, index + 1);
    });
    for (let i = (state.drops || []).length; i < dropCount; i++) {
      if (drops[i]) drops[i].visible = false;
    }

    (state.projectiles || []).forEach((shot, index) => {
      let mesh = projectiles[index];
      if (!mesh) {
        mesh = new THREE.Mesh(new THREE.SphereGeometry(0.12, 8, 6), material('#ffb066'));
        projectiles[index] = mesh;
        actors.add(mesh);
      }
      mesh.visible = true;
      mesh.position.set(shot.x * U, 0.7, shot.y * U);
      projectileCount = Math.max(projectileCount, index + 1);
    });
    for (let i = (state.projectiles || []).length; i < projectileCount; i++) {
      if (projectiles[i]) projectiles[i].visible = false;
    }

    // co-op: a figure per friend, with their name over it
    const seenPeers = new Set();
    for (const peer of peerList) {
      const key = peer.name || 'friend';
      seenPeers.add(key);
      let entry = peers.get(key);
      if (!entry) {
        const group = heroFigure();
        const coat = peerTint(key);
        group.traverse((node) => {
          if (node.isMesh && node.material && node.material.color) {
            // the tunic is the only part that should take the name's colour
            if (node.geometry.type === 'CylinderGeometry') node.material.color.set(coat);
          }
        });
        const sprite = nameSprite(key);
        group.add(sprite);
        entry = { group, sprite };
        peers.set(key, entry);
        actors.add(group);
      }
      place(entry.group, peer.x, peer.y);
      const swing = peer.anim === 'attack' ? 0.5 : 0;
      entry.group.rotation.y = Math.atan2(player.x - peer.x, player.y - peer.y);
      entry.group.position.y = peer.anim === 'walk' ? Math.abs(Math.sin(now * 0.008)) * 0.05 : swing * 0.02;
    }
    for (const [key, entry] of peers) {
      if (!seenPeers.has(key)) {
        actors.remove(entry.group);
        peers.delete(key);
      }
    }

    // the camp gate opens when the engine says so
    const gate = worldGroup.userData.gate;
    if (gate) gate.visible = !state.gateOpen;

    // camera: behind and above the hero, easing so a dash does not snap it
    const targetX = player.x * U;
    const targetZ = player.y * U;
    const ease = first ? 1 : 0.12;
    first = false;
    // FP and TP: the two the player already knows from every shooting game. TP sits
    // over the shoulder, FP sits at the eye. The hero is hidden in FP, because a
    // camera inside a head sees the inside of a head.
    const fp = !inLobby && cameraMode === 'fp';
    const camUp = inLobby ? LOBBY_CAM_UP : fp ? 1.62 : 2.15;
    const camBack = inLobby ? LOBBY_CAM_BACK : fp ? 0.12 : 3.4;
    // In first person the camera sits at the eye and looks level down the facing, not
    // down at the hero's feet - looking at his own boots is what made FP show grass.
    const lookAt = inLobby ? LOBBY_LOOK_AT : fp ? camUp : 0.9;
    // in the lobby the view can be turned right round the hero
    // (ক) the camera pulls in when something is between it and the hero. Without
    // this it sits inside a tree trunk, which is what the last screenshot showed.
    let back = camBack;
    if (!inLobby && !fp) {
      // the first metre belongs to the hero: sampling from zero made the camera sit
      // on his shoulders, because the tile he stands on counts as blocked space
      const steps = 7;
      for (let i = 1; i <= steps; i += 1) {
        const d = (camBack * i) / steps;
        if (d < 1.4) continue;
        if (circleBlocked(state.world, targetX / U, (targetZ + d) / U, 0.3)) {
          back = Math.max(1.4, (camBack * (i - 1)) / steps);
          break;
        }
      }
    }
    const camX = inLobby ? targetX + Math.sin(lobbyOrbit) * camBack : targetX;
    const camZ = inLobby ? targetZ + Math.cos(lobbyOrbit) * camBack : targetZ + back;
    camera.position.x += (camX - camera.position.x) * ease;
    camera.position.z += (camZ - camera.position.z) * ease;
    camera.position.y += (camUp - camera.position.y) * ease;
    // in first person the eye looks forward along the facing, ten metres out
    if (fp) {
      const fx = Math.sin(Math.atan2(player.facing.x, player.facing.y));
      const fz = Math.cos(Math.atan2(player.facing.x, player.facing.y));
      camera.lookAt(targetX + fx * 10, lookAt, targetZ + fz * 10);
    } else {
      camera.lookAt(targetX, lookAt, targetZ);
    }

    // view culling: only the half in front of the camera, and only what the fog
    // has not swallowed, is drawn. The forward vector is the camera's own, so it
    // follows the hero's back and the first-person eye alike.
    if (!inLobby) {
      cullByView(camera.position.x, camera.position.y, camera.position.z, state.world);
    }

    // the spin a tap starts, easing to a stop
    if (heroSpinVel !== 0) {
      heroSpin += heroSpinVel * 0.016;
      heroSpinVel *= 0.94;
      if (Math.abs(heroSpinVel) < 0.05) heroSpinVel = 0;
      if (heroSpin > Math.PI * 2) { heroSpin -= Math.PI * 2; heroSpinVel = 0; }
    }

    if (composer) composer.render();
    else renderer.render(scene, camera);
  }

  let lastW = 0;
  let lastH = 0;
  function resizeIfNeeded() {
    if (window.innerWidth === lastW && window.innerHeight === lastH) return;
    lastW = window.innerWidth;
    lastH = window.innerHeight;
    resize();
  }

  resize();

  return {
    resize,
    draw,
    setWeather,
    setCameraMode(mode) {
      cameraMode = mode === 'fp' ? 'fp' : 'tp';
      if (!fpArms) buildFpArms();
      if (fpArms) fpArms.visible = cameraMode === 'fp';
    },
    getCameraMode() { return cameraMode; },
    dispose() {
      renderer.dispose();
      clearGroup(worldGroup);
      clearGroup(actors);
    },
    get size() {
      return { W: window.innerWidth, H: window.innerHeight };
    },
  };
}
