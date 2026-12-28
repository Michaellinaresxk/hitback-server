class RealtimeError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = 'RealtimeError';
    this.code = code;
    this.details = details;
  }
}

const ErrorCodes = {
  ROOM_NOT_FOUND: 'ROOM_NOT_FOUND',
  NOT_AUTHORIZED: 'NOT_AUTHORIZED',
  INVALID_PAYLOAD: 'INVALID_PAYLOAD',
  BUZZ_CLOSED: 'BUZZ_CLOSED',
  DUPLICATE_BUZZ: 'DUPLICATE_BUZZ',
  NOT_ELIGIBLE: 'NOT_ELIGIBLE',
  UNKNOWN_EVENT: 'UNKNOWN_EVENT',
};

module.exports = { RealtimeError, ErrorCodes };
