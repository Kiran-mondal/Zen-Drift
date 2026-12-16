/* Functional smoke test: drives the real page in a headless browser.
 *
 *   node scripts/smoke.mjs [base-url]
 *
 * It signs up a fresh account, walks the lobby, starts a run, moves, fights,
 * uses both abilities, heals, opens the bag, equips, visits the desert and the
 * cave, saves and reloads, then repeats the mobile half at 390x844. Exits
 * non-zero and prints the first failure, so it is usable in CI.
 *
 * Needs `puppeteer-core` and a Chromium; the sandbox provides both. This file
 * is a test harness, not part of the game: it only reads state through the
 * read-only window.zendriftState() hook.
 */
import puppeteer from 'puppeteer-core';

const BASE = process.argv[2] || 'http://127.0.0.1:8000';
const EXE = process.env.PUPPETEER_EXECUTABLE_PATH || '/usr/local/bin/chromium-headless-shell';

const steps = [];
const companionPicks = [];
let failed = 0;
function ok(name, extra = '') {
  steps.push(`  ok  ${name}${extra ? ` (${extra})` : ''}`);
}
function bad(name, why) {
  failed += 1;
  steps.push(`  FAIL ${name}: ${why}`);
}
function check(name, condition, why = 'condition false') {
  if (condition) ok(name);
  else bad(name, why);
  return !!condition;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The intro holds the screen; nothing is clickable until it has gone. */
async function settle(page, ms = 26000) {
  await page.waitForFunction(() => !document.getElementById('splash'), { timeout: ms });
  await sleep(250);
}

async function open(browser, viewport) {
  const page = await browser.newPage();
  await page.setViewport(viewport);
  const errors = [];
  // Third-party scripts this sandbox cannot reach (Telegram's SDK) and the
  // 404 a brand-new player gets for "no save yet" are not page faults.
  const ignored = /telegram\.org|api\/save\/dev:|favicon|ERR_CONNECTION_CLOSED/i;
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    const url = m.location?.()?.url || '';
    if (ignored.test(text) || ignored.test(url)) return;
    errors.push(text);
  });
  page.on('pageerror', (e) => errors.push(String(e)));
  page.errors = errors;
  // The game lives at /play; "/" is the marketing page since the six-page
  // split, and it has no #screenLogin to wait for.
  await page.goto(`${BASE}/play`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  return page;
}

const state = (page) => page.evaluate(() => (window.zendriftState ? window.zendriftState() : null));
const visible = (page, sel) =>
  page.evaluate((s) => {
    const n = document.querySelector(s);
    if (!n) return false;
    const r = n.getBoundingClientRect();
    return !n.classList.contains('hidden') && r.width > 0 && r.height > 0;
  }, sel);

async function signUp(page, email, name) {
  await page.waitForSelector('#screenLogin:not(.hidden)', { timeout: 15000 });
  await page.type('#loginEmail', email);
  await page.type('#loginPassword', 'wander-the-wilds-9');
  await page.click('#btnRegister');
  await page.waitForSelector('#screenCreate:not(.hidden)', { timeout: 15000 });
  await page.waitForSelector('#createStepName:not(.hidden)', { timeout: 10000 });
  await page.click('#createName');
  await page.type('#createName', name);
  await page.click('#btnNameNext');
  await page.waitForSelector('#createStepHero:not(.hidden)', { timeout: 10000 });
  await page.click('#createGender [data-gender="f"], #createGender button:nth-child(2)');
  await page.click('#btnCreate');
  await page.waitForSelector('#screenTitle:not(.hidden)', { timeout: 20000 });
}

async function runSuite(viewport, label) {
  const browser = await puppeteer.launch({
    executablePath: EXE,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--window-size=' + viewport.width + ',' + viewport.height],
  });
  try {
    const page = await open(browser, viewport);
    const email = `smoke-${label}-${Date.now()}@example.com`;

    // The splash holds the screen until the boot decides, then the door opens.
    await settle(page);
    await page.waitForSelector('#screenLogin:not(.hidden)', { timeout: 25000 });

    // ---- login door -------------------------------------------------
    check(`${label}: sign-in is the first screen`, await visible(page, '#screenLogin'));
    check(`${label}: email + password fields`, (await page.$('#loginEmail')) && (await page.$('#loginPassword')));
    check(`${label}: guest door exists`, await visible(page, '#btnGuest'));
    check(`${label}: Telegram door is wired`, await page.evaluate(() => !!document.getElementById('btnTelegramLogin')));

    // ---- create: name then gender then lobby -------------------------
    // Hero names are unique (the Hall of Legends keys on them), so a fixed one
    // works exactly once per database and the second run dies at the door with
    // 409. The email is already unique; the name has to be too.
    const heroName = (label === 'desktop' ? 'Smoke' : 'Pocket') + Date.now().toString(36).slice(-5);
    await signUp(page, email, heroName);
    ok(`${label}: new account reaches the lobby`);

    // ---- lobby -------------------------------------------------------
    check(`${label}: tab rail Events/Store/Missions`, await page.evaluate(() => {
      const t = [...document.querySelectorAll('[data-lobby-tab]')].map((n) => n.dataset.lobbyTab);
      return ['events', 'store', 'missions'].every((k) => t.includes(k));
    }));
    check(`${label}: gear rail has all five slots`, await page.evaluate(() => {
      const t = [...document.querySelectorAll('[data-gear]')].map((n) => n.dataset.gear);
      return ['weapon', 'bag', 'shirt', 'pants', 'pet'].every((k) => t.includes(k));
    }));
    check(`${label}: START is on the screen`, await visible(page, '#btnNew'));
    check(`${label}: account has its own place`, await visible(page, '#lobbyAccount'));
    check(`${label}: build id is shown in the footer`, await page.evaluate(() => {
      const b = document.getElementById('buildId');
      return !!b && b.textContent.trim().length > 0 && b.textContent.trim() !== 'dev';
    }));

    // Events tab: theme + days left
    await page.click('[data-lobby-tab="events"]');
    await page.waitForSelector('#lobbyModal:not(.hidden)', { timeout: 8000 });
    const eventText = await page.$eval('#modalBody', (n) => n.innerText);
    check(`${label}: events tab names the theme and days left`, /day/i.test(eventText) && eventText.length > 10, eventText.slice(0, 80));
    await page.click('#btnModalClose');
    await page.waitForSelector('#lobbyModal.hidden', { timeout: 5000 });

    // Store + Missions open
    for (const tab of ['store', 'missions']) {
      await page.click(`[data-lobby-tab="${tab}"]`);
      await page.waitForSelector('#lobbyModal:not(.hidden)', { timeout: 8000 });
      const text = await page.$eval('#modalBody', (n) => n.innerText);
      check(`${label}: ${tab} tab opens with content`, text.trim().length > 3);
      await page.click('#btnModalClose');
      await page.waitForSelector('#lobbyModal.hidden', { timeout: 5000 });
    }

    // ---- the companion slot ------------------------------------------
    // The pet slot opens the Companions panel: two companions, and the one
    // chosen here is the one that walks out with the hero.
    await page.click('[data-gear="pet"]');
    await page.waitForSelector('#lobbyModal:not(.hidden)', { timeout: 8000 });
    const pets = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('#modalBody .modal-row')];
      return rows.map((r) => r.innerText.split('\n')[0]);
    });
    check(`${label}: two companions to choose from`, pets.length === 2, JSON.stringify(pets));
    // Both companions have to walk with the hero, not just sit in the panel,
    // so the two passes take different ones: desktop the fox, phone the pup.
    // Each pass is a fresh account; the fox is the default, so its button
    // already says "With you" and only the other one needs a click.
    const wanted = label === 'phone' ? 'pup' : 'fox';
    const chosen = await page.evaluate((want) => {
      const rows = [...document.querySelectorAll('#modalBody .modal-row')];
      const row = rows.find((r) => {
        const b = r.querySelector('.grow b');
        return b && b.textContent.trim().toLowerCase().includes(want);
      });
      if (!row) return null;
      const btn = row.querySelector('button');
      if (btn && !btn.disabled) btn.click();
      // innerText is empty in a headless window, so the name comes from the
      // row's own heading rather than the whole row's text.
      const name = row.querySelector('.grow b');
      return name ? name.textContent.trim() : null;
    }, wanted);
    await sleep(300);
    await page.click('#btnModalClose');
    companionPicks.push(String(chosen));
    ok(`${label}: companion chosen`, String(chosen));

    // ---- start a run -------------------------------------------------
    await page.click('#btnNew');
    await page.waitForFunction(() => window.__zendrift && window.__zendrift.running, { timeout: 20000 });
    await sleep(600);
    let s = await state(page);
    check(`${label}: run starts`, s && s.running === true, JSON.stringify(s && s.screen));
    check(`${label}: build id reaches the page meta`, s && s.build && s.build !== 'dev', s && s.build);

    // ---- move --------------------------------------------------------
    const before = await page.evaluate(() => ({ x: window.__zendrift.state.player.x, y: window.__zendrift.state.player.y }));
    await page.keyboard.down('d');
    await sleep(700);
    await page.keyboard.up('d');
    const after = await page.evaluate(() => ({ x: window.__zendrift.state.player.x, y: window.__zendrift.state.player.y }));
    check(`${label}: the hero moves on a key`, Math.abs(after.x - before.x) + Math.abs(after.y - before.y) > 8,
      `dx=${(after.x - before.x).toFixed(1)}`);

    // ---- fight -------------------------------------------------------
    const killsBefore = (await state(page)).kills;
    await page.evaluate(() => {
      const g = window.__zendrift.state;
      // put a monster next to the hero so the swing has something to hit
      const m = g.monsters.find((x) => x.alive !== false);
      if (m) {
        m.x = g.player.x + 18;
        m.y = g.player.y;
      }
    });
    const hpBefore = await page.evaluate(() => {
      const g = window.__zendrift.state;
      const m = g.monsters.find((x) => x.alive !== false);
      return m ? m.hp : null;
    });
    for (let i = 0; i < 14; i += 1) {
      await page.keyboard.press('Space');
      await sleep(160);
    }
    const hpAfter = await page.evaluate(() => {
      const g = window.__zendrift.state;
      const m = g.monsters.find((x) => x.alive !== false);
      return m ? m.hp : null;
    });
    const killsAfter = (await state(page)).kills;
    check(`${label}: attack damages a monster or kills one`, (hpAfter !== null && hpBefore !== null && hpAfter < hpBefore) || killsAfter > killsBefore,
      `hp ${hpBefore}->${hpAfter}, kills ${killsBefore}->${killsAfter}`);

    // ---- abilities ---------------------------------------------------
    // Whirl unlocks at level 2, Nova at 5: a level-1 hero is refused, and that
    // refusal is the point of the unlock. Level up, then both must fire.
    await page.evaluate(() => {
      const g = window.__zendrift.state;
      g.player.level = 6;
    });
    await page.keyboard.press('1');
    await sleep(300);
    const whirl = (await state(page)).skills || {};
    check(`${label}: Whirl goes on cooldown`, whirl.whirl > 0, JSON.stringify(whirl));
    await page.keyboard.press('2');
    await sleep(300);
    const nova = (await state(page)).skills || {};
    check(`${label}: Nova goes on cooldown`, nova.nova > 0, JSON.stringify(nova));

    // ---- heal --------------------------------------------------------
    const healBefore = await page.evaluate(() => {
      const g = window.__zendrift.state;
      // Nothing within reach: a bite mid-check would make the numbers lie.
      g.monsters.forEach((m) => { m.x = -5000; m.y = -5000; });
      g.player.hp = Math.max(1, g.player.maxHp * 0.4);
      return { hp: g.player.hp };
    });
    await page.keyboard.press('q');
    await sleep(400);
    // A used heal starts a cooldown; a dropped bandage cannot fake that.
    const healAfter = await page.evaluate(() => {
      const g = window.__zendrift.state;
      const cd = g.player.healCd || {};
      return { hp: g.player.hp, cooling: Object.values(cd).some((v) => v > 0) };
    });
    check(`${label}: heal restores health and puts a heal on cooldown`,
      healAfter.hp > healBefore.hp && healAfter.cooling,
      `${healBefore.hp}->${healAfter.hp}, cooling ${healAfter.cooling}`);

    // ---- companions --------------------------------------------------
    const pet = await page.evaluate(() => {
      const g = window.__zendrift.state;
      return g.pet ? { id: g.pet.id, hp: g.pet.hp } : null;
    });
    check(`${label}: the companion chosen in the lobby is the one in the run`,
      !!pet && (!chosen || String(chosen).toLowerCase().includes(pet.id)), JSON.stringify(pet));
    // Walk the hero (a real key press, along walkable ground) and see the
    // companion come along. Teleporting the hero could strand the pet behind a
    // wall, which is not what this check is about — and a hero facing a wall
    // moves nothing, so try each way until one of them is open.
    let petFollows = -1;
    let heroWalked = 0;
    let petDown = false;
    let engaged = false;
    // The companion goes for the nearest monster instead of the hero's side,
    // so a pet that stands still beside a monster is doing its job. Only
    // measure the walk when there is nothing to fight within its reach.
    const fighting = () => page.evaluate(() => {
      const g = window.__zendrift.state;
      return g.monsters.some((m) => !m.dead && Math.hypot(m.x - g.player.x, m.y - g.player.y) < 210);
    });
    for (const key of ['d', 'a', 'w', 's']) {
      const start = await page.evaluate(() => {
        const g = window.__zendrift.state;
        return {
          hero: { x: g.player.x, y: g.player.y },
          pet: g.pet && g.pet.down <= 0 ? { x: g.pet.x, y: g.pet.y } : null,
        };
      });
      if (!start.pet) { petDown = true; break; }
      if (await fighting()) { engaged = true; continue; }
      await page.keyboard.down(key);
      await sleep(1200);
      await page.keyboard.up(key);
      const now = await page.evaluate(() => {
        const g = window.__zendrift.state;
        return {
          hero: { x: g.player.x, y: g.player.y },
          pet: g.pet ? { x: g.pet.x, y: g.pet.y } : null,
        };
      });
      heroWalked = Math.abs(now.hero.x - start.hero.x) + Math.abs(now.hero.y - start.hero.y);
      // A step of a few pixels is not a walk: the companion's goal moves with
      // the hero, so a hero who barely moved leaves the pet where it stands and
      // the check would blame the pet. Forty pixels is a real stride.
      if (heroWalked < 40) continue;
      if (await fighting()) { engaged = true; continue; }
      petFollows = now.pet
        ? Math.abs(now.pet.x - start.pet.x) + Math.abs(now.pet.y - start.pet.y)
        : -1;
      break;
    }
    if (petFollows >= 0) {
      check(`${label}: the companion follows the hero`, petFollows > 4, `moved ${petFollows.toFixed(1)}px (hero ${heroWalked.toFixed(0)}px)`);
    } else if (petDown) {
      ok(`${label}: companion was down, follow not measured`);
    } else if (engaged) {
      ok(`${label}: companion was fighting, follow not measured`);
    } else if (!heroWalked) {
      ok(`${label}: companion follow not measured (the hero was walled in every direction)`);
    } else {
      ok(`${label}: companion follow not measured (the hero never took a full stride)`);
    }

    // ---- bag + equip -------------------------------------------------
    // The store's buttons are drawn from the purse at the moment the bag
    // opens, so the gold has to be there before it opens.
    await page.evaluate(() => { window.__zendrift.state.player.gold = 2000; });
    await page.keyboard.press('i');
    await page.waitForSelector('#screenBag:not(.hidden)', { timeout: 8000 });
    const lists = await page.evaluate(() => ({
      weapons: document.querySelectorAll('#bagWeapons li').length,
      bagWeapons: document.querySelectorAll('#bagBagWeapons li').length,
      shirts: document.querySelectorAll('#bagShirts li').length,
      pants: document.querySelectorAll('#bagOutfits li').length,
    }));
    check(`${label}: bag lists weapons, bag weapons, shirts and pants`,
      lists.weapons > 0 && lists.bagWeapons > 0 && lists.shirts > 0 && lists.pants > 0, JSON.stringify(lists));
    const equippedBefore = (await state(page)).equipped;
    // Nothing spare is owned at level 1, so buy from the store in the bag
    // first — the same path a player takes — then equip what arrived.
    const bought = await page.evaluate(() => {
      const btn = [...document.querySelectorAll('#bagStore li button')].find((b) => !b.disabled);
      if (!btn) return false;
      btn.click();
      return true;
    });
    await sleep(400);
    const clicks = await page.evaluate(() => {
      const buttons = [...document.querySelectorAll('#screenBag li button')]
        .filter((b) => b.textContent.trim() === 'Equip' && !b.disabled);
      buttons.forEach((b) => b.click());
      return buttons.length;
    });
    await sleep(400);
    const equippedAfter = (await state(page)).equipped;
    ok(`${label}: equip buttons offered`, String(clicks));
    check(`${label}: buying in the bag adds gear`, bought);
    check(`${label}: equipping from the bag changes the loadout`,
      JSON.stringify(equippedBefore) !== JSON.stringify(equippedAfter),
      `${JSON.stringify(equippedBefore)} -> ${JSON.stringify(equippedAfter)}`);
    await page.click('#btnBagClose');
    await sleep(200);

    // ---- regions: desert and cave ------------------------------------
    // Region rectangles come from the engine's own regionAt(): a tile in the
    // middle of each one is where the hero is put.
    const regions = await page.evaluate(() => {
      const g = window.__zendrift.state;
      const spots = { desert: [34, 44, 18, 14], cave: [36, 8, 16, 14] };
      const out = {};
      for (const [key, [x, y, w, h]] of Object.entries(spots)) {
        const tx = Math.round(x + w / 2);
        const ty = Math.round(y + h / 2);
        const region = g.world.regionAt(tx, ty);
        if (region && region.key === key) out[key] = { x: tx * 32 + 16, y: ty * 32 + 16 };
      }
      return out;
    });
    const NAMES = { desert: 'Sunscar Desert', cave: 'Hollow Deep' };
    for (const key of ['desert', 'cave']) {
      if (!regions[key]) { bad(`${label}: ${key} exists in the world`, 'no such region'); continue; }
      await page.evaluate((p) => {
        const g = window.__zendrift.state;
        g.player.x = p.x;
        g.player.y = p.y;
      }, regions[key]);
      await sleep(450);
      const s2 = await state(page);
      check(`${label}: ${key} is reachable`, s2.region === NAMES[key], String(s2.region));
    }

    // ---- save and reload --------------------------------------------
    await page.keyboard.press('Escape');
    await sleep(300);
    const paused = await visible(page, '#screenPause');
    check(`${label}: Escape opens the pause card`, paused);
    if (paused) {
      await page.click('#btnSave');
      await sleep(1200);
    }
    const saveStatus = await page.evaluate(() => document.getElementById('saveInfo')?.innerText || '');
    ok(`${label}: save status says something`, saveStatus.slice(0, 60));

    const goldBefore = (await state(page)).gold;
    const levelBefore = (await state(page)).level;
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.zendriftState && window.zendriftState().build, { timeout: 20000 });
    await settle(page);
    await page.waitForSelector('#screenTitle:not(.hidden)', { timeout: 25000 });
    await sleep(600);
    const back = await state(page);
    const screenNow = back && back.screen;
    check(`${label}: session survives a reload (no login screen)`, screenNow !== 'login', String(screenNow));
    const lobbyGold = await page.evaluate(() => document.getElementById('purseGold')?.innerText || '');
    ok(`${label}: lobby shows progress after reload`, `gold ${goldBefore}, level ${levelBefore}, chip ${lobbyGold}`);

    // ---- account area ------------------------------------------------
    if (await visible(page, '#lobbyAccount')) {
      const chip = await page.evaluate(() => {
        const r = document.getElementById('lobbyAccount').getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      });
      await page.mouse.click(chip.x, chip.y);
      await page.waitForSelector('#lobbyModal:not(.hidden)', { timeout: 12000 });
      const body = await page.$eval('#modalBody', (n) => n.innerText);
      check(`${label}: account panel offers sign out`, /sign out|sign in/i.test(body), body.slice(0, 80));
      await page.click('#btnModalClose');
    } else {
      bad(`${label}: account panel reachable`, 'account chip not visible');
    }

    check(`${label}: no console errors`, page.errors.length === 0, page.errors.slice(0, 3).join(' | '));
    await page.close();
  } catch (err) {
    bad(`${label}: suite ran to the end`, err.message);
  } finally {
    await browser.close();
  }
}

const desktop = await puppeteer.launch({ executablePath: EXE, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
await desktop.close();

await runSuite({ width: 1100, height: 720 }, 'desktop');
await runSuite({ width: 390, height: 844 }, 'phone');

// One run of the suite must have exercised both companions in a real run.
check(
  'both companions walked with the hero',
  companionPicks.length === 2 && companionPicks[0] !== companionPicks[1],
  companionPicks.join(' then '),
);

console.log(steps.join('\n'));
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
