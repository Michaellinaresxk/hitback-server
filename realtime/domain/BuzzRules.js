const { RealtimeError, ErrorCodes } = require('./RealtimeErrors');

function assertBuzzOpen(room, roundId, now = Date.now()) {
  if (!room.buzzWindow || room.buzzWindow.roundId !== roundId) {
    throw new RealtimeError(ErrorCodes.BUZZ_CLOSED, 'No buzz window for this round');
  }
  if (room.buzzWindow.closed) {
    throw new RealtimeError(ErrorCodes.BUZZ_CLOSED, 'Buzz window is closed');
  }
  if (now < room.buzzWindow.openAt || now > room.buzzWindow.closeAt) {
    throw new RealtimeError(ErrorCodes.BUZZ_CLOSED, 'Buzz window is not open');
  }
}

function assertCanBuzz({ room, session, playerId, roundId, now = Date.now() }) {
  if (!playerId) throw new RealtimeError(ErrorCodes.INVALID_PAYLOAD, 'playerId required');
  const roomPlayer = room.getPlayer(playerId);
  if (!roomPlayer) throw new RealtimeError(ErrorCodes.NOT_ELIGIBLE, 'Player not in room');
  if (!roomPlayer.connected) throw new RealtimeError(ErrorCodes.NOT_ELIGIBLE, 'Player not connected');

  const sessionPlayer = (session.players || []).find((p) => p.id === playerId);
  if (!sessionPlayer) throw new RealtimeError(ErrorCodes.NOT_ELIGIBLE, 'Player not in session');
  if (sessionPlayer.effects?.isFrozen) {
    throw new RealtimeError(ErrorCodes.NOT_ELIGIBLE, 'Player is frozen');
  }

  assertBuzzOpen(room, roundId, now);

  if (room.hasBuzzed(playerId, roundId)) {
    throw new RealtimeError(ErrorCodes.DUPLICATE_BUZZ, 'Player already buzzed this round');
  }

  return { roomPlayer, sessionPlayer };
}

module.exports = { assertBuzzOpen, assertCanBuzz };
