const { AWARDS_CONFIG, FALLBACK_AWARD_ID } = require('./awards.config');

/**
 * Asigna un premio por jugador según prioridad.
 * @param {Array<Object>} stats - PlayerAwardStats[]
 * @returns {Array<{playerId: string, awardId: string}>}
 */
function assignAwards(stats) {
  const players = Array.isArray(stats) ? stats : [];
  const sortedAwards = [...AWARDS_CONFIG].sort((a, b) => a.priority - b.priority);
  const assignedByPlayer = new Map();
  const usedAwards = new Set();

  for (const award of sortedAwards) {
    const candidate = players.find((p) => {
      if (assignedByPlayer.has(p.playerId)) return false;
      if (usedAwards.has(award.id)) return false;
      try {
        return Boolean(award.condition(p, players));
      } catch (_err) {
        return false;
      }
    });

    if (candidate) {
      assignedByPlayer.set(candidate.playerId, award.id);
      usedAwards.add(award.id);
    }
  }

  // Fallback (puede repetirse)
  for (const p of players) {
    if (!assignedByPlayer.has(p.playerId)) {
      assignedByPlayer.set(p.playerId, FALLBACK_AWARD_ID);
    }
  }

  // Mantener orden estable (por ranking final, luego id)
  return players
    .slice()
    .sort((a, b) => (a.finalRank || 999) - (b.finalRank || 999) || String(a.playerId).localeCompare(String(b.playerId)))
    .map((p) => ({ playerId: p.playerId, awardId: assignedByPlayer.get(p.playerId) }));
}

module.exports = { assignAwards };
