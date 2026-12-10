// ZenDrift — the seasonal event system.
//
// An event is data, not code. Each theme carries its name, its accent colours,
// the lobby banner, the "What's new" lines, a pet skin and the date window it
// runs in. The calendar picks one; nothing else in the game has to know.
//
// A theme may change how the game *looks* — never how it plays. Nothing here is
// read by the engine: colours and words only, so balance is identical in every
// season (a test asserts that).

export const THEMES = [
  {
    id: 'ember-dawn',
    name: 'Ember Dawn',
    tagline: 'The year opens cold and bright.',
    months: [0, 1, 2],
    accent: '#ff9a5c',
    accent2: '#ffd98a',
    ink: '#2a1405',
    particle: 'snow',
    tint: ['#122238', '#25344f', '#5d6a7d', '#39434f', '#1e232b'],
    glow: 'rgba(180, 210, 255, 0.22)',
    banner: {
      title: 'Ember Dawn',
      subtitle: 'A new year on the road. Snow, embers, and the Warden still waiting.',
    },
    whatsNew: [
      'Ember Dawn: a cold street, warm lamps, and snow over the tiles.',
      'The fox wears its winter coat — same bite, brighter fur.',
      'Lobby tabs on the left, your loadout on the right.',
    ],
    petSkin: {
      fox: { body: '#f0a46a', trim: '#fff1dc' },
      pup: { body: '#8e9bb8', trim: '#e8eefb' },
    },
  },
  {
    id: 'green-rise',
    name: 'Green Rise',
    tagline: 'The wilds wake up.',
    months: [3, 4, 5],
    accent: '#6ee08a',
    accent2: '#c8f7a0',
    ink: '#07220f',
    particle: 'petal',
    // The tree this season grows: the cherry, modelled from Kiran's photograph.
    // It is the season's landmark, so the blossom in the world and the petals in
    // the lobby are the same event and cannot drift apart.
    tree: 'cherry',
    tint: ['#1d2b3a', '#33455c', '#7a7f6a', '#46523f', '#20261f'],
    glow: 'rgba(190, 240, 190, 0.22)',
    banner: {
      title: 'Green Rise',
      subtitle: 'Petals on the road. The marsh is loud again.',
    },
    whatsNew: [
      'Green Rise: petals drift across the lobby street.',
      'The cherries are out — the season\u2019s tree is in bloom.',
      'The companion’s coat turns spring-green.',
      'Same wilds, same numbers — only the colours moved.',
    ],
    petSkin: {
      fox: { body: '#7fc46a', trim: '#e6ffd2' },
      pup: { body: '#6f9a7a', trim: '#dff5e2' },
    },
  },
  {
    id: 'long-sun',
    name: 'Long Sun',
    tagline: 'The longest days, the hottest roads.',
    months: [6, 7, 8],
    accent: '#ffc02e',
    accent2: '#ffe9a3',
    ink: '#241505',
    particle: 'ember',
    tint: ['#1b2b45', '#2f4a6b', '#8a7a5c', '#4a4436', '#221f1a'],
    glow: 'rgba(255, 200, 130, 0.30)',
    banner: {
      title: 'Long Sun',
      subtitle: 'Embers in the air. The desert is at its worst, and its best.',
    },
    whatsNew: [
      'Long Sun: embers rise over the street.',
      'A sun-bleached companion skin.',
      'The event tab counts the days until the season turns.',
    ],
    petSkin: {
      fox: { body: '#e8a33c', trim: '#fff0b8' },
      pup: { body: '#b59a6a', trim: '#f6e7c4' },
    },
  },
  {
    id: 'rust-fall',
    name: 'Rust Fall',
    tagline: 'Leaves, lanterns, and a longer night.',
    months: [9, 10, 11],
    accent: '#e0724a',
    accent2: '#ffc48a',
    ink: '#210f08',
    particle: 'leaf',
    tint: ['#201f33', '#3a3348', '#7d5c48', '#43352c', '#211a16'],
    glow: 'rgba(255, 160, 100, 0.26)',
    banner: {
      title: 'Rust Fall',
      subtitle: 'The road is red with leaves. The Warden’s gate is closer than it looks.',
    },
    whatsNew: [
      'Rust Fall: leaves, lantern light and a rust-coloured street.',
      'The companion wears an autumn coat.',
      'New loadout rail: hand weapon, bag weapon, shirt, pants, pet.',
    ],
    petSkin: {
      fox: { body: '#d9683c', trim: '#ffd9b0' },
      pup: { body: '#8a6a52', trim: '#f0d6bd' },
    },
  },
];

const DAY_MS = 24 * 60 * 60 * 1000;

/** The theme running on a given date. Windows are three calendar months. */
export function activeTheme(date = new Date()) {
  const month = date.getMonth();
  return THEMES.find((theme) => theme.months.includes(month)) || THEMES[0];
}

/** First and last day of a theme's window in the given year. */
export function themeWindow(theme, date = new Date()) {
  const year = date.getFullYear();
  const startMonth = theme.months[0];
  const endMonth = theme.months[theme.months.length - 1];
  const start = new Date(year, startMonth, 1, 0, 0, 0, 0);
  // The last day of the last month: day 0 of the next month.
  const end = new Date(year, endMonth + 1, 0, 23, 59, 59, 999);
  return { start, end };
}

/** Whole days (rounded up) left in the theme's window, from `date`. */
export function daysLeft(theme, date = new Date()) {
  const { end } = themeWindow(theme, date);
  const left = Math.ceil((end.getTime() - date.getTime()) / DAY_MS);
  return Math.max(0, left);
}

/** "12 days left" / "last day" — the event tab's one line. */
export function daysLeftLabel(theme, date = new Date()) {
  const left = daysLeft(theme, date);
  if (left <= 0) return 'last day';
  if (left === 1) return '1 day left';
  return `${left} days left`;
}

/** The companion's colours for the active theme, falling back to its own. */
export function petSkin(theme, petId, fallback = {}) {
  const skin = (theme && theme.petSkin && theme.petSkin[petId]) || {};
  return {
    body: skin.body || fallback.body || '#e07a3c',
    trim: skin.trim || fallback.trim || '#f6d3a8',
  };
}

/** The event tab, the banner and the board all read this one shape. */
export function themeSummary(theme, date = new Date()) {
  const { start, end } = themeWindow(theme, date);
  return {
    id: theme.id,
    name: theme.name,
    tagline: theme.tagline,
    accent: theme.accent,
    accent2: theme.accent2,
    ink: theme.ink,
    banner: theme.banner,
    whatsNew: theme.whatsNew.slice(),
    starts: start.toISOString().slice(0, 10),
    ends: end.toISOString().slice(0, 10),
    daysLeft: daysLeft(theme, date),
    daysLeftLabel: daysLeftLabel(theme, date),
  };
}
