# Plan · Experiencia de edición y publicación en el dashboard de clips

> Superseded by `source-first-video-recovery.md` following the user's corrected workflow: Mac original → reviewed cut-only full-length edit → clips from that approved edit → Zernio publication. The long master must contain no subtitles, overlays, or music. Paid AI analysis and captioned Remotion renders are not prerequisites for this recovery.

## Goal

- id: G-001
- title: El operador ve, entiende, edita y publica sus videos sin jerga ni pasos ciegos
- end_state: Desde `/projects/vlog-clips-tt`, el operador (1) ve procedencia de cada video, (2) reproduce source/imports con subtítulos visibles, (3) ve sus clips crudos Y sus clips editados (render con captions del preset), (4) publica a TikTok con Zernio desde un solo flujo etiquetado en español, y (5) tiene un feed `/publications` con el historial canónico; todo verificado con los comandos de la sección Verificación.
- verification: `bun test packages/dashboard` + build del app + scenario manual documentado (steps 1-6 abajo).
- deliverables: dashboard reetiquetado, endpoint VTT, feed /publications, acción "Renderizar edición final", player Remotion embebido, docs.

## Contexto (lo que disparó este plan)

El operador no distingue qué es un "candidato", no ve subtítulos, no sabe qué imports
pertenecen a qué proyecto, no hay feed de publicaciones, no puede publicar con
confianza por Zernio, y lo que el dashboard llama clip es el CORTE crudo
(`clip-cut`), no la edición final (composición Remotion con `WordSubtitles` del
preset). El editor al que está acostumbrado (screenshot con Remotion Player)
muestra escenas editadas; este dashboard solo mostraba crudos.

## Fase A · Lenguaje, procedencia, subtítulos y feed (solo dashboard)

1. **Reetiquetar sin jerga** (`apps/dashboard`): "candidatos" → "Clips de la
   sesión"; estados con leyenda permanente al pie del nav (`borrador → listo
   para publicar → publicado`; `incierto = no sabemos, no se reintenta`). Archivos:
   `src/routes/projects.tsx`, `projects.$projectId.tsx`, `features/shared/shell.tsx`.
2. **Procedencia import ↔ proyecto**: en la ficha del source, inferir el import
   por basename (`source.mp4` del manifest vs `imports/manifest.json`) y mostrar
   "Traído de: mac/Movies/video/vide-vlog-1.mp4 · 10:29". A mediano plazo,
   `clip-cut` escribirá `provenance.importId`; hoy se infiere y se etiqueta como
   inferido (`packages/dashboard/src/clips.ts`).
3. **Subtítulos en el player**: endpoint `/api/vtt?clip=|import=` que genera
   WebVTT desde `words.json`/`.transcript.json` (pkg `@videomaker/schemas` ya
   tipa las words) y `<track src>` en los `<video>` de source/imports/clips
   (los clips crudos ya traen subs quemados; el track es para source/imports).
4. **Feed `/publications`**: renombrar `/publishing` → `/publications` y poblarlo
   desde evidencia canónica: leer `projects/*/creator/*/publication/intents/*.result.json`
   + `statusCreator` (solo GET) y listar por fecha: proyecto, clip, plataforma,
   estado (`publicado/pending/falló/incierto`), link. Sin estados paralelos.

Verificación A: `bun test packages/dashboard` (nuevos tests: inferencia de
procedencia, generador VTT, feed desde fixtures de receipts); manual: VTT visible
en el player del source; leyenda visible; feed lista `tt-tesis` cuando exista
receipt.

## Fase B · Clips editados + player Remotion

1. **Dependencias**: instalar `remotion@4.0.496`, `@remotion/player@4.0.496`,
   `@remotion/bundler`, `@remotion/renderer` (peerDeps ya declarados por
   `@videomaker/motion-remotion`) en `apps/dashboard` y lo que requiera el
   render CLI. Stub de cliente ya existente cubre heavy deps; agregar
   `@remotion/player` al allowlist del browser (es client-safe).
2. **"Renderizar edición final" por clip**: tarea nueva del dashboard que, para
   cada rango aprobado, ejecute el pipeline existente de una escena
   (`clip-render`: 1080×1920@30, captions `WordSubtitles` del preset, parity
   still, QA) escribiendo `renders/clips/<id>.edited.mp4`. Prerrequisito:
   generar `clips/decisions.json` para los 3 rangos actuales (verbos
   `clip-propose`/`clip-decision` ya existen; el dashboard ofrecerá el botón que
   los corre con los rangos del clip).
   El panel muestra **Crudo** vs **Editado** y la publicación usa el EDITADO
   como `renders/final.mp4` del proyecto creator.
3. **Player Remotion embebido**: `<Player>` de `@remotion/player` en el panel
   de edición con una composición adapter (componente `ClipVertical` +
   `WordSubtitles` del preset, entrada: rango del clip + captions config),
   para PREVISUALIZAR la edición antes de renderizar. El render real sigue
   siendo el pipeline (no el browser).
4. **Publicar = editar → preparar → confirmar**: el estado del clip pasa a
   `borrador → editado → preparado (digest) → publicado`; `Preparar publicación`
   exige que exista el editado (bloquea con mensaje claro si no).

Verificación B: render de los 3 clips produce `.edited.mp4` + reports QA;
`<Player>` reproduce la composición con captions; prepare bloquea sin editado;
confirm publica el EDITADO (se verifica por hash en el intent).

## Fase C · Publicación clara por Zernio

1. Copys de acción en español sin ambigüedad: "Preparar (QA + digest)",
   "Publicar ahora en TikTok @theleonbar37", "¿Ya salió?" (status GET).
2. Panel muestra SIEMPRE: cuenta destino exacta, digest actual, fecha de cada
   intent, y la definición: "publicado = el proveedor confirma tu post en la
   red; pending = aceptado y en cola".
3. Errores/bloqueadores traducidos a causa + acción (p. ej. "falta QA: corre
   Preparar de nuevo").

Verificación C: scenario manual en `/publications` + panel; receipts reales
reflejados; ningún estado inventado por la UI.

## Orden y dependencias

- A es independiente y aterriza ya (etiquetas, VTT, feed).
- B depende de A (etiquetas) y agrega deps Remotion.
- C depende de B (publicar el editado).

## Verification (global)

1. `bun test packages/dashboard packages/schemas` con los nuevos tests.
2. `bun run --cwd apps/dashboard build && typecheck`.
3. Manual guiado (documentado en docs/targets.md): abrir proyecto → VTT en
   source → "Renderizar edición final" en un clip → previsualizar en el Player
   Remotion → Preparar → Confirmar → ver el post en `/publications` con link.
