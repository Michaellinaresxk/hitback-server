/**
 * Config declarativa de premios de fin de partida.
 * priority menor = se evalúa primero.
 * condition(s, all) => boolean
 */

function isMax(player, all, getValue, minValue = 0) {
  const value = getValue(player);
  if (value < minValue) return false;
  const max = Math.max(...all.map(getValue));
  if (value !== max) return false;
  // Tie-break: mejor finalRank (menor = mejor). Si empatan, id estable.
  const tied = all.filter((p) => getValue(p) === max);
  if (tied.length === 1) return true;
  const bestRank = Math.min(...tied.map((p) => p.finalRank));
  if (player.finalRank !== bestRank) return false;
  const winner = tied
    .slice()
    .sort((a, b) => a.finalRank - b.finalRank || String(a.playerId).localeCompare(String(b.playerId)))[0];
  return winner.playerId === player.playerId;
}

const AWARDS_CONFIG = [
  { id: 'HALL_OF_FAME', priority: 1, condition: (s) => s.finalRank === 1 },
  { id: 'HOT_STREAK_LEGEND', priority: 2, condition: (s, all) => isMax(s, all, (p) => p.combos, 2) },
  {
    id: 'TOO_MUCH_ROCK_N_ROLL',
    priority: 3,
    condition: (s, all) => s.wasFirstAtSomePoint && s.finalRank === all.length && all.length > 1,
  },
  {
    id: 'REVIVAL',
    priority: 4,
    condition: (s, all) => {
      const halfWorst = Math.max(...all.map((p) => p.rankAtHalf || all.length));
      return (s.rankAtHalf || all.length) === halfWorst && s.finalRank <= 3 && s.finalRank < (s.rankAtHalf || all.length);
    },
  },
  { id: 'HEADLINER', priority: 5, condition: (s, all) => isMax(s, all, (p) => p.correctAnswers, 1) },
  { id: 'DIAMOND_RECORD', priority: 6, condition: (s, all) => isMax(s, all, (p) => p.maxRoundPoints, 1) },
  { id: 'SHADY_PRODUCER', priority: 7, condition: (s, all) => isMax(s, all, (p) => p.pointsStolenByMe, 1) },
  { id: 'SUED', priority: 8, condition: (s, all) => isMax(s, all, (p) => p.pointsStolenFromMe, 1) },
  { id: 'HIGH_ROLLER', priority: 9, condition: (s, all) => isMax(s, all, (p) => p.betPointsWon, 1) },
  { id: 'BANKRUPT', priority: 10, condition: (s, all) => isMax(s, all, (p) => p.betPointsLost, 1) },
  { id: 'DUEL_GLADIATOR', priority: 11, condition: (s, all) => isMax(s, all, (p) => p.duelsWon, 1) },
  {
    id: 'KING_OF_SILENCE',
    priority: 12,
    condition: (s, all) => isMax(s, all, (p) => (p.cardsUsed.MUTE || 0) + (p.cardsUsed.STOP_BLAST || 0), 1),
  },
  { id: 'CENSORED', priority: 13, condition: (s, all) => isMax(s, all, (p) => p.roundsFrozen, 1) },
  { id: 'PLAYBACK_EXPOSED', priority: 14, condition: (s) => (s.replayFailed || 0) > 0 },
  { id: 'B_SIDE_HERO', priority: 15, condition: (s) => (s.wonViaBSide || 0) > 0 },
  {
    id: 'SERIAL_COLLABORATOR',
    priority: 16,
    condition: (s, all) => isMax(s, all, (p) => (p.cardsUsed.FEATURING || 0) + (p.cardsUsed.ALLIANCE || 0), 1),
  },
  { id: 'TRIBUTE_BAND', priority: 17, condition: (s, all) => isMax(s, all, (p) => p.pointsGainedFromOthers, 1) },
  {
    id: 'ETERNAL_OPENER',
    priority: 18,
    condition: (s, all) => {
      if (s.finalRank !== 2) return false;
      const first = all.find((p) => p.finalRank === 1);
      return first ? first.finalPoints - s.finalPoints <= 1 : false;
    },
  },
  { id: 'ONE_HIT_WONDER', priority: 19, condition: (s) => s.combos === 1 },
  {
    id: 'EXPLOITED_BY_MANAGER',
    priority: 20,
    condition: (s) => (s.cardsReceived.MANAGEMENT_FEE || 0) > 0 || (s.cardsReceived.LABEL_FEE || 0) > 0,
  },
  { id: 'HATED_BY_CRITICS', priority: 21, condition: (s) => (s.cardsReceived.BAD_REVIEW || 0) > 0 },
  { id: 'BANNED_ARTIST', priority: 22, condition: (s) => (s.cardsReceived.ARTIST_HOLD || 0) > 0 },
  { id: 'FESTIVAL_SOUL', priority: 23, condition: (s) => (s.cardsUsed.FESTIVAL || 0) > 0 },
  { id: 'CHARITY_SOUL', priority: 24, condition: (s) => (s.cardsUsed.CHARITY_SHOW || 0) > 0 },
  { id: 'SOLD_OUT', priority: 25, condition: (s) => (s.cardsReceived.SOLD_OUT || 0) > 0 },
  { id: 'CONTRACT_CANCELLED', priority: 26, condition: (s, all) => isMax(s, all, (p) => p.pointsLostTotal, 1) },
  { id: 'BAR_GIGS', priority: 27, condition: (s) => (s.finalRank === 2 || s.finalRank === 3) && s.combos === 0 },
  { id: 'FRONT_ROW_FAN', priority: 28, condition: (s) => s.correctAnswers === 0 },
];

const FALLBACK_AWARD_ID = 'METRO_MUSICIAN';

module.exports = { AWARDS_CONFIG, FALLBACK_AWARD_ID, isMax };
