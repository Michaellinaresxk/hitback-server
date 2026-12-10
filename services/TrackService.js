/**
 * 🎵 Track Service - Sistema Escalable ACTUALIZADO
 * ✅ Soporta filtros del formato nuevo: genre, decade, difficulty
 * ✅ Selección aleatoria inteligente con fallbacks
 * ✅ NUEVO: Sistema anti-duplicados por partida
 */

const fs = require('fs');
const path = require('path');
const DeezerServiceV2 = require('./DeezerServiceV2');

class TrackService {
  constructor() {
    this.tracks = [];
    this.tracksPath = this.findTracksPath();
    this.loadTracks();

    this.usedTrackIdsBySession = new Map();

    // 🔄 NUEVO: Sistema híbrido con Deezer
    this.deezerService = DeezerServiceV2;
    this.deezerTracksAdded = 0; // Contador de tracks agregados desde Deezer
  }

  // ═══════════════════════════════════════════════════════════
  // ✅ NUEVOS MÉTODOS PARA EVITAR DUPLICADOS
  // ═══════════════════════════════════════════════════════════

  /**
   * 📌 Marcar track como usado
   */
  markTrackAsUsed(trackId, sessionId = 'default') {
    const usedTrackIds = this._getUsedTrackIds(sessionId);
    usedTrackIds.add(trackId);
    console.log(`📌 Track marcado como usado: ${trackId}`);
    console.log(`   Usados: ${usedTrackIds.size}/${this.tracks.length}`);
  }

  /**
   * ❓ Verificar si un track ya fue usado
   */
  isTrackUsed(trackId, sessionId = 'default') {
    return this._getUsedTrackIds(sessionId).has(trackId);
  }

  /**
   * 🔄 Reiniciar tracks usados (llamar al iniciar nueva partida)
   */
  resetUsedTracks(sessionId = 'default') {
    const previousCount = this._getUsedTrackIds(sessionId).size;
    this.usedTrackIdsBySession.delete(sessionId);
    console.log(`🔄 Tracks usados reseteados (${previousCount} → 0)`);
  }

  /**
   * 🔄 NUEVO: Buscar más tracks en Deezer y agregarlos al pool
   */
  async fetchMoreTracksFromDeezer(genre = null, decade = null) {
    try {
      console.log(`📡 Buscando tracks en Deezer (género: ${genre}, década: ${decade})...`);

      const deezerTracks = await this.deezerService.searchTracks({
        genre: genre || null,
        decade: decade || null,
        limit: 25
      });

      if (deezerTracks.length === 0) {
        console.log(`⚠️ Deezer no retornó tracks`);
        return;
      }

      // Convertir tracks de Deezer al formato interno
      const newTracks = deezerTracks.map(dt => ({
        id: dt.id,
        title: dt.title,
        artist: dt.artist,
        album: dt.album,
        year: dt.year,
        genre: dt.genre || genre || 'POP',
        decade: dt.decade || decade || this.calculateDecade(dt.year),
        difficulty: dt.difficulty || 'MEDIUM',
        audioSource: 'deezer',
        hasAudio: true,
        hasQuestions: true,
        availableCardTypes: ['song', 'artist', 'decade', 'year'],
        // 🔥 IMPORTANTE: Guardar el previewUrl para usarlo directamente
        previewUrl: dt.previewUrl,
        cover: dt.cover
      }));

      // Agregar al pool de tracks
      this.tracks.push(...newTracks);
      this.deezerTracksAdded += newTracks.length;

      console.log(`✅ ${newTracks.length} tracks agregados desde Deezer`);
      console.log(`📊 Total tracks en pool: ${this.tracks.length} (${this.deezerTracksAdded} desde Deezer)`);

    } catch (error) {
      console.error(`❌ Error buscando en Deezer:`, error.message);
    }
  }

  /**
   * 📅 Calcular década a partir del año
   */
  calculateDecade(year) {
    if (!year) return null;
    const decadeStart = Math.floor(year / 10) * 10;
    return `${decadeStart}s`;
  }

  /**
   * 📊 Obtener estado de tracks usados
   */
  getUsedTracksStatus(sessionId = 'default') {
    const usedTrackIds = this._getUsedTrackIds(sessionId);
    return {
      total: this.tracks.length,
      used: usedTrackIds.size,
      available: this.tracks.length - usedTrackIds.size,
      usedIds: Array.from(usedTrackIds)
    };
  }

  _getUsedTrackIds(sessionId = 'default') {
    if (!this.usedTrackIdsBySession.has(sessionId)) {
      this.usedTrackIdsBySession.set(sessionId, new Set());
    }
    return this.usedTrackIdsBySession.get(sessionId);
  }

  _normalizeGenre(genre) {
    if (!genre) return null;
    const g = String(genre).toUpperCase().trim();
    const aliases = {
      'HIPHOP': 'HIP_HOP',
      'HIP-HOP': 'HIP_HOP',
      'RNB': 'R&B',
      'R_AND_B': 'R&B',
      'R AND B': 'R&B',
      'HEAVY METAL': 'METAL',
      'HARD ROCK': 'METAL',
      'GLAM METAL': 'METAL',
      'GLAM METAL BALLAD': 'METAL',
      'REGUETON': 'REGGAETON',
    };
    return aliases[g] || g;
  }

  _genreMatches(trackGenre, requestedGenre) {
    if (!requestedGenre || requestedGenre === 'ANY') return true;
    const req = this._normalizeGenre(requestedGenre);
    const track = this._normalizeGenre(trackGenre);
    if (!track) return false;
    if (track === req) return true;

    // Compatibilidad: "Mix Latino" puede venir como LATIN e incluir subgéneros latinos.
    const latinFamily = new Set(['LATIN', 'BACHATA', 'REGGAETON', 'MERENGUE', 'SALSA', 'CUMBIA']);
    if (req === 'LATIN' && latinFamily.has(track)) return true;
    return false;
  }

  _decadeMatches(trackDecade, requestedDecade) {
    if (!requestedDecade || requestedDecade === 'ANY') return true;
    return String(trackDecade) === String(requestedDecade);
  }

  _requestedGenres(filters = {}) {
    const raw = Array.isArray(filters.genres) && filters.genres.length > 0
      ? filters.genres
      : (filters.genre ? [filters.genre] : []);
    const list = raw.filter((g) => g && g !== 'ANY');
    return [...new Set(list)];
  }

  _requestedDecades(filters = {}) {
    const raw = Array.isArray(filters.decades) && filters.decades.length > 0
      ? filters.decades
      : (filters.decade ? [filters.decade] : []);
    const list = raw.filter((d) => d && d !== 'ANY');
    return [...new Set(list)];
  }

  _matchesFilters(track, filters = {}) {
    if (filters.difficulty && filters.difficulty !== 'ANY') {
      if (!track.difficulty || track.difficulty.toLowerCase() !== String(filters.difficulty).toLowerCase()) {
        return false;
      }
    }

    const reqGenres = this._requestedGenres(filters);
    if (reqGenres.length > 0) {
      const ok = reqGenres.some((g) => this._genreMatches(track.genre, g));
      if (!ok) return false;
    }

    const reqDecades = this._requestedDecades(filters);
    if (reqDecades.length > 0) {
      const ok = reqDecades.some((d) => this._decadeMatches(track.decade, d));
      if (!ok) return false;
    }
    return true;
  }

  // ═══════════════════════════════════════════════════════════
  // MÉTODOS EXISTENTES (SIN CAMBIOS)
  // ═══════════════════════════════════════════════════════════

  /**
   * 📂 Encontrar la ruta correcta de tracks.json
   */
  findTracksPath() {
    const possiblePaths = [
      path.join(process.cwd(), 'data/tracks.json'),
      path.join(__dirname, '../data/tracks.json'),
      path.join(__dirname, './data/tracks.json'),
      path.join(process.cwd(), 'tracks.json'),
      path.join(__dirname, 'tracks.json'),
    ];

    for (const filePath of possiblePaths) {
      if (fs.existsSync(filePath)) {
        console.log(`✅ tracks.json encontrado: ${filePath}`);
        return filePath;
      }
    }

    console.error('❌ tracks.json no encontrado en ninguna ubicación');
    return null;
  }

  /**
   * 📂 Cargar tracks desde JSON
   */
  loadTracks() {
    if (!this.tracksPath) {
      this.tracks = [];
      return;
    }

    try {
      const data = fs.readFileSync(this.tracksPath, 'utf8');
      const parsed = JSON.parse(data);

      if (Array.isArray(parsed)) {
        this.tracks = parsed;
      } else if (parsed.tracks && Array.isArray(parsed.tracks)) {
        this.tracks = parsed.tracks;
      } else {
        throw new Error('Formato inválido de tracks.json');
      }

      console.log(`✅ ${this.tracks.length} tracks cargados`);
      this.logDistribution();

    } catch (error) {
      console.error('❌ Error cargando tracks:', error.message);
      this.tracks = [];
    }
  }

  /**
   * 📊 Mostrar distribución
   */
  logDistribution() {
    const byGenre = this.groupBy(this.tracks, 'genre');
    const byDifficulty = this.groupBy(this.tracks, 'difficulty');
    const byDecade = this.groupBy(this.tracks, 'decade');

    console.log('\n📊 Distribución de tracks:');
    console.log('   Géneros:', Object.keys(byGenre).length);
    console.log('   Décadas:', Object.keys(byDecade).length);
    console.log('   Dificultades:', Object.keys(byDifficulty).length);
  }

  // ═══════════════════════════════════════════════════════════
  // 🎲 MÉTODO PRINCIPAL MODIFICADO - AHORA EXCLUYE DUPLICADOS
  // ═══════════════════════════════════════════════════════════

  /**
   * 🎲 OBTENER TRACK ALEATORIO CON FILTROS (MÉTODO PRINCIPAL)
   * ✅ Excluye tracks ya usados
   * ✅ NO hace fallback cruzado: si se pide género/década, se respeta siempre
   * @param {Object} filters - { difficulty, genre, decade, sessionId }
   */
  async getRandomTrack(filters = {}) {
    const sessionId = filters.sessionId || 'default';
    const usedTrackIds = this._getUsedTrackIds(sessionId);
    const requestedGenres = this._requestedGenres(filters);
    const requestedDecades = this._requestedDecades(filters);
    const hasGenre = requestedGenres.length > 0;
    const hasDecade = requestedDecades.length > 0;
    const pickRandom = (arr) => arr[Math.floor(Math.random() * arr.length)];
    const genreForFetch = hasGenre ? pickRandom(requestedGenres) : null;
    const decadeForFetch = hasDecade ? pickRandom(requestedDecades) : null;
    console.log(`\n🎲 Buscando track con filtros:`, { ...filters, requestedGenres, requestedDecades });

    const buildFilteredPool = (excludeUsed = true) => {
      return this.tracks.filter((t) => {
        if (excludeUsed && usedTrackIds.has(t.id)) return false;
        return this._matchesFilters(t, filters);
      });
    };

    // Pool real (sin considerar usados) para saber si existe contenido para el filtro
    const totalMatchingPool = buildFilteredPool(false);
    let pool = buildFilteredPool(true);
    console.log(`   ├─ Coinciden filtro: ${totalMatchingPool.length} (sin usar: ${pool.length})`);

    // Si no hay sin usar pero sí existe contenido del filtro, resetear usados y reintentar
    if (pool.length === 0 && totalMatchingPool.length > 0) {
      console.log(`⚠️ Sin tracks sin usar para el filtro. Buscando más en Deezer antes de repetir...`);
      if (genreForFetch || decadeForFetch) {
        await this.fetchMoreTracksFromDeezer(genreForFetch, decadeForFetch);
      }

      const afterFetchTotal = buildFilteredPool(false);
      pool = buildFilteredPool(true);
      console.log(`   ├─ Tras Deezer: ${afterFetchTotal.length} (sin usar: ${pool.length})`);

      if (pool.length === 0 && afterFetchTotal.length > 0) {
        console.log(`🔄 Repitiendo pool del mismo filtro (sin cruzar género/década)...`);
        // Reset selectivo: liberar solo IDs que pertenecen al pool filtrado
        for (const track of afterFetchTotal) {
          usedTrackIds.delete(track.id);
        }
        pool = buildFilteredPool(true);
      }
    }

    // Si no existe contenido para ese filtro, intentar Deezer una vez (solo si hay filtro específico)
    if (pool.length === 0 && totalMatchingPool.length === 0 && (hasGenre || hasDecade)) {
      console.log(`⚠️ No hay tracks locales para el filtro. Buscando en Deezer...`);
      if (genreForFetch || decadeForFetch) {
        await this.fetchMoreTracksFromDeezer(genreForFetch, decadeForFetch);
      }
      pool = buildFilteredPool(true);
      const totalAfterFetch = buildFilteredPool(false);
      console.log(`   ├─ Tras Deezer: ${totalAfterFetch.length} (sin usar: ${pool.length})`);
      if (pool.length === 0 && totalAfterFetch.length > 0) {
        for (const track of totalAfterFetch) usedTrackIds.delete(track.id);
        pool = buildFilteredPool(true);
      }
    }

    // Si no hay filtros específicos y se agotó todo, mantener comportamiento de reset global
    if (pool.length === 0 && !hasGenre && !hasDecade) {
      console.log(`⚠️ Sin tracks disponibles (sin filtros). Reseteando pool global...`);
      this.resetUsedTracks(sessionId);
      pool = buildFilteredPool(true);
    }

    // Sin coincidencias: NO hacer fallback cruzado cuando hay género/década
    if (pool.length === 0) {
      console.log(`❌ Sin tracks para el filtro solicitado (sin fallback cruzado).`, filters);
      return null;
    }

    const selected = pool[Math.floor(Math.random() * pool.length)];
    this.markTrackAsUsed(selected.id, sessionId);
    console.log(`✅ Seleccionado: "${selected.title}" - ${selected.artist} [${selected.genre}/${selected.decade}]`);
    console.log(`   Pool: ${pool.length} tracks disponibles para el filtro\n`);
    return selected;
  }

  // ═══════════════════════════════════════════════════════════
  // 🔄 FALLBACK MODIFICADO - TAMBIÉN EXCLUYE DUPLICADOS
  // ═══════════════════════════════════════════════════════════

  /**
   * 🔄 Fallback cuando no hay coincidencias exactas
   * ✅ MODIFICADO: También excluye tracks usados
   */
  getFallbackTrack(filters, sessionId = filters.sessionId || 'default') {
    const usedTrackIds = this._getUsedTrackIds(sessionId);
    const requestedGenres = this._requestedGenres(filters);
    const requestedDecades = this._requestedDecades(filters);
    const hasGenre = requestedGenres.length > 0;
    const hasDecade = requestedDecades.length > 0;

    // Con filtros de género/década: NO cruzar a otros géneros/décadas.
    if (hasGenre || hasDecade) {
      const pool = this.tracks.filter((t) => !usedTrackIds.has(t.id) && this._matchesFilters(t, filters));
      if (pool.length > 0) {
        const selected = pool[Math.floor(Math.random() * pool.length)];
        this.markTrackAsUsed(selected.id, sessionId);
        return selected;
      }
      const totalPool = this.tracks.filter((t) => this._matchesFilters(t, filters));
      if (totalPool.length > 0) {
        for (const track of totalPool) usedTrackIds.delete(track.id);
        const selected = totalPool[Math.floor(Math.random() * totalPool.length)];
        this.markTrackAsUsed(selected.id, sessionId);
        return selected;
      }
      return null;
    }

    // Sin filtros específicos: fallback global
    const availableTracks = this.tracks.filter((t) => !usedTrackIds.has(t.id));
    if (availableTracks.length > 0) {
      const selected = availableTracks[Math.floor(Math.random() * availableTracks.length)];
      this.markTrackAsUsed(selected.id, sessionId);
      return selected;
    }

    this.resetUsedTracks(sessionId);
    const selected = this.tracks[Math.floor(Math.random() * this.tracks.length)] || null;
    if (selected) this.markTrackAsUsed(selected.id, sessionId);
    return selected;
  }

  // ═══════════════════════════════════════════════════════════
  // RESTO DE MÉTODOS (SIN CAMBIOS)
  // ═══════════════════════════════════════════════════════════

  /**
   * 🔍 Buscar track por ID (compatibilidad con formato antiguo)
   */
  getTrackById(id) {
    if (!id) {
      throw new Error('ID de track requerido');
    }

    const normalizedId = String(id).padStart(3, '0');

    let track = this.tracks.find(t => t.id === id);

    if (!track) {
      track = this.tracks.find(t => t.id === normalizedId);
    }

    if (!track) {
      throw new Error(`Track con ID "${id}" no encontrado`);
    }

    return track;
  }

  /**
   * 📋 Obtener todos los tracks
   */
  getAllTracks() {
    return [...this.tracks];
  }

  /**
   * 🔍 Buscar tracks por criterios
   */
  searchTracks(filters = {}) {
    let results = [...this.tracks];

    if (filters.query) {
      const q = filters.query.toLowerCase();
      results = results.filter(t =>
        t.title.toLowerCase().includes(q) ||
        t.artist.toLowerCase().includes(q)
      );
    }

    if (filters.genre && filters.genre !== 'ANY') {
      results = results.filter(t => t.genre === filters.genre);
    }

    if (filters.decade && filters.decade !== 'ANY') {
      results = results.filter(t => t.decade === filters.decade);
    }

    if (filters.difficulty && filters.difficulty !== 'ANY') {
      results = results.filter(t =>
        t.difficulty && t.difficulty.toLowerCase() === filters.difficulty.toLowerCase()
      );
    }

    return results;
  }

  /**
   * 📊 Obtener estadísticas
   */
  getStats() {
    return {
      total: this.tracks.length,
      byGenre: this.groupBy(this.tracks, 'genre'),
      byDecade: this.groupBy(this.tracks, 'decade'),
      byDifficulty: this.groupBy(this.tracks, 'difficulty'),
      withQuestions: this.tracks.filter(t => t.questions).length,
      withAudio: this.tracks.filter(t => t.hasAudio).length,
      // ✅ NUEVO: Incluir estado de tracks usados
      usedTracks: this.getUsedTracksStatus()
    };
  }

  /**
   * 📊 Estadísticas de un pool filtrado
   */
  getPoolStats(filters = {}) {
    const pool = this.searchTracks(filters);

    return {
      total: pool.length,
      byGenre: this.groupBy(pool, 'genre'),
      byDecade: this.groupBy(pool, 'decade'),
      byDifficulty: this.groupBy(pool, 'difficulty')
    };
  }

  /**
   * 🔧 Helper: Agrupar por campo
   */
  groupBy(array, key) {
    return array.reduce((result, item) => {
      const value = item[key] || 'Unknown';
      result[value] = (result[value] || 0) + 1;
      return result;
    }, {});
  }

  /**
   * 🔄 Recargar tracks
   */
  reload() {
    console.log('🔄 Recargando tracks...');
    this.loadTracks();
    // También resetear usados al recargar
    this.resetUsedTracks();
  }

  /**
   * ✅ Validar datos de un track
   */
  validateTrackData(track) {
    const errors = [];
    const warnings = [];

    if (!track.id) errors.push('Falta ID');
    if (!track.title) errors.push('Falta título');
    if (!track.artist) errors.push('Falta artista');
    if (!track.genre) warnings.push('Falta género');
    if (!track.decade) warnings.push('Falta década');
    if (!track.difficulty) warnings.push('Falta dificultad');
    if (!track.questions) warnings.push('Faltan preguntas');

    return {
      isValid: errors.length === 0,
      errors,
      warnings
    };
  }

  /**
   * 🏥 Health check
   */
  async healthCheck() {
    return {
      status: this.tracks.length > 0 ? 'healthy' : 'error',
      totalTracks: this.tracks.length,
      hasData: this.tracks.length > 0,
      distribution: {
        genres: Object.keys(this.groupBy(this.tracks, 'genre')).length,
        decades: Object.keys(this.groupBy(this.tracks, 'decade')).length,
        difficulties: Object.keys(this.groupBy(this.tracks, 'difficulty')).length
      },
      // ✅ NUEVO
      usedTracks: this.getUsedTracksStatus()
    };
  }
}

// Exportar como singleton
module.exports = new TrackService();