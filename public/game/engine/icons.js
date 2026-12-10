// ZenDrift — the small drawings that stand for gear.
//
// Every piece gets its own path and its own colour: a blade in the hand, a short
// blade, a cleaver or a crossed pair in the bag, a tee, a vest or a cuirass on
// the body, and trousers below. The lobby rail, the bag and the store all draw
// from here, so a slot can never quietly fall back to one grey circle.
//
// Kept out of main.js so a test can walk every item and check it has a drawing.

const PATHS = {
  // hand weapons
  blade_rusty: '<path d="M8 24 24 8"/><path d="M6 22l4 4"/><path d="M20 6l4 4"/>',
  blade_iron: '<path d="M8 24 25 7"/><path d="M6 22l4 4"/><path d="M21 5l4 4"/><path d="M11 21l3 3"/>',
  blade_ember: '<path d="M8 24 25 7"/><path d="M6 22l4 4"/><path d="M21 5l4 4"/><circle cx="24" cy="8" r="2.4"/>',
  gun_pistol: '<path d="M6 12h14l3 4h3"/><path d="M9 12v4"/><path d="M6 12v5h6v-5"/>',
  gun_shotgun: '<path d="M4 14h22"/><path d="M8 14v4l5 4"/><path d="M6 18h7"/>',
  gun_rifle: '<path d="M3 15h24"/><path d="M11 15v5l6 3"/><path d="M17 11v4"/><path d="M23 12v3"/>',
  // bag weapons: short, wide, and a crossed pair
  blade_dirk: '<path d="M11 21 21 11"/><path d="M9 19l3 3"/><path d="M18 8l3 3"/><path d="M12 24h8"/>',
  blade_cleaver: '<path d="M9 23 15 9l7 3-6 12z"/><path d="M9 23l-2 3"/><path d="M15 9l2-4"/>',
  blade_twin: '<path d="M8 22 18 12"/><path d="M6 20l3 3"/><path d="M24 22 14 12"/><path d="M26 20l-3 3"/>',
  // shirts: a tattered tee, a vest, a cuirass
  shirt_rags: '<path d="M12 6h8l4 6-4 2v12H12V14l-4-2z"/><path d="M14 26v-6"/><path d="M18 26v-4"/>',
  shirt_leather: '<path d="M12 6h8l5 7-4 3v10H11V16l-4-3z"/><path d="M16 6v20"/>',
  shirt_plate: '<path d="M12 5h8l5 7-4 3v11H11V15l-4-3z"/><path d="M14 16h4"/><path d="M16 11v3"/>',
  // pants: two legs, laced, and plated
  pants_rags: '<path d="M11 5h10l-1 10-1 12h-4l-1-11-1 11H9L8 15z"/>',
  pants_leather: '<path d="M11 5h10l-1 11-1 11h-4l-1-10-1 10H9L8 16z"/><path d="M11 10h10"/>',
  pants_plate: '<path d="M11 5h10l-1 11-1 11h-4l-1-10-1 10H9L8 16z"/><path d="M13 20h2M18 20h2"/>',
};

/** A shape that belongs to the slot, for an item this file has not met yet. */
const BY_SLOT = {
  weapon: '<path d="M8 24 24 8"/><path d="M6 22l4 4"/>',
  bag: '<path d="M11 21 21 11"/><path d="M9 19l3 3"/>',
  shirt: '<path d="M12 6h8l4 6-4 2v12H12V14l-4-2z"/>',
  pants: '<path d="M11 5h10l-1 10-1 12h-4l-1-11-1 11H9L8 15z"/>',
};

/** The inner drawing for an item: its own, or one that fits its slot. */
export function iconPath(item) {
  if (!item) return '';
  return PATHS[item.id] || BY_SLOT[item.slot] || '<circle cx="16" cy="16" r="7"/>';
}

/** The whole SVG, in the item's own colour. */
export function itemIconSvg(item, size = 26) {
  if (!item) return '';
  return (
    `<svg viewBox="0 0 32 32" width="${size}" height="${size}" fill="none" ` +
    `stroke="${item.colour || 'currentColor'}" stroke-width="2" ` +
    `stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">` +
    iconPath(item) +
    '</svg>'
  );
}
