/**
 * The rank ladder.
 *
 * Points are the only currency the ladder understands, and they are earned the way
 * the game is actually played: a kill, a chest, a level. They are never spent, so a
 * rank can only go up - a player who stops for a month comes back to the same rank
 * rather than to a demotion, which is the difference between a ladder and a threat.
 */

export const RANKS = [
  { name: 'Drifter', min: 0, colour: '#8b8f98', blurb: 'Just off the road.' },
  { name: 'Scout', min: 120, colour: '#6ee08a', blurb: 'You know which way the gate is.' },
  { name: 'Wayfarer', min: 340, colour: '#5ab6e8', blurb: 'The wilds have stopped surprising you.' },
  { name: 'Ranger', min: 720, colour: '#b07aff', blurb: 'The Warden has heard your name.' },
  { name: 'Warden', min: 1400, colour: '#ff9a5c', blurb: 'You keep the road, now.' },
];

/** What a kill, a chest and a level are worth. */
export const POINTS = { kill: 10, chest: 25, level: 40 };

export function pointsFor(save) {
  const player = (save && save.player) || {};
  const kills = (save && save.kills) || 0;
  const chests = (save && save.chestsOpened) || 0;
  const level = player.level || 1;
  return kills * POINTS.kill + chests * POINTS.chest + Math.max(0, level - 1) * POINTS.level;
}

/** Where a number of points sits on the ladder, and how far the next rank is. */
export function rankFor(points) {
  let index = 0;
  for (let i = 0; i < RANKS.length; i++) {
    if (points >= RANKS[i].min) index = i;
  }
  const rank = RANKS[index];
  const next = RANKS[index + 1] || null;
  if (!next) {
    return { rank, next: null, points, into: 1, span: 0, remaining: 0, progress: 1 };
  }
  const span = next.min - rank.min;
  const into = points - rank.min;
  return {
    rank,
    next,
    points,
    into,
    span,
    remaining: Math.max(0, next.min - points),
    progress: Math.max(0, Math.min(1, into / span)),
  };
}
