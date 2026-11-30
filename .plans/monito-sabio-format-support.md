# Plan — Formato «sketch de oficios con actor fijo» (referencia: El Monito Sabio)

> Modo `simple` (un archivo). No autorizado todavía como `structured`: si quieres
> fases rastreables con frontmatter y `phase-index.md`, pídemelo y lo promuevo.

## Goal

**Description.** Que `video-maker` pueda producir el formato analizado en
`docs/artifacts/monito-sabio/`: una serie de viñetas de ~20 s con **un actor fijo
reutilizable**, **audio nativo del clip** (diálogo con lip-sync, sin narrador TTS),
cortes de montaje configurables (corte seco / fundido a negro) y **subtítulo
quemado traducido** con estilo banda.

**End State (verificable).** En `/home/leobar37/code/video-maker`:

```bash
bun test packages/core packages/schemas packages/providers packages/cli packages/motion-remotion
bun run build
# y, con autorización y --spend-cap explícito, el piloto:
bun run vm qa projects/format-monkey-pilot
ffprobe -v error -show_entries stream=codec_type,duration -of csv projects/format-monkey-pilot/renders/*.mp4
```

exit 0, y el `ffprobe` del render reporta un stream de **audio** y una duración
**≥ 18 s** en una sola viñeta continua.

**Deliverables.**

- `packages/core` + `packages/schemas`: contrato de escena extendido (continuación
  de toma, tipo de transición, actor por referencia, estilo/subtítulo traducido).
- `packages/providers`: presets/capacidades de video con audio nativo + encadenado,
  y el helper puro de planificación de la cadena.
- `packages/cli`: `gen-media` capaz de materializar una toma larga; `assemble`
  aplicando transiciones y subtítulo traducido.
- `packages/motion-remotion`: transición por escena y variante de subtítulo «banda».
- `projects/format-monkey-pilot`: proyecto de una viñeta que prueba el formato.
- Actualización de `docs/artifacts/monito-sabio/format.json` (columna `status`).

**Definition of Done.** Los cuatro huecos del estudio quedan cerrados o
explícitamente descartados con motivo; el piloto rinde una viñeta ≥18 s con audio
nativo y subtítulo traducido; ningún test existente se rompe; el gasto del piloto
pasa por `paid-operation` con tope.

**Constraints / Must Not Change.**

- No romper el formato de `video.json` existente: todo campo nuevo es opcional con
  default equivalente al comportamiento actual (transición suave, escena sin
  continuación).
- No duplicar audio: `Film` sigue siendo el único dueño del audio.
- Credenciales y `paid-operation` intactos (env-first + Doppler, submit-once,
  `--spend-cap` obligatorio antes de gastar).
- Cualquier submit real exige autorización explícita del operador (no ejecutar el
  piloto pagado sin luz verde).

**Non-Goals.**

- Clonar la identidad o la voz del actor original (el piloto usa un actor propio).
- Atribuir el generador usado por el autor (sigue sin confirmarse).
- Un editor de video general; solo las transiciones y el subtítulo que el formato
  necesita.
- Reemplazar el pipeline de clips (`clip-*`), que resuelve otro problema (cortar
  material largo en clips virales), no reproducir un formato.

**Budget.** 4–6 sesiones de ejecución. Gasto real del piloto: una viñeta de ~20 s
con modelo de audio nativo (orden de magnitud $3–10 según preset); requiere
`--spend-cap` y autorización.

---

## Lo que ya existe (no tocar, reutilizar)

| Necesidad del formato | Pieza existente |
|---|---|
| N escenas con duración propia | `SceneConfig.durationHint` + `Film.tsx` |
| Diálogo actuado sin narrador | `SceneConfig.dialogue[]` + `core/src/gates.ts` |
| Referencias de personaje por escena | `characterRefs` + `VisualSystem.characters[].references` |
| Modelos con audio nativo | `fal-video-presets.ts`: `seedance-2.5-ref-exact`, `veo3.1-fast-i2v` |
| Gates/plan/ledger de gasto | `paid-operation`, `spend-ledger`, `--spend-cap` |
| Publicación vertical | `providers/zernio` + `vm publish` |

## Requisitos

- **FR-001** Una escena puede declarar una toma más larga que la duración máxima
  de un solo submit, y el pipeline la materializa como un plano continuo.
- **FR-002** El audio de la toma larga es el del clip generado (ambiente + voz),
  sin TTS de narración, y sin duplicarse en el render.
- **FR-003** Cada escena declara su transición de entrada (`cut`, `dip-to-black`,
  `soft`), con `soft` como default compatible.
- **FR-004** El pipeline puede quemar subtítulos traducidos a otro idioma, con una
  variante de estilo «banda oscura».
- **FR-005** Un actor se define una vez y se referencia por id desde cualquier
  proyecto.
- **FR-006** Ningún campo nuevo es obligatorio ni cambia el comportamiento actual
  por defecto.
- **FR-007** Todo gasto del piloto pasa por `paid-operation` con tope explícito.

## Fases

### P-001 · Toma continua con audio nativo (FR-001, FR-002, FR-006)

**Qué.** Extender `SceneFalVideo` para declarar una toma larga (p. ej.
`segments` o `continuationSeconds`) y que `gen-media` la construya encadenando
submits del preset: cada segmento toma el **último frame** del anterior como
frame inicial (o como `tailImage`, según lo que soporte el preset) y los
segmentos se concatenan conservando el audio.

**Áreas.** `packages/providers/src/media/fal-video-presets.ts` (declarar
capacidades reales: `supportsTailImage`, audio nativo, duración), `fal-video.ts`
(campo de último frame / extend), `packages/cli/src/pipeline/generate.ts`,
`packages/core/src/project.ts`, `packages/schemas/src/scene.ts`.

**Cuidado.** Los presets con audio nativo hoy declaran `supportsTailImage: false`;
el encadenado con audio **no es trivial** (la costura de voz). Antes de codificar,
verificar en la doc del endpoint de fal si existe un modo *extend*/continuación
nativo; si no lo hay, decidir entre (a) encadenar por último frame aceptando la
costura, o (b) limitar la viñeta a la duración máxima del preset y ajustar el guion.

**Validación.** Tests unitarios del planificador de cadena (puro, sin red) +
`bun test packages/providers packages/cli packages/core packages/schemas` +
`bun run build`.

### P-002 · Transiciones de montaje (FR-003, FR-006)

**Qué.** Añadir transición por escena (`cut` | `dip-to-black` | `soft`) y
propagarla de `video.json` a `Film`. `soft` reproduce la rampa actual.

**Áreas.** `packages/core/src/project.ts`, `packages/schemas/src/scene.ts` (si
aplica), `packages/motion-remotion/src/Film.tsx` y `types.ts`,
`packages/cli/src/pipeline/assemble.ts` (`buildFilmProps`).

**Validación.** `bun test packages/motion-remotion packages/cli` + `bun run build`.
Chequeo de que un proyecto sin el campo nuevo rinde idéntico (test de regresión de
props).

### P-003 · Subtítulo traducido con estilo banda (FR-004, FR-006)

**Qué.** Paso de traducción del texto de subtítulo (es→en en el piloto) y una
variante de estilo de subtítulo tipo «banda oscura», sin tocar el estilo de marca
por defecto.

**Áreas.** `packages/motion-remotion/src/Subtitles.tsx` (+ variante de estilo),
`packages/cli/src/pipeline/assemble.ts` para cablear la traducción, y el seam de
proveedor que corresponda (reutilizar `typesafe`/TTS existente o dejar la
traducción como artefacto de entrada del proyecto, sin llamada nueva).

**Decisión a resolver.** Traducción automática (coste/credencial nueva) vs
traducción como archivo de entrada (`script/translations.json`). **Preferido:**
archivo de entrada para el piloto; automática después si se justifica.

**Validación.** `bun test packages/motion-remotion packages/cli` + `bun run build`.

### P-004 · Actor reutilizable (FR-005, FR-006)

**Qué.** Registrar un actor (referencias de imágenes + nombre) una vez y
referenciarlo por id desde `video.json`.

**Áreas.** `packages/core/src/project.ts` (`VisualSystem`), `packages/schemas`,
`packages/cli/src/specs/inspect.ts` (validar que el actor referenciado existe),
`presets/` o un directorio de cast.

**Validación.** Tests de resolución (actor existente/inexistente) + `bun run build`.
Sin red.

### P-005 · Piloto end-to-end de una viñeta (FR-001..FR-007)

**Qué.** Crear `projects/format-monkey-pilot`: una viñeta de ~20 s con actor
propio, diálogo en español, audio nativo, corte seco y subtítulo traducido; correr
`gen-media` → `assemble` → `qa`.

**Gate.** Requiere autorización explícita y `--spend-cap`. No se ejecuta como
parte de este plan sin luz verde.

**Validación.** `bun run vm qa projects/format-monkey-pilot` exit 0; `ffprobe`
reporta audio presente y duración ≥18 s; el `format.json` del estudio se actualiza
con el estado real de cada capa.

---

## Riesgos

- **Costura de audio en la toma larga (alto).** Es el hueco técnico central; puede
  forzar viñetas más cortas. Mitigación: P-001 empieza con una verificación de
  capacidades reales del endpoint antes de escribir código.
- **Precios/endpoints de fal cambian (medio).** Los presets llevan snapshot de
  fecha; reverificar antes de cualquier submit.
- **Traducción automática introduce credencial nueva (bajo).** Preferimos archivo
  de entrada.
- **Regresión de props de render (bajo).** Todo campo nuevo es opcional con default
  actual; se cubre con test de regresión en P-002.

## Open Questions

1. ¿Existe hoy en fal un modo *extend*/continuación con audio nativo para Veo 3.1 o
   Seedance? Define si P-001 es encadenado propio o llamada a un modo nativo.
2. ¿El actor del piloto debe ser un animal fotorrealista o vale otro registro
   (persona, objeto) para probar el pipeline sin competir con la referencia?
3. ¿Viñetas de ~20 s de una sola toma, o 2 tomas de ~10 s con corte seco interno
   (que el original no usa)? Afecta el diseño de P-001.
4. ¿El piloto va a un proyecto real de cliente o queda como fixture local?

## Evidencia

Estudio base: `docs/artifacts/monito-sabio/index.html` ·
`format.json` (mapeo capa→pipeline) · `manifest.json`, `review-coverage.json`,
`validation.json`, `profile-inventory.json`.

## Nota de alcance

Este plan **no** modifica código todavía. No se ejecutó ninguna operación pagada.
El estudio (`docs/artifacts/monito-sabio/`) es local y está gitignored por diseño.
