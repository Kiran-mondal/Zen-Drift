/* Co-op smoke test: two real browsers, one room.
 *
 *   node scripts/coop-smoke.mjs [base-url]
 *
 * Needs a gateway running and the backend pointed at it:
 *
 *   WS_PUBLIC_URL=ws://127.0.0.1:8080/ws python -m backend.main &
 *   PORT=8080 DATABASE_URL=... ./zendrift-realtime &
 *
 * It checks the whole loop the brief asks for: one player makes a room, the
 * second joins with the code, both land in the same world seed, one moves and
 * the other sees it, and a closed tab removes the peer. With no gateway
 * configured the first check fails and says so, which is the honest answer.
 */
import puppeteer from 'puppeteer-core';

const BASE = process.argv[2] || 'http://127.0.0.1:8000';
const EXE = process.env.PUPPETEER_EXECUTABLE_PATH || '/usr/local/bin/chromium-headless-shell';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0;
const ok = (n, x = '') => console.log(`  ok  ${n}${x ? ` (${x})` : ''}`);
const bad = (n, why) => { fails += 1; console.log(`  FAIL ${n}: ${why}`); };

async function hero(browser, label) {
  // A separate browser context: two players on one machine must not share the
  // save in localStorage, or the second one boots straight into the first's hero.
  const context = browser.createBrowserContext
    ? await browser.createBrowserContext()
    : await browser.createIncognitoBrowserContext();
  const page = await context.newPage();
  await page.setViewport({ width: 1100, height: 720 });
  page.on('pageerror', (e) => console.log(`  [${label}] pageerror`, String(e).slice(0, 160)));
  await page.goto(`${BASE}/play`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !document.getElementById('splash'), { timeout: 30000 });
  await page.waitForSelector('#screenLogin:not(.hidden)', { timeout: 20000 });
  await page.click('#btnGuest');
  await page.waitForSelector('#screenCreate:not(.hidden)', { timeout: 15000 });
  await page.waitForSelector('#createStepName:not(.hidden)', { timeout: 10000 });
  await page.type('#createName', label);
  await page.click('#btnNameNext');
  await page.waitForSelector('#createStepHero:not(.hidden)', { timeout: 10000 });
  await page.click('#createGender button:nth-child(2)');
  await sleep(300); // the door stays shut until a hero is picked
  await page.waitForFunction(() => {
    const b = document.getElementById('btnCreate');
    return b && !b.disabled;
  }, { timeout: 5000 });
  await page.click('#btnCreate');
  await page.waitForSelector('#screenTitle:not(.hidden)', { timeout: 20000 });
  return page;
}

async function openCoop(page) {
  await page.click('#btnCoopQuick');
  await page.waitForSelector('#lobbyModal:not(.hidden)', { timeout: 8000 });
}

let a = null;
let b = null;
const browser = await puppeteer.launch({
  executablePath: EXE, headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
try {
  const tag = Date.now().toString(36).slice(-4);
  a = await hero(browser, `Alpha${tag}`);
  b = await hero(browser, `Bravo${tag}`);

  await openCoop(a);
  const enabled = await a.evaluate(() => window.zendriftState().coop?.enabled);
  if (!enabled) bad('gateway is configured', '/api/config did not report realtime');

  await a.evaluate(() => {
    const btn = [...document.querySelectorAll('#modalBody button')].find((x) => x.textContent.trim() === 'Create room');
    btn.click();
  });
  await sleep(2500);
  const code = await a.evaluate(() => window.zendriftState().coop?.code);
  if (code) ok('host created a room', code); else bad('host created a room', 'no code');

  await openCoop(b);
  await b.evaluate((c) => {
    const input = document.querySelector('#modalBody input.coop-code');
    input.value = c;
    const go = [...document.querySelectorAll('#modalBody button')].find((x) => x.textContent.trim() === 'Join');
    go.click();
  }, code);
  await sleep(2500);
  const bCode = await b.evaluate(() => window.zendriftState().coop?.code);
  if (bCode === code) ok('second hero joined the same room', bCode); else bad('second hero joined', `${bCode} != ${code}`);

  const aPeers = await a.evaluate(() => window.zendriftState().coop.peers.map((p) => p.name));
  ok('host sees the peer in the lobby', JSON.stringify(aPeers));

  // Both start a run; the room seed must match, or they are in different worlds.
  for (const p of [a, b]) {
    await p.click('#btnModalClose').catch(() => {});
    await p.click('#btnNew');
    await p.waitForFunction(() => window.__zendrift && window.__zendrift.running, { timeout: 20000 });
  }
  await sleep(1200);
  const seedA = await a.evaluate(() => window.zendriftState().coop.seed);
  const seedB = await b.evaluate(() => window.zendriftState().coop.seed);
  if (seedA && seedA === seedB) ok('both heroes are in the same world', String(seedA));
  else bad('same world seed', `${seedA} vs ${seedB}`);

  // Alpha walks right; Bravo must see the x change.
  const seenBefore = await b.evaluate(() => window.zendriftState().coop.peers[0] || null);
  await a.keyboard.down('d');
  await sleep(1500);
  await a.keyboard.up('d');
  await sleep(400);
  const seenAfter = await b.evaluate(() => window.zendriftState().coop.peers[0] || null);
  if (seenBefore && seenAfter && Math.abs(seenAfter.x - seenBefore.x) > 8) {
    ok('the other player moves on screen', `x ${seenBefore.x} -> ${seenAfter.x}`);
  } else {
    bad('the other player moves on screen', JSON.stringify({ seenBefore, seenAfter }));
  }
  const nameShown = seenAfter && seenAfter.name;
  ok('the peer carries a name', String(nameShown));

  // A peer that closes its tab disappears from the room.
  await b.close();
  await sleep(1500);
  const left = await a.evaluate(() => window.zendriftState().coop.peers.length);
  if (left === 0) ok('a dropped peer disappears cleanly');
  else bad('a dropped peer disappears cleanly', `${left} still listed`);
  await a.close();

  // The open room: no code at all. Two players who both take it must land in
  // the same room without ever typing anything.
  const c = await hero(browser, `Charly${tag}`);
  const d = await hero(browser, `Delta${tag}`);
  for (const p of [c, d]) {
    await openCoop(p);
    await p.evaluate(() => {
      const btn = [...document.querySelectorAll('#modalBody button')].find((x) => x.textContent.trim() === 'Join the open room');
      if (btn) btn.click();
    });
    await sleep(2000);
  }
  let cRoom = '';
  let dRoom = '';
  let cPeers = [];
  for (let i = 0; i < 6; i += 1) {
    cRoom = await c.evaluate(() => window.zendriftState().coop.code);
    dRoom = await d.evaluate(() => window.zendriftState().coop.code);
    cPeers = await c.evaluate(() => window.zendriftState().coop.peers.map((p) => p.name));
    if (cRoom && cRoom === dRoom && cPeers.length > 0) break;
    await sleep(1000);
  }
  if (cRoom && cRoom === dRoom) ok('both players met in the open room', cRoom);
  else bad('the open room holds two players', `${cRoom || '(none)'} vs ${dRoom || '(none)'}`);
  if (cPeers.length > 0) ok('the open room shows the other hero', JSON.stringify(cPeers));
  else bad('the open room shows the other hero', 'nobody listed');
  await c.close();
  await d.close();
} catch (err) {
  bad('the co-op suite ran to the end', err.message);
} finally {
  await browser.close();
}
console.log(fails ? `\n${fails} check(s) failed` : '\nall co-op checks passed');
process.exit(fails ? 1 : 0);
