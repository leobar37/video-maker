# Protocolo de targets: traer videos de máquinas remotas

El repo sabe **dónde viven tus videos** (`config/targets.json`) y los trae por
SSH/rsync para trabajarlos con el pipeline de clips. Hoy el target es la Mac
(`host: mac`, alias de `~/.ssh/config`, Tailscale). Caso típico: grabás o
guardás un video en `~/Movies` de la Mac y lo trabajás acá sin copiar a mano.

## Comandos

```bash
bun run targets:scan            # detectar videos recientes que aún no están acá
bun run targets:pull            # traerlos a imports/<target>/ y LIBERAR el remoto
bun run targets:transcribe      # whisper local → <video>.transcript.{json,md}
bun run targets:pull --dry-run  # simular sin copiar ni borrar
bun run targets:pull --all      # ignorar la ventana de recencia
bun run targets:pull --since 30 # ventana de 30 días
bun run targets:pull --keep-remote  # traer SIN borrar la copia remota
bun run targets:transcribe --file dos       # transcribir por fragmento de nombre
bun run targets:scan --target mac --json   # salida máquina (para agentes)
```

`scan` es **solo lectura** sobre el remoto (`ssh` + `find` + `stat`); muestra qué
es nuevo y qué ya está importado. `pull` copia con
`rsync -a --partial --ignore-existing`: incremental, **nunca pisa** un archivo
local y no borra nada en ningún lado.

## Config (`config/targets.json`)

| Campo | Qué controla |
|---|---|
| `destination` | raíz local de importación (default `imports/`) |
| `targets[].id` | prefijo de la ruta local (`imports/mac/...`) |
| `targets[].host` | alias SSH (debe existir en `~/.ssh/config`) |
| `targets[].roots` | carpetas remotas relativas al home (`Movies` = Finder "Videos") |
| `targets[].extensions` | qué se considera video (`.mp4`, `.mov`, ...) |
| `targets[].exclude` | carpetas que se podan (`CapCut`, `CacheClip`, `TV`, ...) |
| `targets[].recentWindowDays` | ventana de "recién guardado" (default 7) |
| `targets[].minSizeMb` | ruido mínimo a ignorar |

Para agregar una máquina: alias SSH + nueva entrada en `targets`. Nada más.

## Manifiesto

Cada archivo traído queda en `imports/manifest.json` con `durationSec`,
`width`×`height` y codec (ffprobe local). Así se decide qué cortar sin
re-inspeccionar, y sirve como registro de qué ya se importó y cuándo.

## Project-first content workspace (`targets:player`)

`bun run targets:player` (alias of `dashboard:dev`) runs the single TanStack
dashboard in `apps/dashboard`. Its UI is entirely English:

The home screen is **Projects**, with **Overview · Video · Content** inside
each project. A written idea needs no recording. Imported recordings can be
associated with the same project; unassigned imports remain an inline
disclosure, not another primary navigation area.

Within Video: **Original → Full-length edit → Clips → Publish**. Opening a
source preserves its exact SHA-256 identity and thumbnail.
2. **Original:** play and seek the unchanged recording; the transcript is in
   the compact review pane. No captions are burned in by default.
3. **Full-length edit:** the agent proposes/reviews cuts and exports from the
   conversation. Manual pause discovery, in/out, undo and Remotion preview
   remain under **Advanced editing**. The real clean MP4 preserves original
   framing/audio: no subtitles, effects, music, speed or loudness filters.
4. **Approve this edit:** a separate action after watching the exported file.
   This approval identifies the exact output hash; it is not a social post.
5. **Clips:** new cuts use only the current approved clean edition and its
   edited clock. Original-source clips are preserved as earlier watch-only
   artifacts, not presented as ready uploads.
6. **Publish:** review exact media/copy/accounts, prepare upload QA and digest,
   then explicitly publish through canonical `creator-*`/Zernio. Audio/format
   QA failures are surfaced; the clean master is never silently modified.
7. **Published:** top-level and nested creator receipts appear in history.
   Processing is not published; Check status performs a provider GET, never
   an uncertain resubmission.

Workflow, cuts, job states, clean editions, remapped transcripts and clip
lineage are persisted under `projects/<id>/editing/`. Originals and prior
publication journals remain unchanged. Pause suggestions need no paid AI
analysis and are not accepted automatically.

User-facing links use the verified Tailscale IPv4 and listener, never loopback.

### Agent-first protocol

The conversation is the control surface; the dashboard is the shared review
surface. No user form-filling is required to edit, export, choose a client
profile, write network-specific copy or prepare publication.

- `bun run vm video-status [--project <id>]` discovers source/edition/clip/job
  state. `video-transcript --project <id> --kind original|edition|clip
  [--artifact <id>]` gives the corresponding clock, not an invented transcript.
- `video-suggest`, `video-cuts --file <ranges.json>`, `video-export --revision
  <id>` and `video-clip --edition <id> --start <seconds> --end <seconds>
  --title <title>` use the exact same services as the dashboard. All take
  `--project <id>`. Cuts need explicit review; manual speech removal needs
  `confirmedSpeech:true`. Never silently accept every suggestion.
- Exports wait by default and return **job + direct Tailscale `.mp4`,
  download, review and transcript links + SHA-256**. `--async` returns the job
  instead. A missing Tailscale address, loopback-only listener, failed render
  or changed bytes is an error, not a fabricated link. `video-links` retrieves
  an existing exact output. Downloads stream the complete file.
- `video-approve --project <id> --edition <id> --confirm` is only run after
  the user approves that edit in the conversation or dashboard.
- `video-profiles` lists configured client presets; `video-profile --project
  <id> --preset presets/<client>.json` pins the explicit profile and account
  identities. There is no implicit brand/account fallback.
- `video-copy --project <id> --kind edition|clip --artifact <id> --file
  <copy.json>` stores `{accountIds:[...],platformContent:{youtube:
  {title,description,tags:[]},tiktok:{title,description,tags:[]},...}}`.
  Each network keeps its own text/title. The dashboard shows these drafts.
- `video-prepare` with the same project/kind/artifact runs local publishing
  QA and pins exact media, copy, profile and accounts. It **does not publish**.
  `video-publish --project <id> --publication <id> --digest <digest> --confirm`
  requires explicit final user approval and uses only canonical Zernio.
  Profile/copy/edit changes invalidate readiness. `video-check` reconciles
  an existing attempt; uncertain/pending submissions are never retried.
- Feedback is persisted with an optional timestamp. `video-feedback
  --project <id>` reads it; `video-note --project <id> --text <text>` records
  conversation feedback. No background agent is silently launched.

All commands support offline `--plan`: no network, writes or credential
lookups. Machine-local API transport is internal only; links returned for
review must be verified Tailscale URLs.


## Content-project agent protocol

The agent creates and adapts content from conversation plus the saved brief;
these commands do not launch a second autonomous model or promise virality.
Projects use canonical Studio `projects/<id>/project.json`; editorial state,
context revisions, content revisions, assets and publication records live
under `projects/<id>/editorial/`. Existing `editing/` trees and receipts remain
unchanged. A project can have zero, one or several recordings.

- `bun run vm content-project-create --id <id> --name <name> --idea <text>`
  creates an idea-first project. `content-project-open --project <id>` adopts
  an existing recording/Studio project. `content-project-list` and
  `content-project-show --project <id>` retrieve the same dashboard data.
- `content-context --project <id>` returns the brief, decisions, references,
  raw/corrected transcripts, source seals, pieces and feedback. With
  `--file <patch.json>`, it saves a new immutable context revision. Corrections
  require exact source text, clock, artifact and explicit approval; never
  rewrite original transcripts. New/changed transcripts require a new seal.
- `content-source --project <id> --video <videoId>` or `--key <target/root/path>`
  associates one exact recording. `content-profile --project <id> --preset
  presets/<client>.json` pins an explicit profile; an already explicitly
  selected legacy profile carries over for the same video/project ID.
  New idea projects have no implicit brand or account.
- `content-image --project <id> --file <descriptor.json>` attaches a safe
  bitmap (`descriptor.file`) or renders a local graphic (`headline`, optional
  `support`, `altText`, `platforms`). PNG/JPEG/WebP only; no remote fetch,
  SVG attachments or unapproved paid generation. Default `fit: contain`
  preserves the source; explicit cover/focus can crop. Exact per-network
  renders, editable graphic sources, recipes and hashes remain available.
- `content-draft --project <id> --file <draft.json>` stores an independent
  piece (`pieceId`, `title`, `intent`, `citations`, `variants`). Each network
  variant retains its exact format, hook/body/CTA/hashtags, ordered image IDs
  and adaptation rationale. Native X threads use complete ordered `thread`
  entries, including the root; put images on their actual entries. No
  standalone unrelated posts masquerade as a thread.
- `content-render --project <id> --file <recipe.json>` makes a separate
  finished short-form MP4 from an existing approved clean-derived clip.
  Crop/blur, captions and audio normalization are explicit. Clean masters
  and cut-only clips are not modified; caption words/clock are frozen and
  SHA-bound. `content-links` and `content-transcript` retrieve verified
  output links and the corresponding transcript.
- `content-note`, `content-feedback` and `content-resolve` persist/read/resolve
  project or piece feedback, including optional timestamps and revision
  evidence. Resolving a note never rewrites its original text or old revisions.
  Open relevant feedback blocks publication.
- `content-prepare --project <id> --piece <id> --revision <id> --accounts <ids>`
  runs local QA for exact selected adaptations and returns the review digest.
  It does not publish or upload. The existing canonical creator engine is
  used per destination for text, images, native X threads and video.
- `content-publish --project <id> --publication <id> --digest <digest> --confirm`
  requires explicit user approval. Copy/context/profile/media changes invalidate
  readiness. Idempotency is stable per destination, independent of account-set
  selection; already attempted destinations must not receive duplicate submits.
  `content-check` reconciles all destinations, including not-started ones;
  partial/processing/uncertain operations are never called fully published.
  Existing provider receipts remain immutable through later revisions.

All descriptors are JSON input files, not attachment files themselves. Every
command honors offline `--plan`, and dangerous POSTs are never automatically
retried. User-facing result/download/review/transcript URLs use verified
Tailscale, not machine-local transport. X publication requires an actual
configured account; YouTube/TikTok nonvideo and Instagram text-only are blocked
rather than pretending unsupported delivery worked.

## Reglas duras

- `scan` nunca escribe, ni local ni remoto.
- **Traer ⇒ borrar**: `pull` elimina el archivo del remoto SOLO después de
  verificar que la copia local coincide en tamaño con lo medido en el remoto.
  Un `rm` puntual por ruta exacta; nunca recursivo, nunca por patrón.
  `--keep-remote` conserva la copia remota si algún día hace falta.
- `pull` no re-descarga lo que ya existe (`--ignore-existing`); si re-renderizaste
  un video con el mismo nombre, borra el local primero o usa `--since` después.
- Los archivos ya importados que sigan en el remoto también se liberan en el
  próximo `pull`: el estado converge a "una sola copia, en el repo".
- Fallas parciales no abortan el lote: cada archivo intenta solo y el exit code
  es 1 si algo falló; el manifiesto solo registra lo confirmado.
- Las credenciales viven en `~/.ssh/config` (BatchMode, key ed25519); el script
  no pide ni guarda secretos.

## Transcripción (`targets:transcribe`)

Whisper **local** (gratis, offline, modelo `base`, word timestamps) reutilizando
la misma función canónica del pipeline de clips. Para cada video del manifiesto
sin transcript genera, junto al video:

- `<video>.transcript.json` — documento canónico (`schemaVersion 1`, `words[]`
  en el reloj del source; sirve para `clip-cut` / selección).
- `<video>.transcript.md` — legible: párrafos agrupados por pausas > 1.5 s o fin
  de oración, cada uno con marca `[mm:ss]` para entender el contenido sin reproducir.

El manifiesto registra `transcript: { jsonPath, mdPath, language, words }`, así
que re-ejecutar `targets:transcribe` solo procesa lo pendiente (`--language es`
fija el idioma; default: auto-detección).
