const QuestionService = require('../../services/QuestionService');

describe('QuestionService', () => {
  test('todas las preguntas valen 1 punto, sin importar el tipo', () => {
    const service = new QuestionService();

    expect(Object.values(service.BASE_POINTS)).toEqual([1, 1, 1, 1, 1, 1]);
    expect(Object.keys(service.BASE_POINTS)).toEqual([
      'song',
      'artist',
      'decade',
      'year',
      'lyrics',
      'challenge',
    ]);
  });
});
