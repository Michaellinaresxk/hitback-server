const { isBackstagePosition } = require('./BackstageDeck');
const { HYPE_MAX, HYPE_REWARDS } = require('../constants/hype');
const { BACKSTAGE_INTERVAL } = require('../constants/backstage');

function clampHype(value) {
  return Math.max(0, Math.min(HYPE_MAX, Number(value) || 0));
}

function hypeReward(hype) {
  return HYPE_REWARDS[clampHype(hype)] || 0;
}

function applyTeaser(player, playerCount) {
  if (!player) throw new Error('Player requerido');
  const current = clampHype(player.hype);
  if (current >= HYPE_MAX) {
    return { ok: false, reason: 'HYPE_MAX' };
  }
  player.hype = current + 1;
  player.hypeRoundsLeft = Number(playerCount);
  return { ok: true, hype: player.hype, hypeRoundsLeft: player.hypeRoundsLeft };
}

function releaseAlbum(player) {
  if (!player) throw new Error('Player requerido');
  const current = clampHype(player.hype);
  if (current <= 0) {
    return { ok: false, reason: 'NO_HYPE' };
  }
  const fansAwarded = hypeReward(current);
  player.hype = 0;
  player.hypeRoundsLeft = null;
  return { ok: true, fansAwarded, hype: 0, hypeRoundsLeft: null };
}

function coolDown(players, winnerId, playerCount) {
  const cooledPlayerIds = [];
  (players || []).forEach((player) => {
    const hype = clampHype(player?.hype);
    if (hype <= 0) {
      // Normalize stale state.
      if (player) {
        player.hype = 0;
        player.hypeRoundsLeft = null;
      }
      return;
    }

    if (winnerId && player.id === winnerId) {
      player.hypeRoundsLeft = Number(playerCount);
      return;
    }

    const left = Math.max(0, Number(player.hypeRoundsLeft) || 0) - 1;
    if (left <= 0) {
      player.hype = 0;
      player.hypeRoundsLeft = null;
      cooledPlayerIds.push(player.id);
    } else {
      player.hypeRoundsLeft = left;
    }
  });
  return { cooledPlayerIds };
}

function hasCityDecision(session, position) {
  if (!session?.config?.hypeEnabled) return false;
  if (!Number.isInteger(position) || position < 1 || position > 20) return false;
  if (session.config?.playMode === 'digital') {
    const interval = session.config.backstageInterval || BACKSTAGE_INTERVAL;
    if (isBackstagePosition(position, interval)) return false;
  }
  return true;
}

module.exports = {
  applyTeaser,
  releaseAlbum,
  coolDown,
  hasCityDecision,
  hypeReward,
};
