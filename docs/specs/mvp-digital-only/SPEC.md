# Feature: MVP Digital-Only (Streaming) + In-Game Navigation Safety

- **Status:** Draft
- **Owner:** HITBACK product/engineering
- **Created:** 2026-12-10
- **Related issue/PR:** none

## Problem

El MVP se jugará sin cartas físicas. Hoy el setup obliga a elegir entre 💿 Vinilo (physical) y 📡 Streaming (digital), lo que expone un modo que no se puede operar en MVP y genera confusión. Además, durante una partida la bottom navigation (FloatingDock) sigue visible y permite salir de la pantalla de juego por accidente, causando confusión y riesgo de pérdida de contexto/estado.

## Users and context

- Game Master (GM) en un solo dispositivo (iOS/Android) con 2–8 jugadores.
- Flujo: setup → partida (rondas/reveal/backstage) → fin de partida.
- MVP: solo modo 📡 Streaming (digital), sin cartas físicas.

## Current behavior

- `hitback/app/(tabs)/setup-game.tsx`: el usuario debe elegir `playMode` (`physical` | `digital`) para poder iniciar; ambos están habilitados.
- `hitback/services/GameSessionService.ts` envía `playMode` al backend; backend lo requiere (`POST /api/v2/game/session`).
- Backend (`server/services/GameSessionService.js`) soporta `physical` y `digital`; sesiones antiguas se restauran como `physical` (`restoreSession`).
- En Streaming, las Reaction Cards salen por backstage (mazo server-side). En Vinilo, el GM registra cartas del mazo físico (picker manual).
- `hitback/app/(tabs)/_layout.tsx` usa `FloatingDockTabBar` en todas las tabs, incluida `game`.
- `hitback/components/tabs_components/FloatingDockTabBar.tsx` no oculta la barra por ruta; en la pantalla `game` la navegación inferior queda visible y permite salir de la partida.

## Desired behavior

### A. Seguridad de navegación en partida (prerrequisito UX)
- Al estar en la pantalla `game`, la bottom navigation queda oculta.
- El usuario no puede salir accidentalmente de la partida tocando tabs.
- La salida de la partida se hace solo por los controles propios del flujo de juego (fin de juego / volver al menú) o acciones explícitas ya existentes.
- En las demás tabs (`index`, `setup-game`, `settings`, `help`) la bottom navigation se mantiene visible y funciona igual.

### B. MVP solo digital
- El setup no ofrece Vinilo; el modo queda fijado a `digital` (Streaming) por defecto.
- El usuario puede iniciar partida sin elegir modo manualmente (el modo es implícito/digital).
- Se crea la sesión siempre con `config.playMode = 'digital'`.
- No se muestra el picker manual de Reaction Cards propio de Vinilo durante la partida MVP.
- Flujo de backstage digital intacto: reveal en 3/6/9/12/15/18 otorga carta, se muestra escena, se ejecuta al pulsar "Continuar" (o sola al pasar de ronda) y se sincroniza.
- Con <3 jugadores, FEATURING/RECORD_DEAL/DUEL/ALLIANCE no se reparten ni se pueden aplicar (comportamiento ya existente; se mantiene).
- Compatibilidad: backend sigue aceptando `physical` para sesiones existentes/compatibilidad; no se elimina soporte server-side.

### Estados / errores
- Si falla la creación de sesión, se muestra error y no se navega a partida (comportamiento actual).
- Si no hay 2+ jugadores, el botón de iniciar sigue deshabilitado.

## Scope

### In scope

- Ocultar `FloatingDockTabBar` en la ruta `game`.
- Fijar `playMode` a `digital` en setup y ocultar/deshabilitar selector de Vinilo.
- Ajustar textos i18n del setup si queda modo implícito.
- Verificación de flujo digital end-to-end y de que no aparece picker manual de Vinilo.
- Actualizar spec/docs con decisión MVP (digital-only).

### Out of scope

- Eliminar soporte `physical` del backend o de la persistencia.
- Implementar cartas nuevas fuera de las ya existentes (STAGE_DIVE, ONE_HIT_WONDER, HEADLINER).
- Rediseño visual completo del setup o del game screen.
- Rework de navegación a rutas fuera de tabs.

## Data ownership and lifecycle

| Data | Owner | Session scope | Persistence/lifecycle |
| --- | --- | --- | --- |
| `config.playMode` | Backend (validado) / Expo (origen) | sesión | persiste en snapshot de sesión |
| Rutas/boardPosition/fans/score | Backend | sesión/jugador | snapshot persistente |
| `backstageDeck` / `lastBackstageCard` | Backend | sesión (digital) | secreto, no expuesto; persiste en snapshot |
| `backstageCard` pendiente | Backend | sesión (digital) | temporal hasta "Continuar" o `nextRound`, que la ejecuta sola |
| UI de navegación (tab bar visible) | Expo | pantalla | estado de navegación, no persistente |

## API and contracts

No cambia el contrato HTTP. Se mantiene:

| Method | Path | Request | Success response | Error behavior |
| --- | --- | --- | --- | --- |
| POST | `/api/v2/game/session` | incluye `config.playMode` (`'digital'` desde setup MVP) | sesión creada | 400 si falta/invalid playMode |
| POST | `/api/v2/game/session/:id/reveal` | winner/tokens | `results.backstage` cuando aplica (digital) | error sin mutación parcial |
| POST | `/api/v2/game/session/:id/reaction-cards/apply` | card + source/target | efecto aplicado, `backstageCard` limpiada | 400 si carta no coincide / insuf. jugadores |

- IDs de jugador: seguir mapeando local↔backend con `getBackendPlayerId()`.
- `playMode` sigue siendo requerido por backend; el cliente MVP envía siempre `digital`.

## Acceptance criteria

- [ ] Dado que el GM está en la pantalla de juego, cuando mira/interactúa, entonces no ve la bottom navigation y no puede cambiar de tab por accidente.
- [ ] Dado que el GM está en Home/Setup/Settings/Help, la bottom navigation se muestra y funciona normalmente.
- [ ] Dado un setup MVP, cuando el GM configura jugadores, entonces no se muestra la opción Vinilo y puede iniciar sin seleccionar modo.
- [ ] Dado un inicio de partida MVP, cuando se crea la sesión, entonces `config.playMode` es `digital`.
- [ ] Dado un reveal en Streaming que cae en backstage, cuando el ganador aterriza, entonces se muestra la carta de backstage y su efecto se ejecuta al pulsar "Continuar"; no se puede descartar.
- [ ] Dado 2 jugadores, cuando se juega en digital, entonces FEATURING/RECORD_DEAL/DUEL/ALLIANCE no se reparten ni se pueden aplicar.
- [ ] Dado una sesión antigua `physical` restaurada (compatibilidad), el backend la sigue aceptando (sin romper recuperación).
- [ ] Errores de red/validación no corrompen estado local ni la sesión.

## Test plan

### Automated

- Server: `npm test -- --runInBand __tests__/services/BackstageDeck.test.js __tests__/services/GameSessionService.test.js __tests__/integration/expoApi.test.js` (regresión backstage/REACTION_DEAL).
- Expo: `npx tsc --noEmit`.
- Expo: `npm run test:tour-locales`.
- (Si se agrega test de setup) componente/unit: setup crea sesión con `playMode: 'digital'` sin selector físico.

### Manual/device

- iOS/Android: iniciar partida desde setup (sin elegir Vinilo) → confirmar sesión digital.
- iOS/Android: durante juego, verificar que no aparece bottom nav y no hay navegación accidental.
- iOS/Android: flujo digital completo (reveal→backstage→aplicar carta con objetivo, incl. RECORD_DEAL con 3+ jugadores).
- iOS/Android: partida con 2 jugadores (no salen cartas partner-required).
- Recuperar sesión activa tras cerrar/reabrir app.

## Implementation plan

- [x] UX: ocultar tab bar en ruta `game` (Expo).
- [x] Expo setup: fijar `playMode='digital'` y ocultar selector Vinilo.
- [x] Expo: revisar picker/manual Vinilo no visible en flujo MVP (sin selector; flujo digital mantiene backstage).
- [x] i18n: se reutiliza copy existente de Streaming (sin cambios de keys).
- [x] Tests/tsc/locales (tsc + tour-locales).
- [ ] Docs/spec actualizadas con resultado de verificación.

## Risks and unresolved decisions

- Decisión UX tomada: ocultar bottom nav en `game` (en vez de confirm dialog) para evitar salidas accidentales y simplificar MVP.
- Confirmar si se quiere ocultar Vinilo totalmente o mostrarlo deshabilitado con etiqueta “próximamente” (recomendado MVP: ocultarlo).
- Lint bloqueado por entorno (ESLint 10) según notas previas; no bloquea lógica pero sí el gate completo.
- Docs raíz (`/specs`, `BACKSTAGE.md`, `ReactionCardRules.md`) no están en git repo; mantener copias en `hitback/docs/specs` y `server/docs/specs` sincronizadas.

## Verification results

| Command/check | Result | Notes |
| --- | --- | --- |
| `cd server && npm test -- --runInBand __tests__/services/BackstageDeck.test.js __tests__/services/GameSessionService.test.js __tests__/integration/expoApi.test.js` | ✅ | 34 tests passed (regresión previa) |
| `cd server && npm test -- --runInBand` | ✅ | 8 suites, 114 tests passed (regresión previa) |
| `cd hitback && npx tsc --noEmit` | ✅ | pasa tras nav + setup MVP |
| `cd hitback && npm run test:tour-locales` | ✅ | 3 passed |
| Manual iOS/Android digital-only | ⏳ | pendiente |
