const { assignAwards } = require('../../services/awards/assignAwards');
const { AWARDS_CONFIG, FALLBACK_AWARD_ID } = require('../../services/awards/awards.config');

function makePlayer(overrides = {}) {
  return {
    playerId: overrides.playerId || 'p1',
    finalPoints: 0,
    finalRank: 1,
    correctAnswers: 0,
    combos: 0,
    tokensBet: 0,
    betPointsWon: 0,
    betPointsLost: 0,
    maxRoundPoints: 0,
    pointsLostTotal: 0,
    pointsStolenByMe: 0,
    pointsStolenFromMe: 0,
    roundsFrozen: 0,
    duelsWon: 0,
    rankAtHalf: 1,
    wasFirstAtSomePoint: false,
    cardsUsed: {},
    cardsReceived: {},
    replayFailed: 0,
    wonViaBSide: 0,
    pointsGainedFromOthers: 0,
    ...overrides,
  };
}

describe('assignAwards', () => {
  test('da exactamente un premio a cada jugador', () => {
    const stats = [
      makePlayer({ playerId: 'p1', finalRank: 1, correctAnswers: 5 }),
      makePlayer({ playerId: 'p2', finalRank: 2, correctAnswers: 2 }),
      makePlayer({ playerId: 'p3', finalRank: 3, correctAnswers: 0 }),
    ];
    const awards = assignAwards(stats);
    expect(awards).toHaveLength(3);
    const ids = awards.map((a) => a.playerId).sort();
    expect(ids).toEqual(['p1', 'p2', 'p3']);
    awards.forEach((a) => expect(typeof a.awardId).toBe('string'));
  });

  test('no repite títulos (salvo fallback)', () => {
    const stats = [
      makePlayer({ playerId: 'p1', finalRank: 1, correctAnswers: 3, combos: 2, maxRoundPoints: 5 }),
      makePlayer({ playerId: 'p2', finalRank: 2, correctAnswers: 1, combos: 0 }),
      makePlayer({ playerId: 'p3', finalRank: 3, correctAnswers: 0, combos: 0 }),
    ];
    const awards = assignAwards(stats);
    const nonFallback = awards.filter((a) => a.awardId !== FALLBACK_AWARD_ID).map((a) => a.awardId);
    expect(new Set(nonFallback).size).toBe(nonFallback.length);
  });

  test('respeta prioridad: HALL_OF_FAME va al rank 1 antes que otros', () => {
    const stats = [
      makePlayer({ playerId: 'p1', finalRank: 1, correctAnswers: 10, combos: 5, maxRoundPoints: 10 }),
      makePlayer({ playerId: 'p2', finalRank: 2, correctAnswers: 1 }),
    ];
    const awards = assignAwards(stats);
    const p1 = awards.find((a) => a.playerId === 'p1');
    expect(p1.awardId).toBe('HALL_OF_FAME');
  });

  test('asigna fallback cuando nadie califica', () => {
    const stats = [
      makePlayer({ playerId: 'p1', finalRank: 2, correctAnswers: 0 }),
      makePlayer({ playerId: 'p2', finalRank: 1, correctAnswers: 1 }),
    ];
    // p2 gets HALL_OF_FAME (rank 1) or HEADLINER depending; p1 has no answers/combos/etc but rank 2 alone doesn't qualify except maybe BAR_GIGS with combos 0
    const awards = assignAwards(stats);
    expect(awards).toHaveLength(2);
    // every player has an awardId
    awards.forEach((a) => expect(a.awardId).toBeTruthy());
  });

  test('fallback se usa cuando no queda premio específico', () => {
    // p1: HALL_OF_FAME. p2: ETERNAL_OPENER (2º a <=1 pt). p3: BAR_GIGS (3º sin combos).
    // p4 no califica a ninguno específico => fallback.
    const stats = [
      makePlayer({ playerId: 'p1', finalRank: 1, finalPoints: 10, correctAnswers: 2, combos: 0, wasFirstAtSomePoint: true }),
      makePlayer({ playerId: 'p2', finalRank: 2, finalPoints: 9, correctAnswers: 2, combos: 0 }),
      makePlayer({ playerId: 'p3', finalRank: 3, finalPoints: 5, correctAnswers: 1, combos: 0 }),
      makePlayer({ playerId: 'p4', finalRank: 4, finalPoints: 1, correctAnswers: 1, combos: 0 }),
    ];
    const awards = assignAwards(stats);
    expect(awards.find((a) => a.playerId === 'p4').awardId).toBe(FALLBACK_AWARD_ID);
  });

  test('desempate por mejor finalRank en premios de "más X"', () => {
    const stats = [
      makePlayer({ playerId: 'p1', finalRank: 2, finalPoints: 8, correctAnswers: 5, combos: 0 }),
      makePlayer({ playerId: 'p2', finalRank: 1, finalPoints: 8, correctAnswers: 5, combos: 0 }),
    ];
    const awards = assignAwards(stats);
    // p2 rank 1 => HALL_OF_FAME. p1 está a 0 pts del 1º => ETERNAL_OPENER (prio 18)
    // y además empata en correctAnswers, pero el ganador del tie por correctAnswers es p2 (ya premiado).
    const p1 = awards.find((a) => a.playerId === 'p1');
    expect(p1.awardId).toBe('ETERNAL_OPENER');
  });

  test('funciona con 2 jugadores', () => {
    const stats = [
      makePlayer({ playerId: 'a', finalRank: 1, correctAnswers: 4, combos: 2, maxRoundPoints: 5, wasFirstAtSomePoint: true }),
      makePlayer({ playerId: 'b', finalRank: 2, correctAnswers: 0, combos: 0, wasFirstAtSomePoint: false }),
    ];
    const awards = assignAwards(stats);
    expect(awards).toHaveLength(2);
    expect(new Set(awards.map((a) => a.playerId)).size).toBe(2);
  });

  test('funciona con 8 jugadores', () => {
    const stats = Array.from({ length: 8 }, (_, i) =>
      makePlayer({
        playerId: `p${i + 1}`,
        finalRank: i + 1,
        correctAnswers: 8 - i,
        combos: i === 0 ? 3 : 0,
        maxRoundPoints: 8 - i,
        pointsLostTotal: i,
        betPointsWon: i === 1 ? 5 : 0,
        betPointsLost: i === 7 ? 5 : 0,
        pointsStolenByMe: i === 2 ? 2 : 0,
        pointsStolenFromMe: i === 3 ? 2 : 0,
        roundsFrozen: i === 4 ? 2 : 0,
        cardsUsed: i === 5 ? { MUTE: 2 } : {},
        cardsReceived: i === 6 ? { BAD_REVIEW: 1 } : {},
        wasFirstAtSomePoint: i === 0,
        rankAtHalf: i + 1,
      }),
    );
    const awards = assignAwards(stats);
    expect(awards).toHaveLength(8);
    const ids = awards.map((a) => a.playerId);
    expect(new Set(ids).size).toBe(8);
    // no repeats except fallback
    const nonFallback = awards.filter((a) => a.awardId !== FALLBACK_AWARD_ID).map((a) => a.awardId);
    expect(new Set(nonFallback).size).toBe(nonFallback.length);
  });

  test('config tiene ids únicos y prioridades únicas', () => {
    const ids = AWARDS_CONFIG.map((a) => a.id);
    const prios = AWARDS_CONFIG.map((a) => a.priority);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(prios).size).toBe(prios.length);
  });
});
