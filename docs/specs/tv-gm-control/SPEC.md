# Feature: Streaming — la tele solo muestra, el GM lo maneja todo

- **Status:** Implemented (pendiente de verificar en una tele real y en la app)
- **Owner:** HITBACK
- **Created:** 2027-01-02
- **Related:** `specs/streaming-player-actions/SPEC.md`

## Problem

La tele tenía menú, idioma y botones que en una tele real no se pueden pulsar con comodidad.

## Desired behavior

1. `/tv` crea la sala sola. `/sala` redirige a `/tv`. Sin conexión reintenta cada 4 s.
2. La tele no tiene menú ni botones. Solo «Pulsa OK para activar el sonido» mientras el navegador lo bloquee.
3. Al recargar, vuelve sola a su sala. Si la partida terminó y el GM ya no está, abre una nueva.
4. El GM conecta con el QR de la tele (el mismo de los jugadores) o escribiendo el código.
5. La tele usa el idioma de la app del GM; antes de que entre, el suyo. No se guarda en la tele.
6. Al terminar, el GM pulsa «Otra partida»: misma sala, jugadores y música; marcador a cero, ruta nueva y partida ya empezada.
7. Si el GM vuelve al menú principal tras el final, la tele abre una sala nueva.
8. En la tele no se puede bajar la página: si el contenido no cabe, se reduce lo justo.

9. Cada mensaje de B-SIDE (entrada y remontada) dura 11 s en la tele; antes, 4,5 s. Pasar a las apuestas no lo corta; solo lo corta la canción.
10. Al remontar, los fallos seguidos de todos vuelven a cero. Quien ya estaba en B-SIDE lo conserva hasta que gane una ronda.
11. En la app del GM, «Jugadores» es un acordeón: abierto antes de empezar y cerrado durante la partida.
12. Toda acción del GM termina: si la conexión se corta a medias o el servidor tarda más de 20 s, sale un aviso y los botones vuelven a funcionar.

13. Si nadie acierta, la tele enseña la respuesta correcta en grande con el sonido de fallo, y el GM ve «Siguiente ronda». Si además alguien entra en B-SIDE, su pantalla espera 5 s.
14. «Mostrar la respuesta» sustituye a «Saltar esta ronda» y «Cerrar la ronda»: sirve cuando falta alguien por responder y conserva un acierto ya enviado.

15. Gana la primera respuesta correcta que llega al servidor. Todas las pantallas dicen quién más acertó y cuánto después; la tele lista el tiempo de cada jugador y cada móvil, el suyo.
16. El tiempo se mide en el servidor, al milisegundo, desde que se abre la pregunta (`elapsedMs`) y antes de guardar nada. Incluye lo que tarda la red de cada jugador. Solo se envía con la ronda resuelta.
17. Acertar sin ser el primero no cuenta como fallo: los fallos seguidos de ese jugador vuelven a cero. Si ya estaba en B-SIDE, sigue en él, porque el +1 es para quien gana la ronda.

## Out of scope

Temporizador para responder (previsto por el usuario): solo sabrá si ganó quien haya respondido.


Apps propias para teles, teles prioritarias (sin decidir) y soporte de navegadores de tele antiguos.

## API and contracts

| Canal | Contrato |
| --- | --- |
| WS `gm:play_again` `{ token, worldTourRoutes }` | Solo GM, con el token de la partida terminada. Responde `{ sessionId, capabilityToken }` de la nueva y emite `room:state`. Solo arranca una vez. |
| WS `gm:close_room` | Solo GM. Emite `room:closed` a la sala. |
| WS `gm:set_language` `{ language }` | Solo GM. `es`, `en` o `pl`. |
| WS `room:join` / `room:rejoin` (GM) | Aceptan `language`. |
| `publicState.language` | Idioma del GM o `null`. Vive en memoria; el GM lo reenvía al reconectar. |

La sala decide la partida: tele y móviles pueden reconectar con el `sessionId` anterior y entran en la actual; las acciones de los móviles conectados también van a la actual.

## Verification results

| Comprobación | Resultado |
| --- | --- |
| `server`: Jest completo | 238 pasan, 10 nuevos (`realtimeAnswers`, `StreamingReactionCards`) |
| `hitback`: `tsc`, `node --test scripts/*.test.cjs` | Pasan (12); `realtime-request.test.cjs` corta la conexión a media petición |
| `hitback`: `npm run lint` | No arranca: ESLint 10 incompatible con `eslint-plugin-react` |
| `web`: `tsc`, `vite build` | Pasan. El lint conserva avisos anteriores (`any`, bloques vacíos) |
| Navegador de escritorio, 1280×720, servidor real con canciones de prueba y sin base de datos | Sala automática, sonido bloqueado y OK, idioma, recarga, final, otra partida, cierre, caída del servidor y 8 jugadores |
| App del GM compilada para navegador, con móvil simulado | Stop Blast del GM completo, corte de conexión a media respuesta y acordeón |
| Cámara, app del GM en dispositivo, tele real, PostgreSQL y Deezer | No ejecutado |
