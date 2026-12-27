const { applyTeaser, releaseAlbum, coolDown, hasCityDecision } = require('../../services/Hype');

describe('Hype service', () => {
  test('applyTeaser adds hype and resets rounds', () => {
    const player = { id: 'p1', hype: 1, hypeRoundsLeft: 1 };
    const result = applyTeaser(player, 4);
    expect(result.ok).toBe(true);
    expect(player.hype).toBe(2);
    expect(player.hypeRoundsLeft).toBe(4);
  });

  test('applyTeaser rejects at max hype', () => {
    const player = { id: 'p1', hype: 3, hypeRoundsLeft: 2 };
    const result = applyTeaser(player, 4);
    expect(result).toEqual({ ok: false, reason: 'HYPE_MAX' });
    expect(player.hype).toBe(3);
  });

  test('releaseAlbum converts hype to fans and resets', () => {
    expect(releaseAlbum({ hype: 1, hypeRoundsLeft: 2 }).fansAwarded).toBe(1);
    expect(releaseAlbum({ hype: 2, hypeRoundsLeft: 2 }).fansAwarded).toBe(3);
    const p3 = { hype: 3, hypeRoundsLeft: 1 };
    const r3 = releaseAlbum(p3);
    expect(r3).toEqual({ ok: true, fansAwarded: 6, hype: 0, hypeRoundsLeft: null });
    expect(p3.hype).toBe(0);
    expect(p3.hypeRoundsLeft).toBeNull();
  });

  test('releaseAlbum rejects with no hype', () => {
    const player = { id: 'p1', hype: 0, hypeRoundsLeft: null };
    expect(releaseAlbum(player)).toEqual({ ok: false, reason: 'NO_HYPE' });
  });

  test('coolDown resets winner and cools others', () => {
    const players = [
      { id: 'a', hype: 2, hypeRoundsLeft: 1 },
      { id: 'b', hype: 1, hypeRoundsLeft: 2 },
      { id: 'c', hype: 0, hypeRoundsLeft: null },
    ];
    const { cooledPlayerIds } = coolDown(players, 'b', 3);
    expect(players[0]).toMatchObject({ hype: 0, hypeRoundsLeft: null }); // cooled
    expect(players[1]).toMatchObject({ hype: 1, hypeRoundsLeft: 3 }); // winner reset
    expect(players[2]).toMatchObject({ hype: 0, hypeRoundsLeft: null });
    expect(cooledPlayerIds).toEqual(['a']);
  });

  test('coolDown counts no-winner rounds and cools at 0', () => {
    const players = [
      { id: 'a', hype: 2, hypeRoundsLeft: 2 },
      { id: 'b', hype: 1, hypeRoundsLeft: 1 },
    ];
    const { cooledPlayerIds } = coolDown(players, null, 2);
    expect(players[0]).toMatchObject({ hype: 2, hypeRoundsLeft: 1 });
    expect(players[1]).toMatchObject({ hype: 0, hypeRoundsLeft: null });
    expect(cooledPlayerIds).toEqual(['b']);
  });

  test('hasCityDecision respects mode and backstage positions', () => {
    const digital = { config: { hypeEnabled: true, playMode: 'digital', backstageInterval: 3 } };
    expect(hasCityDecision(digital, 1)).toBe(true);
    expect(hasCityDecision(digital, 2)).toBe(true);
    expect(hasCityDecision(digital, 3)).toBe(false);
    expect(hasCityDecision(digital, 6)).toBe(false);
    expect(hasCityDecision(digital, 9)).toBe(false);
    expect(hasCityDecision(digital, 12)).toBe(false);
    expect(hasCityDecision(digital, 15)).toBe(false);
    expect(hasCityDecision(digital, 18)).toBe(false);
    expect(hasCityDecision(digital, 21)).toBe(false);

    const vinyl = { config: { hypeEnabled: true, playMode: 'physical' } };
    expect(hasCityDecision(vinyl, 3)).toBe(true);
    expect(hasCityDecision(vinyl, 18)).toBe(true);
    expect(hasCityDecision(vinyl, 21)).toBe(false);
  });

  test('hasCityDecision is false when hype disabled', () => {
    expect(hasCityDecision({ config: { hypeEnabled: false, playMode: 'physical' } }, 1)).toBe(false);
  });
});
