// Zen Drift — canvas renderer. Everything is drawn procedurally: no image
// assets, no sprite sheets, nothing to download.

import { TILE, T, MAP_W, MAP_H } from './engine/world.js';
import { PLAYER, MONSTERS } from './engine/game.js';
import { equippedItem } from './engine/items.js';
import { activeTheme, petSkin } from './engine/events.js';

export const PALETTE = {
  [T.WATER]: ['#16375a', '#1a4066'],
  [T.SAND]: ['#c3b183', '#cbbb8d'],
  [T.GRASS]: ['#2d573a', '#315e3f'],
  [T.DIRT]: ['#4a3a29', '#52412e'],
  [T.FOREST]: ['#1e412d', '#224832'],
  [T.MARSH]: ['#2a4640', '#2e4d46'],
  [T.STONE]: ['#3a404d', '#414855'],
  [T.RUIN]: ['#474350', '#4e4a58'],
  [T.EMBER]: ['#4b2a22', '#552f26'],
  [T.WALL]: ['#20242c', '#272b34'],
  [T.LAVA]: ['#7d2f15', '#8f3719'],
  [T.DESERT]: ['#c9b072', '#d3ba7c'],
  [T.CAVE]: ['#28232f', '#2d2836'],
};

function hash(x, y) {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function createRenderer(canvas) {
  const ctx = canvas.getContext('2d');
  let W = 0;
  let H = 0;
  let dpr = 1;
  let minimap = null;
  let minimapWorld = null;

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = window.innerWidth;
    H = window.innerHeight;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    canvas.style.width = `${W}px`;
    canvas.style.height = `${H}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function buildMinimap(world) {
    if (minimapWorld === world) return;
    minimapWorld = world;
    minimap = document.createElement('canvas');
    minimap.width = MAP_W;
    minimap.height = MAP_H;
    const mctx = minimap.getContext('2d');
    for (let y = 0; y < MAP_H; y++) {
      for (let x = 0; x < MAP_W; x++) {
        const tile = world.tiles[y * MAP_W + x];
        mctx.fillStyle = (PALETTE[tile] || PALETTE[T.GRASS])[0];
        mctx.fillRect(x, y, 1, 1);
      }
    }
  }

  /* --------------------------------------------------------------- ground */

  function drawTiles(state, cam, now) {
    const world = state.world;
    const x0 = Math.max(0, Math.floor(cam.x / TILE));
    const y0 = Math.max(0, Math.floor(cam.y / TILE));
    const x1 = Math.min(MAP_W - 1, Math.ceil((cam.x + W) / TILE));
    const y1 = Math.min(MAP_H - 1, Math.ceil((cam.y + H) / TILE));

    for (let ty = y0; ty <= y1; ty++) {
      for (let tx = x0; tx <= x1; tx++) {
        const tile = world.tiles[ty * MAP_W + tx];
        const colors = PALETTE[tile] || PALETTE[T.GRASS];
        const n = hash(tx, ty);
        const px = Math.round(tx * TILE - cam.x);
        const py = Math.round(ty * TILE - cam.y);

        if (tile === T.WATER) {
          const wave = Math.sin(tx * 0.7 + ty * 0.4 + now * 0.0016) * 0.5 + 0.5;
          ctx.fillStyle = colors[0];
          ctx.fillRect(px, py, TILE, TILE);
          ctx.fillStyle = `rgba(120, 200, 255, ${0.05 + wave * 0.07})`;
          ctx.fillRect(px, py + 6 + wave * 6, TILE, 3);
        } else if (tile === T.LAVA) {
          const pulse = Math.sin(tx * 0.5 + ty * 0.3 + now * 0.004) * 0.5 + 0.5;
          ctx.fillStyle = colors[0];
          ctx.fillRect(px, py, TILE, TILE);
          ctx.fillStyle = `rgba(255, 150, 60, ${0.12 + pulse * 0.2})`;
          ctx.fillRect(px + 4, py + 5, TILE - 8, TILE - 10);
        } else {
          ctx.fillStyle = n > 0.5 ? colors[1] : colors[0];
          ctx.fillRect(px, py, TILE, TILE);

          // light falls from above: every tile is lit at the top and shaded at
          // the bottom, which gives the ground depth instead of a flat wash
          const light = ctx.createLinearGradient(px, py, px, py + TILE);
          light.addColorStop(0, 'rgba(255, 250, 235, 0.09)');
          light.addColorStop(0.45, 'rgba(255, 255, 255, 0)');
          light.addColorStop(1, 'rgba(0, 0, 0, 0.18)');
          ctx.fillStyle = light;
          ctx.fillRect(px, py, TILE, TILE);
          // small ground detail
          if (n > 0.86) {
            ctx.fillStyle = 'rgba(0, 0, 0, 0.10)';
            ctx.fillRect(px + 6, py + 8, 4, 3);
            ctx.fillRect(px + 18, py + 20, 5, 3);
          } else if (n < 0.12) {
            ctx.fillStyle = 'rgba(255, 255, 255, 0.045)';
            ctx.fillRect(px + 10, py + 14, 6, 4);
          }
          if (tile === T.GRASS || tile === T.FOREST) {
            ctx.strokeStyle = 'rgba(140, 220, 150, 0.10)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(px + 8, py + 24);
            ctx.lineTo(px + 10, py + 18);
            ctx.moveTo(px + 22, py + 26);
            ctx.lineTo(px + 24, py + 20);
            ctx.stroke();
          }
        }
        // tile seam, very subtle
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.05)';
        ctx.strokeRect(px + 0.5, py + 0.5, TILE - 1, TILE - 1);
      }
    }
  }

  /* ---------------------------------------------------------------- props */

  function drawShadow(x, y, rx, ry, alpha = 0.28) {
    ctx.fillStyle = `rgba(0, 0, 0, ${alpha})`;
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  function drawProp(prop, cam, now) {
    const x = prop.x - cam.x;
    const y = prop.y - cam.y;
    const s = prop.size || 1;

    switch (prop.type) {
      case 'tree': {
        drawShadow(x, y + 6, 13 * s, 5 * s);
        ctx.fillStyle = '#3a2a1d';
        ctx.fillRect(x - 3 * s, y - 4, 6 * s, 14 * s);
        const layers = [
          { r: 17 * s, dy: -12 * s, c: '#1c4a2f' },
          { r: 13 * s, dy: -22 * s, c: '#245c39' },
          { r: 9 * s, dy: -31 * s, c: '#2d6f45' },
        ];
        for (const layer of layers) {
          ctx.fillStyle = layer.c;
          ctx.beginPath();
          ctx.arc(x, y + layer.dy, layer.r, 0, Math.PI * 2);
          ctx.fill();
        }
        break;
      }
      case 'bush': {
        drawShadow(x, y + 4, 10 * s, 4 * s, 0.22);
        ctx.fillStyle = '#26543a';
        ctx.beginPath();
        ctx.arc(x - 5 * s, y, 8 * s, 0, Math.PI * 2);
        ctx.arc(x + 5 * s, y, 7 * s, 0, Math.PI * 2);
        ctx.arc(x, y - 5 * s, 8 * s, 0, Math.PI * 2);
        ctx.fill();
        break;
      }
      case 'rock': {
        drawShadow(x, y + 5, 12 * s, 4 * s, 0.3);
        ctx.fillStyle = '#5b6270';
        ctx.beginPath();
        ctx.moveTo(x - 11 * s, y + 5);
        ctx.lineTo(x - 6 * s, y - 9 * s);
        ctx.lineTo(x + 4 * s, y - 11 * s);
        ctx.lineTo(x + 11 * s, y + 2);
        ctx.lineTo(x + 5 * s, y + 6);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.10)';
        ctx.beginPath();
        ctx.moveTo(x - 6 * s, y - 9 * s);
        ctx.lineTo(x + 4 * s, y - 11 * s);
        ctx.lineTo(x - 1 * s, y - 2);
        ctx.closePath();
        ctx.fill();
        break;
      }
      case 'pillar': {
        drawShadow(x, y + 8, 12 * s, 5 * s, 0.3);
        const h = 34 * s;
        ctx.fillStyle = prop.ember ? '#4a3038' : '#575d6b';
        ctx.fillRect(x - 7 * s, y - h, 14 * s, h);
        ctx.fillStyle = prop.ember ? '#6b4048' : '#6b7280';
        ctx.fillRect(x - 9 * s, y - h - 4 * s, 18 * s, 5 * s);
        if (prop.ember) {
          ctx.fillStyle = `rgba(255, 130, 60, ${0.35 + 0.25 * Math.sin(now * 0.004 + x)})`;
          ctx.fillRect(x - 3, y - h + 8, 6, h - 14);
        }
        break;
      }
      case 'cactus': {
        const size = prop.size || 1;
        ctx.fillStyle = '#2f6b43';
        ctx.fillRect(x - 3 * size, y - 22 * size, 6 * size, 24 * size);
        ctx.fillRect(x - 10 * size, y - 14 * size, 8 * size, 4 * size);
        ctx.fillRect(x - 10 * size, y - 14 * size, 4 * size, 10 * size);
        ctx.fillRect(x + 4 * size, y - 18 * size, 7 * size, 4 * size);
        ctx.fillRect(x + 7 * size, y - 18 * size, 4 * size, 9 * size);
        ctx.fillStyle = 'rgba(20, 60, 40, 0.55)';
        ctx.fillRect(x - 3 * size, y - 22 * size, 2 * size, 24 * size);
        break;
      }

      case 'stalagmite': {
        const size = prop.size || 1;
        const h = 26 * size;
        ctx.fillStyle = '#3b3446';
        ctx.beginPath();
        ctx.moveTo(x - 8 * size, y + 10);
        ctx.lineTo(x, y + 10 - h);
        ctx.lineTo(x + 8 * size, y + 10);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = 'rgba(150, 170, 220, 0.16)';
        ctx.beginPath();
        ctx.moveTo(x - 3 * size, y + 10);
        ctx.lineTo(x, y + 10 - h);
        ctx.lineTo(x + 1 * size, y + 10);
        ctx.closePath();
        ctx.fill();
        break;
      }

      case 'reed': {
        ctx.strokeStyle = '#3f6b52';
        ctx.lineWidth = 2;
        for (let i = -1; i <= 1; i++) {
          ctx.beginPath();
          ctx.moveTo(x + i * 4, y + 6);
          ctx.quadraticCurveTo(x + i * 7, y - 6 * s, x + i * 9 + Math.sin(now * 0.002 + i) * 2, y - 14 * s);
          ctx.stroke();
        }
        break;
      }
      case 'crystal': {
        drawShadow(x, y + 5, 10 * s, 4 * s, 0.25);
        const glow = 0.35 + 0.25 * Math.sin(now * 0.003 + x * 0.1);
        ctx.fillStyle = `rgba(255, 120, 60, ${glow * 0.5})`;
        ctx.beginPath();
        ctx.arc(x, y - 8 * s, 16 * s, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ff8a4c';
        ctx.beginPath();
        ctx.moveTo(x, y - 24 * s);
        ctx.lineTo(x + 7 * s, y - 6 * s);
        ctx.lineTo(x, y + 4);
        ctx.lineTo(x - 7 * s, y - 6 * s);
        ctx.closePath();
        ctx.fill();
        break;
      }
      case 'rubble':
      case 'emberrock': {
        drawShadow(x, y + 4, 9 * s, 3 * s, 0.22);
        ctx.fillStyle = prop.type === 'rubble' ? '#514c5a' : '#4a3029';
        ctx.beginPath();
        ctx.arc(x - 4, y, 6 * s, 0, Math.PI * 2);
        ctx.arc(x + 5, y + 2, 5 * s, 0, Math.PI * 2);
        ctx.fill();
        break;
      }
      case 'chest': {
        drawShadow(x, y + 8, 14, 5, 0.3);
        const w = 26;
        const h = 20;
        ctx.fillStyle = prop.opened ? '#5a4630' : '#7a5a34';
        ctx.fillRect(x - w / 2, y - h / 2, w, h);
        ctx.fillStyle = prop.opened ? '#3a2c1e' : '#8f6a3d';
        ctx.fillRect(x - w / 2, y - h / 2 - (prop.opened ? 0 : 6), w, 8);
        ctx.strokeStyle = '#d8b45a';
        ctx.lineWidth = 2;
        ctx.strokeRect(x - w / 2 + 1, y - h / 2 + 1, w - 2, h - 2);
        ctx.fillStyle = '#f0d27a';
        ctx.fillRect(x - 3, y - 2, 6, 6);
        if (!prop.opened) {
          const pulse = 0.35 + 0.3 * Math.sin(now * 0.004);
          ctx.fillStyle = `rgba(255, 226, 130, ${pulse * 0.5})`;
          ctx.beginPath();
          ctx.arc(x, y - 2, 22, 0, Math.PI * 2);
          ctx.fill();
        }
        break;
      }
      case 'gate': {
        const sealed = !prop.disabled;
        ctx.save();
        ctx.globalAlpha = sealed ? 1 : 0.28;
        ctx.fillStyle = '#2a2f3b';
        for (let i = -2; i <= 2; i++) {
          ctx.fillRect(x + i * 10 - 3, y - 34, 6, 62);
        }
        ctx.strokeStyle = '#4a5162';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(x - 26, y - 34);
        ctx.lineTo(x + 26, y - 34);
        ctx.moveTo(x - 26, y + 20);
        ctx.lineTo(x + 26, y + 20);
        ctx.stroke();
        if (sealed) {
          const pulse = 0.25 + 0.2 * Math.sin(now * 0.003);
          ctx.fillStyle = `rgba(255, 110, 90, ${pulse})`;
          ctx.fillRect(x - 26, y - 34, 52, 54);
        }
        ctx.restore();
        break;
      }
      default:
        break;
    }
  }

  /* ------------------------------------------------------------ entities */

  function drawPet(state, cam, now) {
    const pet = state.pet;
    if (!pet) return;
    const x = pet.x - cam.x;
    const y = pet.y - cam.y;
    if (x < -40 || y < -40 || x > W + 40 || y > H + 40) return;

    const fox = pet.id === 'fox';
    // The event gives the companion its coat; the silhouette never changes, so
    // the theme cannot affect how it fights.
    const skin = petSkin(activeTheme(), pet.id, fox
      ? { body: '#e07a3c', trim: '#f6d3a8' }
      : { body: '#6c7a8f', trim: '#c8d3e2' });
    const body = skin.body;
    const trim = skin.trim;
    const bob = Math.sin(now / (fox ? 220 : 320)) * (fox ? 1.2 : 0.8);

    if (pet.down > 0) ctx.globalAlpha = 0.35;
    drawShadow(x, y + 7, fox ? 9 : 12, 4, 0.28);

    if (fox) {
      // bushy tail: a filled sweep with a pale tip, not a bent stroke
      ctx.fillStyle = body;
      ctx.beginPath();
      ctx.moveTo(x - 7, y + 2);
      ctx.quadraticCurveTo(x - 21, y - 1, x - 18, y - 9);
      ctx.quadraticCurveTo(x - 13, y - 13, x - 10, y - 8);
      ctx.quadraticCurveTo(x - 11, y - 4, x - 4, y - 2);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = trim;
      ctx.beginPath();
      ctx.ellipse(x - 17, y - 9, 2.6, 2, -0.6, 0, Math.PI * 2);
      ctx.fill();
      // slim body
      ctx.fillStyle = body;
      ctx.beginPath();
      ctx.ellipse(x, y + bob, 9, 6.5, 0, 0, Math.PI * 2);
      ctx.fill();
      // head and pointed ears
      const hx = x + (pet.facing.x >= 0 ? 7 : -7);
      ctx.beginPath();
      ctx.arc(hx, y - 4 + bob, 5.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(hx - 4, y - 8 + bob);
      ctx.lineTo(hx - 5.5, y - 13 + bob);
      ctx.lineTo(hx - 1, y - 9 + bob);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(hx + 4, y - 8 + bob);
      ctx.lineTo(hx + 5.5, y - 13 + bob);
      ctx.lineTo(hx + 1, y - 9 + bob);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = trim;
      ctx.beginPath();
      ctx.ellipse(hx + (pet.facing.x >= 0 ? 3 : -3), y - 2 + bob, 2.6, 2, 0, 0, Math.PI * 2);
      ctx.fill();
    } else {
      // stubby tail
      ctx.fillStyle = body;
      ctx.beginPath();
      ctx.arc(x - 11, y - 1, 3.4, 0, Math.PI * 2);
      ctx.fill();
      // heavy body
      ctx.beginPath();
      ctx.ellipse(x, y + bob, 12, 9, 0, 0, Math.PI * 2);
      ctx.fill();
      // big square head with round ears
      const hx = x + (pet.facing.x >= 0 ? 9 : -9);
      ctx.beginPath();
      ctx.arc(hx, y - 5 + bob, 7.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(hx - 6, y - 11 + bob, 3.1, 0, Math.PI * 2);
      ctx.arc(hx + 6, y - 11 + bob, 3.1, 0, Math.PI * 2);
      ctx.fill();
      // muzzle and a collar
      ctx.fillStyle = trim;
      ctx.beginPath();
      ctx.ellipse(hx + (pet.facing.x >= 0 ? 4 : -4), y - 3 + bob, 3.6, 2.6, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#c05a3a';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(x + (pet.facing.x >= 0 ? 6 : -6), y - 1 + bob, 5.5, -0.6, 0.6);
      ctx.stroke();
      // legs
      ctx.fillStyle = body;
      ctx.fillRect(x - 7, y + 6, 3, 5);
      ctx.fillRect(x + 4, y + 6, 3, 5);
    }

    // a small health line above the head
    const pct = Math.max(0, pet.hp / pet.maxHp);
    if (pct < 1) {
      ctx.globalAlpha = 1;
      ctx.fillStyle = 'rgba(10, 14, 22, 0.75)';
      ctx.fillRect(x - 11, y - 20, 22, 3);
      ctx.fillStyle = pct > 0.4 ? '#6ee08a' : '#ff9a6b';
      ctx.fillRect(x - 11, y - 20, 22 * pct, 3);
    }
    ctx.globalAlpha = 1;
  }

  function drawWildlife(state, cam, now) {
    for (const w of state.wildlife || []) {
      const x = w.x - cam.x;
      const y = w.y - cam.y;
      if (x < -40 || y < -40 || x > W + 40 || y > H + 40) continue;

      if (w.type === 'bird') {
        const flap = Math.sin(now / 120 + w.phase) * 4;
        ctx.strokeStyle = '#20242e';
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(x - 7, y - 8 + flap);
        ctx.quadraticCurveTo(x, y - 2, x + 7, y - 8 + flap);
        ctx.stroke();
        continue;
      }

      drawShadow(x, y + 8, 11, 4, 0.26);
      const facingLeft = w.x < (w.home ? w.home.x : w.x);

      if (w.type === 'deer') {
        ctx.fillStyle = '#8a5a34';
        ctx.beginPath();
        ctx.ellipse(x, y, 11, 7, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(x + (facingLeft ? -9 : 9), y - 7, 4.6, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#d8c9a8';
        ctx.lineWidth = 1.6;
        const hx = x + (facingLeft ? -9 : 9);
        ctx.beginPath();
        ctx.moveTo(hx, y - 11);
        ctx.lineTo(hx - 3, y - 17);
        ctx.moveTo(hx, y - 11);
        ctx.lineTo(hx + 3, y - 17);
        ctx.stroke();
        ctx.fillStyle = '#5f3d22';
        ctx.fillRect(x - 6, y + 5, 2.4, 5);
        ctx.fillRect(x + 4, y + 5, 2.4, 5);
      } else {
        // boar
        ctx.fillStyle = '#4a4038';
        ctx.beginPath();
        ctx.ellipse(x, y, 12, 8, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(x + (facingLeft ? -11 : 11), y - 2, 5.4, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#efe6d2';
        ctx.lineWidth = 1.8;
        const bx = x + (facingLeft ? -14 : 14);
        ctx.beginPath();
        ctx.moveTo(bx, y - 1);
        ctx.lineTo(bx + (facingLeft ? -4 : 4), y - 5);
        ctx.stroke();
      }
    }
  }

  /** The weapon slung in the bag: a shape of its own, behind the hero. */
  function drawBagWeapon(x, y, item, bob) {
    if (!item) return;
    ctx.save();
    ctx.translate(x, y + bob);
    if (item.shape === 'twin') {
      // two short blades crossed behind the shoulders
      ctx.strokeStyle = item.colour;
      ctx.lineWidth = 2.6;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(-13, -10);
      ctx.lineTo(10, 6);
      ctx.moveTo(13, -10);
      ctx.lineTo(-10, 6);
      ctx.stroke();
      ctx.fillStyle = '#3a2b1a';
      ctx.fillRect(-15, -12, 4, 4);
      ctx.fillRect(11, -12, 4, 4);
    } else if (item.shape === 'cleaver') {
      // a wide blade on the back, flat side out
      ctx.fillStyle = item.colour;
      ctx.beginPath();
      ctx.moveTo(-12, -12);
      ctx.lineTo(4, -16);
      ctx.lineTo(8, -2);
      ctx.lineTo(-8, 2);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#2c2118';
      ctx.fillRect(-14, -12, 4, 10);
    } else {
      // a dirk: short, angled at the hip
      ctx.strokeStyle = item.colour;
      ctx.lineWidth = 2.4;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(-9, 2);
      ctx.lineTo(7, -8);
      ctx.stroke();
      ctx.fillStyle = '#2c2118';
      ctx.fillRect(-12, 1, 4, 4);
    }
    ctx.restore();
  }

  /** The weapon in the hand: blades swing, guns point. */
  function drawHandWeapon(p, x, y, bob, item, angle) {
    const colour = (item && item.colour) || '#d9e2ee';
    const gun = item && item.kind === 'gun';
    ctx.save();
    ctx.translate(x, y + bob);
    ctx.rotate(angle);
    if (gun) {
      const len = item.shape === 'rifle' ? 26 : item.shape === 'shotgun' ? 20 : 13;
      ctx.fillStyle = '#2b3140';
      ctx.fillRect(7, -2, len, 4);
      ctx.fillStyle = colour;
      ctx.fillRect(7, -2, len, 1.6);
      ctx.fillStyle = '#2b3140';
      ctx.fillRect(9, 1, 4, 5);
    } else {
      const len = item && item.shape === 'blade' ? 15 : 12;
      ctx.fillStyle = colour;
      ctx.fillRect(11, -1.6, len, 3.2);
      ctx.beginPath();
      ctx.moveTo(11 + len, -2.4);
      ctx.lineTo(11 + len + 5, 0);
      ctx.lineTo(11 + len, 2.4);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#8a6a3a';
      ctx.fillRect(7, -3.2, 4, 6.4);
      ctx.fillRect(5, -4.4, 2.5, 8.8);
    }
    ctx.restore();
  }

  function drawPlayer(state, cam, now) {
    const p = state.player;
    const x = p.x - cam.x;
    const y = p.y - cam.y;
    const bob = Math.sin(p.walkPhase) * 1.6;
    const blink = p.invuln > 0 && Math.floor(now / 70) % 2 === 0;

    // Every slot has its own colour: shirt, pants and both weapons read apart
    // at a glance, which is the whole point of splitting the outfit.
    const shirt = equippedItem(state, 'shirt');
    const pants = equippedItem(state, 'pants');
    const bag = equippedItem(state, 'bag');
    const weapon = equippedItem(state, 'weapon');
    const shirtColour = p.hurtFlash > 0 ? '#ff8f8f' : (shirt && shirt.colour) || '#3c5b8c';
    const shirtTrim = shirt && shirt.colour ? '#ffffff' : '#527bb8';
    const pantsColour = (pants && pants.colour) || '#2c3f5e';

    drawShadow(x, y + 10, 12, 5, 0.32);
    ctx.save();
    if (blink) ctx.globalAlpha = 0.55;

    // dodge streak
    if (p.dodgeTimer > 0) {
      ctx.strokeStyle = 'rgba(160, 230, 255, 0.5)';
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.moveTo(x - p.dodgeDir.x * 26, y - p.dodgeDir.y * 26 + 4);
      ctx.lineTo(x, y + 4);
      ctx.stroke();
    }

    // the bag weapon rides on the back, behind everything else
    drawBagWeapon(x, y, bag, bob);

    // cape — the hero's colour is the only thing gender changes
    const capeColor = p.gender === 'f' ? '#e2557f' : '#3d6fb5';
    ctx.fillStyle = p.hurtFlash > 0 ? '#ff8f8f' : capeColor;
    ctx.beginPath();
    ctx.moveTo(x - 8, y - 6 + bob);
    ctx.quadraticCurveTo(x - 16 - p.facing.x * 6, y + 6 + bob, x - 4, y + 10 + bob);
    ctx.lineTo(x + 4, y + 10 + bob);
    ctx.quadraticCurveTo(x + 10, y + 2 + bob, x + 8, y - 6 + bob);
    ctx.closePath();
    ctx.fill();

    // legs: the pants are their own shape and their own colour
    ctx.fillStyle = pantsColour;
    ctx.fillRect(x - 6, y + 4 + bob, 4.6, 8);
    ctx.fillRect(x + 1.4, y + 4 + bob, 4.6, 8);
    ctx.fillStyle = '#20263a';
    ctx.fillRect(x - 7, y + 11 + bob, 6, 3);
    ctx.fillRect(x + 1, y + 11 + bob, 6, 3);

    // shirt
    ctx.fillStyle = shirtColour;
    ctx.beginPath();
    ctx.ellipse(x, y + bob, 9, 11, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = shirtTrim;
    ctx.beginPath();
    ctx.ellipse(x - 2, y - 3 + bob, 5, 6, 0, 0, Math.PI * 2);
    ctx.fill();

    // head + helmet
    ctx.fillStyle = '#e7c9a2';
    ctx.beginPath();
    ctx.arc(x, y - 12 + bob, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#c9d3e0';
    ctx.beginPath();
    ctx.arc(x, y - 14 + bob, 7.4, Math.PI, Math.PI * 2);
    ctx.fill();
    ctx.fillRect(x - 1, y - 16 + bob, 2, 6);
    // eyes
    ctx.fillStyle = '#22303f';
    ctx.fillRect(x - 3.4, y - 12 + bob, 2, 2);
    ctx.fillRect(x + 1.4, y - 12 + bob, 2, 2);

    // the weapon in the hand
    const swing = p.atkTimer > 0;
    const angle = swing
      ? p.attackAngle - PLAYER.attackArc / 2 + PLAYER.attackArc * (1 - p.atkTimer / PLAYER.attackActive)
      : Math.atan2(p.facing.y, p.facing.x);
    drawHandWeapon(p, x, y, bob, weapon, angle);

    if (swing) {
      const t = p.atkTimer / PLAYER.attackActive;
      ctx.strokeStyle = `rgba(190, 235, 255, ${0.55 * t})`;
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.arc(x, y + bob, PLAYER.attackRange - 6, p.attackAngle - PLAYER.attackArc / 2, p.attackAngle + PLAYER.attackArc / 2);
      ctx.stroke();
      ctx.strokeStyle = `rgba(255, 255, 255, ${0.5 * t})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(x, y + bob, PLAYER.attackRange - 6, p.attackAngle - PLAYER.attackArc / 2, p.attackAngle + PLAYER.attackArc / 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawMonster(monster, cam, now) {
    const x = monster.x - cam.x;
    const y = monster.y - cam.y;
    const flash = monster.flash > 0;
    const facing = monster.facing >= 0 ? 1 : -1;

    drawShadow(x, y + monster.r * 0.7, monster.r * 0.9, monster.r * 0.35, 0.3);
    ctx.save();
    if (monster.invuln > 0) ctx.globalAlpha = 0.45;

    switch (monster.type) {
      case 'slime': {
        const squash = 1 + Math.sin(now * 0.006 + monster.id) * 0.08;
        const r = monster.r;
        ctx.fillStyle = flash ? '#ffffff' : '#4fbf8a';
        ctx.beginPath();
        ctx.ellipse(x, y, r / squash, r * squash, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.35)';
        ctx.beginPath();
        ctx.ellipse(x - r * 0.3, y - r * 0.35, r * 0.28, r * 0.2, -0.4, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#12351f';
        ctx.beginPath();
        ctx.arc(x - 4, y - 1, 2.4, 0, Math.PI * 2);
        ctx.arc(x + 4, y - 1, 2.4, 0, Math.PI * 2);
        ctx.fill();
        break;
      }
      case 'wolf': {
        const r = monster.r;
        ctx.fillStyle = flash ? '#ffffff' : '#9aa3b3';
        ctx.beginPath();
        ctx.ellipse(x, y, r * 1.15, r * 0.75, 0, 0, Math.PI * 2);
        ctx.fill();
        // head
        ctx.beginPath();
        ctx.ellipse(x + facing * r * 0.95, y - r * 0.35, r * 0.6, r * 0.5, 0, 0, Math.PI * 2);
        ctx.fill();
        // ears
        ctx.beginPath();
        ctx.moveTo(x + facing * r * 0.7, y - r * 0.8);
        ctx.lineTo(x + facing * r * 0.9, y - r * 1.3);
        ctx.lineTo(x + facing * r * 1.15, y - r * 0.75);
        ctx.closePath();
        ctx.fill();
        // snout + eye
        ctx.fillStyle = '#6d7686';
        ctx.beginPath();
        ctx.ellipse(x + facing * r * 1.45, y - r * 0.3, r * 0.3, r * 0.22, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ffd166';
        ctx.beginPath();
        ctx.arc(x + facing * r * 1.0, y - r * 0.45, 1.8, 0, Math.PI * 2);
        ctx.fill();
        // legs
        ctx.strokeStyle = '#7f8797';
        ctx.lineWidth = 3;
        const step = Math.sin(now * 0.012 + monster.id) * 2;
        ctx.beginPath();
        ctx.moveTo(x - r * 0.5, y + r * 0.6);
        ctx.lineTo(x - r * 0.5 + step, y + r * 1.05);
        ctx.moveTo(x + r * 0.5, y + r * 0.6);
        ctx.lineTo(x + r * 0.5 - step, y + r * 1.05);
        ctx.stroke();
        break;
      }
      case 'skeleton': {
        const r = monster.r;
        ctx.strokeStyle = flash ? '#ffffff' : '#ded8c4';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.moveTo(x, y - r * 0.2);
        ctx.lineTo(x, y + r * 0.7);
        ctx.moveTo(x - r * 0.5, y);
        ctx.lineTo(x + r * 0.5, y);
        ctx.moveTo(x, y + r * 0.7);
        ctx.lineTo(x - r * 0.4, y + r * 1.2);
        ctx.moveTo(x, y + r * 0.7);
        ctx.lineTo(x + r * 0.4, y + r * 1.2);
        ctx.stroke();
        ctx.fillStyle = flash ? '#ffffff' : '#efe9d6';
        ctx.beginPath();
        ctx.arc(x, y - r * 0.55, r * 0.45, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#2a2a2a';
        ctx.beginPath();
        ctx.arc(x - 2.6, y - r * 0.6, 1.7, 0, Math.PI * 2);
        ctx.arc(x + 2.6, y - r * 0.6, 1.7, 0, Math.PI * 2);
        ctx.fill();
        // bow
        ctx.strokeStyle = '#a8763c';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(x + facing * r * 0.9, y, r * 0.85, -1.1, 1.1);
        ctx.stroke();
        break;
      }
      case 'golem': {
        const r = monster.r;
        const wind = monster.ai === 'wind';
        ctx.fillStyle = flash ? '#ffffff' : wind ? '#a5a9b8' : '#767d8d';
        ctx.beginPath();
        ctx.roundRect(x - r, y - r * 0.9, r * 2, r * 1.9, 6);
        ctx.fill();
        ctx.fillStyle = 'rgba(0,0,0,0.18)';
        ctx.fillRect(x - r * 0.5, y - r * 0.5, r * 0.5, r * 0.4);
        ctx.fillRect(x + r * 0.2, y + r * 0.1, r * 0.5, r * 0.4);
        // eyes
        const glow = wind ? 1 : 0.6;
        ctx.fillStyle = `rgba(255, 170, 90, ${glow})`;
        ctx.beginPath();
        ctx.arc(x - 6, y - r * 0.5, 2.6, 0, Math.PI * 2);
        ctx.arc(x + 6, y - r * 0.5, 2.6, 0, Math.PI * 2);
        ctx.fill();
        if (wind) {
          ctx.strokeStyle = `rgba(255, 140, 70, ${0.35 + 0.3 * Math.sin(now * 0.02)})`;
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.arc(x, y, 82, 0, Math.PI * 2);
          ctx.stroke();
        }
        break;
      }
      case 'wraith': {
        const r = monster.r;
        const float = Math.sin(now * 0.004 + monster.id) * 3;
        const grad = ctx.createLinearGradient(x, y - r, x, y + r);
        grad.addColorStop(0, flash ? '#ffffff' : 'rgba(196, 167, 255, 0.95)');
        grad.addColorStop(1, 'rgba(90, 60, 140, 0.35)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.moveTo(x, y - r * 1.2 + float);
        ctx.quadraticCurveTo(x + r, y - r * 0.4 + float, x + r * 0.7, y + r * 0.6 + float);
        ctx.quadraticCurveTo(x + r * 0.3, y + r * 1.1 + float, x, y + r * 0.7 + float);
        ctx.quadraticCurveTo(x - r * 0.3, y + r * 1.1 + float, x - r * 0.7, y + r * 0.6 + float);
        ctx.quadraticCurveTo(x - r, y - r * 0.4 + float, x, y - r * 1.2 + float);
        ctx.fill();
        ctx.fillStyle = '#1b1230';
        ctx.beginPath();
        ctx.ellipse(x - 3.5, y - r * 0.35 + float, 2.2, 3, 0, 0, Math.PI * 2);
        ctx.ellipse(x + 3.5, y - r * 0.35 + float, 2.2, 3, 0, 0, Math.PI * 2);
        ctx.fill();
        break;
      }
      case 'warden': {
        const r = monster.r;
        const pulse = 0.5 + 0.5 * Math.sin(now * 0.005);
        // fire aura
        const aura = ctx.createRadialGradient(x, y, r * 0.4, x, y, r * 2.2);
        aura.addColorStop(0, `rgba(255, 120, 50, ${0.35 + pulse * 0.2})`);
        aura.addColorStop(1, 'rgba(255, 90, 30, 0)');
        ctx.fillStyle = aura;
        ctx.beginPath();
        ctx.arc(x, y, r * 2.2, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = flash ? '#ffffff' : '#3b2018';
        ctx.beginPath();
        ctx.roundRect(x - r, y - r * 0.9, r * 2, r * 1.9, 10);
        ctx.fill();

        // ember cracks
        ctx.strokeStyle = `rgba(255, 140, 60, ${0.6 + pulse * 0.4})`;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(x - r * 0.6, y - r * 0.6);
        ctx.lineTo(x - r * 0.2, y);
        ctx.lineTo(x - r * 0.5, y + r * 0.5);
        ctx.moveTo(x + r * 0.5, y - r * 0.4);
        ctx.lineTo(x + r * 0.2, y + r * 0.2);
        ctx.lineTo(x + r * 0.6, y + r * 0.7);
        ctx.stroke();

        // horns
        ctx.fillStyle = '#2a1512';
        ctx.beginPath();
        ctx.moveTo(x - r * 0.8, y - r * 0.9);
        ctx.lineTo(x - r * 1.15, y - r * 1.6);
        ctx.lineTo(x - r * 0.45, y - r * 1.05);
        ctx.closePath();
        ctx.moveTo(x + r * 0.8, y - r * 0.9);
        ctx.lineTo(x + r * 1.15, y - r * 1.6);
        ctx.lineTo(x + r * 0.45, y - r * 1.05);
        ctx.closePath();
        ctx.fill();

        // eyes
        ctx.fillStyle = `rgba(255, 210, 120, ${0.7 + pulse * 0.3})`;
        ctx.beginPath();
        ctx.arc(x - 9, y - r * 0.45, 4, 0, Math.PI * 2);
        ctx.arc(x + 9, y - r * 0.45, 4, 0, Math.PI * 2);
        ctx.fill();

        if (monster.ai === 'wind' || monster.ai === 'burst') {
          ctx.strokeStyle = 'rgba(255, 120, 60, 0.5)';
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.arc(x, y, r + 26, 0, Math.PI * 2);
          ctx.stroke();
        }
        break;
      }
      default:
        break;
    }
    ctx.restore();

    // health bar when hurt
    if (monster.hp < monster.maxHp && monster.type !== 'warden') {
      const w = Math.max(24, monster.r * 2.2);
      const hp = Math.max(0, monster.hp / monster.maxHp);
      ctx.fillStyle = 'rgba(0,0,0,0.55)';
      ctx.fillRect(x - w / 2, y - monster.r - 14, w, 4);
      ctx.fillStyle = hp > 0.5 ? '#7ee08a' : hp > 0.25 ? '#ffd166' : '#ff7b7b';
      ctx.fillRect(x - w / 2, y - monster.r - 14, w * hp, 4);
    }
  }

  function drawProjectiles(state, cam) {
    for (const shot of state.projectiles) {
      const x = shot.x - cam.x;
      const y = shot.y - cam.y;
      if (shot.kind === 'ember') {
        const g = ctx.createRadialGradient(x, y, 0, x, y, shot.r * 3);
        g.addColorStop(0, 'rgba(255, 220, 150, 0.95)');
        g.addColorStop(0.5, 'rgba(255, 130, 60, 0.6)');
        g.addColorStop(1, 'rgba(255, 90, 30, 0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(x, y, shot.r * 3, 0, Math.PI * 2);
        ctx.fill();
      } else if (shot.kind === 'bullet') {
        // a bullet is a short hot streak with a glow behind it
        const a = Math.atan2(shot.vy, shot.vx);
        const speed = Math.hypot(shot.vx, shot.vy) || 1;
        const tail = 6 + Math.min(18, speed * 0.02);

        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(a);

        const glow = ctx.createLinearGradient(-tail, 0, 6, 0);
        glow.addColorStop(0, 'rgba(255, 170, 90, 0)');
        glow.addColorStop(0.6, 'rgba(255, 190, 110, 0.45)');
        glow.addColorStop(1, 'rgba(255, 235, 180, 0.9)');
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.ellipse(-tail / 2, 0, tail / 2 + 3, 3.2, 0, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#fff4d0';
        ctx.beginPath();
        ctx.arc(4, 0, 2.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      } else {
        const a = Math.atan2(shot.vy, shot.vx);
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(a);
        ctx.fillStyle = '#e8dcc0';
        ctx.fillRect(-10, -1.5, 18, 3);
        ctx.fillStyle = '#cfc2a2';
        ctx.beginPath();
        ctx.moveTo(8, -3.5);
        ctx.lineTo(14, 0);
        ctx.lineTo(8, 3.5);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
    }
  }

  function drawDrops(state, cam, now) {
    for (const drop of state.drops) {
      const x = drop.x - cam.x;
      const y = drop.y - cam.y + Math.sin(now * 0.005 + drop.x) * 2;
      if (drop.type === 'gold') {
        ctx.fillStyle = 'rgba(255, 214, 102, 0.22)';
        ctx.beginPath();
        ctx.arc(x, y, 11, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ffd666';
        ctx.beginPath();
        ctx.ellipse(x, y, 4.5, 5.5, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#b8860b';
        ctx.beginPath();
        ctx.ellipse(x, y, 2, 3, 0, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillStyle = 'rgba(140, 255, 170, 0.22)';
        ctx.beginPath();
        ctx.arc(x, y, 11, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#d8f0e0';
        ctx.fillRect(x - 3, y - 8, 6, 4);
        ctx.fillStyle = '#4ad07a';
        ctx.beginPath();
        ctx.arc(x, y + 2, 5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  function drawFloats(state, cam) {
    for (const f of state.floats) {
      const t = f.t / f.life;
      ctx.globalAlpha = 1 - t * t;
      ctx.fillStyle = f.color;
      ctx.font = `700 ${f.size}px ui-sans-serif, system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText(f.text, f.x - cam.x, f.y - cam.y - t * 26);
      ctx.globalAlpha = 1;
    }
    ctx.textAlign = 'left';
  }

  /* -------------------------------------------------------------- overlays */

  function drawVignette(state) {
    const g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.max(W, H) * 0.78);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, 'rgba(2, 4, 10, 0.72)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    if (state.player.hurtFlash > 0) {
      ctx.fillStyle = `rgba(190, 30, 30, ${0.18 * (state.player.hurtFlash / 0.3)})`;
      ctx.fillRect(0, 0, W, H);
    }
  }

  function drawMinimap(state) {
    if (!minimap) return;

    // A small square window around the hero, not the whole world: eight tiles
    // across. The map is only read where the player actually is, and the panel
    // stays out of the way on a phone.
    const portrait = H > W;
    const size = W < 700 ? (portrait ? 104 : 132) : 168;
    const pad = W < 700 ? 8 : 14;
    const x = W - size - pad;
    const y = pad;

    const span = 8;
    const px = state.player.x / TILE;
    const py = state.player.y / TILE;
    const sx = Math.max(0, Math.min(MAP_W - span, px - span / 2));
    const sy = Math.max(0, Math.min(MAP_H - span, py - span / 2));

    ctx.save();
    ctx.fillStyle = 'rgba(6, 10, 18, 0.8)';
    ctx.fillRect(x - 3, y - 3, size + 6, size + 6);
    ctx.strokeStyle = 'rgba(150, 180, 230, 0.25)';
    ctx.lineWidth = 1;
    ctx.strokeRect(x - 3.5, y - 3.5, size + 7, size + 7);

    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(minimap, sx, sy, span, span, x, y, size, size);

    const toPanel = (tx, ty) => ({
      x: x + ((tx - sx) / span) * size,
      y: y + ((ty - sy) / span) * size,
    });

    // chests inside the window
    for (const chest of state.world.chests) {
      if (chest.opened) continue;
      const cx = chest.x / TILE;
      const cy = chest.y / TILE;
      if (cx < sx || cx > sx + span || cy < sy || cy > sy + span) continue;
      const spot = toPanel(cx, cy);
      ctx.fillStyle = '#ffd666';
      ctx.fillRect(spot.x - 1.5, spot.y - 1.5, 3, 3);
    }

    // enemies in the window: red dots, so a hunt is never a blind walk
    for (const monster of state.monsters) {
      if (monster.dead) continue;
      const mx = monster.x / TILE;
      const my = monster.y / TILE;
      if (mx < sx || mx > sx + span || my < sy || my > sy + span) continue;
      const spot = toPanel(mx, my);
      ctx.fillStyle = monster.type === 'warden' ? '#ff5a5a' : 'rgba(255, 110, 110, 0.85)';
      ctx.beginPath();
      ctx.arc(spot.x, spot.y, monster.type === 'warden' ? 3.2 : 2.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // the hero, with a soft ring so the eye finds them at a glance
    const hero = toPanel(px, py);
    ctx.fillStyle = 'rgba(143, 227, 255, 0.25)';
    ctx.beginPath();
    ctx.arc(hero.x, hero.y, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#8fe3ff';
    ctx.beginPath();
    ctx.arc(hero.x, hero.y, 3, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  /* ----------------------------------------------------------------- frame */


  /* The base camp: tent above, bedroll left, chest right, and the fire in the
     middle whose light is the safe ring. Drawn under the actors so the hero and
     the companion stand in front of it. */
  function drawCamp(state, cam, now) {
    if (!state.campX && !state.campY) return;
    const x = state.campX - cam.x;
    const y = state.campY - cam.y;
    if (x < -320 || x > W + 320 || y < -320 || y > H + 320) return;

    const flicker = 0.92 + Math.sin(now / 140) * 0.05 + Math.sin(now / 61) * 0.03;
    const night = state.night !== false;

    // the light pool: wider and warmer at night
    const radius = (night ? 230 : 150) * flicker;
    const pool = ctx.createRadialGradient(x, y, 10, x, y, radius);
    pool.addColorStop(0, `rgba(255, 200, 130, ${night ? 0.30 : 0.14})`);
    pool.addColorStop(0.55, `rgba(255, 170, 90, ${night ? 0.13 : 0.06})`);
    pool.addColorStop(1, 'rgba(255, 150, 70, 0)');
    ctx.fillStyle = pool;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();

    if (night) {
      ctx.strokeStyle = 'rgba(255, 190, 120, 0.20)';
      ctx.setLineDash([8, 10]);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // tent, seen from the side: a ridge sloping away, a lit opening, guy ropes
    ctx.save();
    ctx.translate(x, y - 118);
    drawShadow(0, 30, 86, 18, 0.34);
    // the far panel, darker
    ctx.fillStyle = '#2c4258';
    ctx.beginPath();
    ctx.moveTo(0, -46); ctx.lineTo(74, 26); ctx.lineTo(-10, 26); ctx.closePath(); ctx.fill();
    // the near panel
    ctx.fillStyle = '#3f5f80';
    ctx.beginPath();
    ctx.moveTo(0, -46); ctx.lineTo(-10, 26); ctx.lineTo(-86, 26); ctx.closePath(); ctx.fill();
    // the opening, facing the fire
    ctx.fillStyle = '#0f1a26';
    ctx.beginPath();
    ctx.moveTo(18, -18); ctx.lineTo(46, 26); ctx.lineTo(-4, 26); ctx.closePath(); ctx.fill();
    // ridge pole and flag
    ctx.strokeStyle = '#9db2c9';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(0, -46); ctx.lineTo(0, -72); ctx.stroke();
    ctx.fillStyle = '#ffb46b';
    ctx.beginPath(); ctx.moveTo(0, -72); ctx.lineTo(26, -62); ctx.lineTo(0, -52); ctx.closePath(); ctx.fill();
    // guy ropes to the ground
    ctx.strokeStyle = 'rgba(157,178,201,0.45)';
    ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.moveTo(-86, 26); ctx.lineTo(-108, 38); ctx.moveTo(74, 26); ctx.lineTo(96, 38); ctx.stroke();
    ctx.restore();

    // bedroll, west
    ctx.save();
    ctx.translate(x - 150, y - 46);
    drawShadow(0, 9, 30, 8, 0.28);
    ctx.fillStyle = '#5a4433';
    ctx.beginPath(); ctx.roundRect(-30, -12, 60, 24, 8); ctx.fill();
    ctx.fillStyle = '#7a5c44';
    ctx.beginPath(); ctx.roundRect(-30, -12, 60, 8, 4); ctx.fill();
    ctx.fillStyle = 'rgba(217,199,168,0.9)';
    ctx.beginPath(); ctx.roundRect(-25, -9, 16, 18, 6); ctx.fill();
    ctx.restore();

    // chest, east - about 40% of the hero's height
    ctx.save();
    ctx.translate(x + 170, y - 40);
    drawShadow(0, 10, 18, 5, 0.3);
    ctx.fillStyle = '#5a3f2a';
    ctx.beginPath(); ctx.roundRect(-16, -9, 32, 18, 3); ctx.fill();
    ctx.fillStyle = '#77543a';
    ctx.beginPath(); ctx.roundRect(-16, -9, 32, 6, 3); ctx.fill();
    ctx.fillStyle = '#ffc46b';
    ctx.beginPath(); ctx.roundRect(-3, -1, 6, 8, 1.5); ctx.fill();
    ctx.restore();

    // the fire itself
    ctx.save();
    ctx.translate(x, y);
    drawShadow(0, 26, 46, 14, 0.35);
    ctx.strokeStyle = '#4a3222';
    ctx.lineWidth = 10;
    ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(-26, -12); ctx.lineTo(26, 12); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(-26, 12); ctx.lineTo(26, -12); ctx.stroke();
    ctx.strokeStyle = '#3d2a1d';
    ctx.beginPath(); ctx.moveTo(-8, -28); ctx.lineTo(8, 26); ctx.stroke();

    const h = 46 * flicker;
    const flame = ctx.createLinearGradient(0, 10, 0, -h);
    flame.addColorStop(0, '#ff6b2c');
    flame.addColorStop(0.55, '#ffa63d');
    flame.addColorStop(1, '#ffe08a');
    ctx.fillStyle = flame;
    ctx.beginPath();
    ctx.moveTo(0, -h);
    ctx.quadraticCurveTo(20, -h * 0.45, 18, -6);
    ctx.quadraticCurveTo(0, 10, -18, -6);
    ctx.quadraticCurveTo(-20, -h * 0.45, 0, -h);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,246,214,0.95)';
    ctx.beginPath();
    ctx.ellipse(0, -12, 7, 13 * flicker, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function draw(state, cam, now) {
    buildMinimap(state.world);
    ctx.fillStyle = '#070b12';
    ctx.fillRect(0, 0, W, H);

    drawTiles(state, cam, now);
    drawCamp(state, cam, now);

    const playerY = state.player.y;
    for (const prop of state.world.decor) {
      if (prop.x < cam.x - 80 || prop.x > cam.x + W + 80) continue;
      if (prop.y < cam.y - 120 || prop.y > cam.y + H + 80) continue;
      if (prop.y < playerY) drawProp(prop, cam, now);
    }

    drawDrops(state, cam, now);

    const actors = [...state.monsters.filter((m) => !m.dead), { kind: 'player', y: state.player.y }];
    actors.sort((a, b) => a.y - b.y);
    drawWildlife(state, cam, now);
    drawPet(state, cam, now);

    for (const actor of actors) {
      if (actor.kind === 'player') drawPlayer(state, cam, now);
      else drawMonster(actor, cam, now);
    }

    for (const prop of state.world.decor) {
      if (prop.x < cam.x - 80 || prop.x > cam.x + W + 80) continue;
      if (prop.y < cam.y - 120 || prop.y > cam.y + H + 80) continue;
      if (prop.y >= playerY) drawProp(prop, cam, now);
    }

    drawProjectiles(state, cam);
    drawFloats(state, cam);
    drawVignette(state);
    drawMinimap(state);
  }

  return { resize, draw, get size() { return { W, H }; } };
}
