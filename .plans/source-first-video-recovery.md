# Source-first video editing recovery

## Goal

- **ID:** G-001
- **Status:** implemented and verified. User media remains uncut until the user reviews and accepts removal ranges.
- **User outcome:** A video imported from the Mac is watchable as an unchanged original, becomes a reviewed full-length cut-only edit, and only then becomes the source of short clips. The user reviews and publishes the intended media through Zernio and sees verified history.
- **Observable end state:** Both existing Mac videos appear as first-class video projects even before clips exist. A reviewed edit exports a real full-length clean MP4 without subtitles, overlays, added music, cropping, or silence-normalization tricks. A newly generated clip records the SHA-256 and revision ID of that approved clean MP4. Old raw-source clips cannot accidentally be published as new clean-source clips.
- **Verification owner:** The implementation owner runs the focused model, FFmpeg, and browser scenarios below after integrating the feature. No real social-media POST is part of implementation verification.

This plan supersedes `.plans/clip-dashboard-editing-ux.md` wherever it describes captioned Remotion clips as the missing edit or requires paid editorial analysis for ordinary pause cleanup. The user's correction is authoritative: **edit the long video first; clip the cleaned long video second.**

## Verified findings

1. `imports/manifest.json` contains `video/vide-vlog-1.mp4` (629.9 s) and `video/demo-climer.mp4` (291 s), including local paths and original transcripts. The original vlog is H.264, 3324×2160, 30/1 fps, one AAC audio stream at 48 kHz (ffprobe checked).
2. `packages/dashboard/src/clips.ts::loadProject` currently requires `renders/clips/manifest.json`; `listProjects` omits projects with zero clips. This is why the dashboard starts with clips rather than with videos.
3. Import/source matching in that service uses file size or basename. It is a hint, not trustworthy editing provenance.
4. The three files in `projects/vlog-clips-tt/renders/clips/manifest.json` were cut directly from `clips/source.mp4`. They are not descendants of a cleaned full-length edition. `clips/reviews.json` marks them prepared but contains no provider results.
5. `projects/vlog-agentes/publication/intents/1f4126c069e86eb5c652e3351bd621c9be0ebc3c6d90b02b29056cdacbf69589.result.json` records an existing published YouTube video. The current feed scans only nested `projects/*/creator/*` and therefore misses this top-level creator project.
6. Local cut-only primitives already exist:
   - `packages/cli/src/pipeline/clip-cut.ts`: `buildSilenceArgs`, `parseSilenceDetect`, `runClipCut`; subtitle burn-in is optional when no words are passed.
   - `projects/videos-editing/scripts/prepare-edit.ts`: measured-silence interior cuts, retained ranges, frame-exact output mapping, remapped words, segment encoding and continuous-body assembly. Treat this as an algorithm reference; do not import/run its top-level project script or copy its motion, source-specific constants, vertical scaling, or automatic range-dropping behavior.
   - `packages/core/src/hash.ts`: `sha256File` and `sha256Json`.
   - `packages/cli/src/creator/model.ts`: `localPath`, `noSymlinks`, immutable preset identity and digest helpers.
7. `runClipCut` currently shifts boundaries, may cap duration by truncation, and writes to `<projectDir>/renders/clips`. A dashboard-reviewed range must not silently change or clip a sentence after approval.
8. The current server app can copy raw media over a creator project's final file during preparation. Recovery must prevent overwriting any project with durable publication intents.

## The product experience

### One library, one workspace per video

Global navigation contains only **My videos** and **Published**. Publishing readiness is also visible inside each video project; no global list implies that an old source-based clip is ready. Imports and internal project IDs are implementation details, not user navigation.

Each library card shows a real thumbnail, human title, original duration, source label `From Mac`, full-edit status, number of current-edition clips, and actual publication status. Every imported video gets a card, including videos with no transcript or no clips. Clicking opens the same workspace.

Workspace steps (persistent URLs, English labels):

`Original  →  Full-length edit  →  Clips  →  Publish`

A single primary player occupies the central column; only the controls for the current step appear beside/below it. Transcript is a collapsible review aid. Never label a settings preview as an exported video.

### Original

- Play the unchanged imported file, preserving the recorded framing and audio.
- Show explicit Mac source path, imported date, duration and transcript availability.
- Actions: `Start editing`, `View transcript` (optional display track; off by default).
- The source file is immutable throughout this workflow.

### Full-length edit

- Show timeline, current playhead, editable in/out selection, removed ranges and resulting duration.
- Actions: `Find pauses`, `Mark in`, `Mark out`, `Remove selection`, `Undo`, `Preview cuts`, `Export clean video`.
- Pause detection proposes cuts; each row has its original in/out times, time saved, surrounding playback and `Keep this pause` / `Remove this pause`. No suggestion is accepted automatically.
- Manual content cuts are permitted. A selection crossing speech shows `This cut includes speech — review both edges`; it requires explicit confirmation. ASR timing alone never authorizes an automatic cut.
- The preview is a virtual keep-range timeline; its badge says `Unsaved cut preview`. The export is a separate real file with a badge `Clean full-length video` and button `Approve this edit`.
- This export contains only reviewed removals. **No burned subtitles, optional subtitle stream, captions, motion graphics, intro, outro, crop, vertical conversion, added audio, tempo change, or loudness filter.** Preserve the source dimensions, frame rate, channels and sample rate. H.264/AAC encoding is acceptable container/codec work, not a new visual edit.

### Clips

- Disabled until a clean full-length edition passes render QA and the user clicks `Approve this edit`.
- The player and transcript here use the approved clean video and its edited clock, not the original file.
- Actions: mark in/out, enter clip title, `Create clip`, `Review clip`. Automatic paid ranking is optional and is not a prerequisite.
- Show `Cut from Full edit vN` with a link to that approved edition. The default is a cut-only clip; vertical framing and subtitles are separate explicit opt-ins. None are burned into the full-length master.
- Framing/subtitle settings appear only on the selected short clip, not on the long-video edit.

### Publish

- Display the exact selected media, revision, title, description, destination network/account, local QA result and per-target provider state.
- Full-length media may be selected for YouTube; short clips may be selected for their allowed networks. No fallback to the original or an earlier revision.
- Actions: `Prepare upload`, review exact content/accounts, `Publish`, `Check status`.
- Editing state and publishing state are separate. `Edit approved` does not mean posted; `Processing` does not mean published.
- A publish confirmation submits through the existing Zernio/creator code only. A safe status view remains available after refresh or process restart.

## Ordered implementation

### 1. Establish explicit source identity and safe migration

1. Add `packages/schemas/src/video-workflow.ts` and export its schemas/types from `packages/schemas/src/index.ts`:
   - `VideoWorkflowSchema`: schemaVersion 1, projectId, title, source reference, current draft revision, approved full-edit revision, and legacy-artifact links.
   - Source reference fields: `importId`, `target`, `root`, `relPath`, `localPath` (server-side only), `sha256`, original probe metadata and optional transcript reference.
   - `importId = sha256Json({target, root, relPath, sha256})`; `sha256` comes from streamed `sha256File`, never from size/name matching.
   - `CutRevisionSchema`, `CleanEditionSchema`, `DerivedClipSchema`, `RenderJobSchema` as specified below. Use strict named boundary parsers, not duplicated casts in scripts/routes.
2. Add `packages/dashboard/src/video-workflow.ts` for source/project/revision discovery and persistence. Keep CLI/render work out of this package to avoid the existing CLI→dashboard dependency cycle.
3. Store `projects/<projectId>/editing/workflow.json` for the editing project. Its role is lineage/editing state; it does not replace or duplicate creator publication receipts.
4. Discover the library from import entries and workflow manifests, not from clip existence. Missing transcript is a visible state, not grounds for omitting the video.
5. Existing migration:
   - Stream-hash `projects/vlog-clips-tt/clips/source.mp4` and imported `vide-vlog-1.mp4`. Bind only when hashes match, and persist the exact reference once.
   - Initialize a workflow for the existing vlog project and a `demo-climer` workflow for the other import. Do not delete imported files or make duplicate copies of the multi-GB originals just to register them.
   - Keep all old raw clips, reviews, creator drafts and receipt files untouched. Label them `Earlier clips — made from original` under a collapsed legacy section; exclude from the new clean-source publishable list.
   - Record links to the existing top-level published YouTube creator project. Never imply it was a cleaned revision or delete/replace the public video.
6. Later `targets:pull`/`targets:transcribe` calls keep using the same import registry. Opening a new import in the dashboard initializes its workflow explicitly, with no hidden media editing or publishing.

### 2. Implement reviewed cut-only long editing

1. Add `packages/cli/src/pipeline/long-edit.ts` with injectable `ProcessRunner` and named exported types/functions:
   - `suggestPauseCuts(source, probe, policy, process)`;
   - `buildKeepTimeline(durationFrames, approvedRemovedRanges)`;
   - `remapTranscriptWords(words, timeline)`;
   - `renderCleanEdition(input, process)`.
   Expose this module through a narrow `@videomaker/cli/editing` subpath, not the giant all-specs index. It reuses `buildSilenceArgs`/`parseSilenceDetect`, hashes, and safe paths. No equivalent shared full-length renderer exists; the prior project script supplies the validated algorithm reference.
2. Use a conservative, editable pause policy: noise `-35 dB`, minimum measured silence `1.0 s`, retain `0.25 s` on either side. Remove only the interior of the measured pause. Run audio-only analysis (`-vn`) to avoid unnecessarily decoding the full 3K image stream. Close open silence intervals at probed media duration, clamp to source bounds, and persist the actual FFmpeg evidence.
3. Align automatic removal boundaries inward to source frames (`ceil` for removal start, `floor` for removal end). The current recordings are CFR 30/1. Preserve that rate; report an unsupported/VFR-conform blocker instead of pretending frame-exact editing of an unverified variable-frame-rate source. Preserve recorded dimensions; do not use the previous project's fixed 1080×1920 scaling.
4. Persist a versioned draft EDL at `editing/revisions/<revisionId>/cuts.json`:
   - `sourceSha256`, probed rational frame rate, source duration/frame count, all suggested removal ranges and their decisions;
   - approved removed intervals in original-source frames; reason (`pause` / `manual`); measured evidence for pause suggestions; explicit confirmation for a manual speech-crossing cut;
   - normalized, non-overlapping retained intervals;
   - map records `{sourceStartFrame, sourceEndFrameExclusive, editStartFrame, editEndFrameExclusive}`;
   - a digest of source hash + approved cuts + render policy.
   Edits make a new revision; never mutate an already-exported/approved edition in place.
5. Keep all nonremoved material in its original order. Merge overlapping removed intervals; never discard small retained fragments merely because a previous helper called them too short. Reject zero-duration exports and cuts outside bounds before invoking FFmpeg. Undo reverses a draft decision, not source bytes.
6. Build a shared cut-only preview composition in `apps/dashboard/src/features/editing/CutPreview.tsx`: native player for Original and exported files; Remotion sequences over the keep map for the draft preview. It uses no caption overlay. The same frame map drives preview and FFmpeg export, avoiding differing timestamps in the browser and renderer.
7. Render only after `Export clean video`. Use FFmpeg `trim/setpts` + matching `atrim/asetpts` + audio/video concat over the reviewed intervals. Write the filter graph to a file rather than shell-interpolating or building unbounded command-line expressions. Do not stream-copy cuts that must be frame-accurate.
8. Write to `editing/editions/<revisionId>/clean.tmp.mp4`, then fully decode and probe. Assert original width/height/fps, audio stream count/sample rate, no subtitle stream, expected frame count and duration within one source frame, and expected synchronized audio length. Promote atomically to `clean.mp4` and persist `manifest.json` with parent source hash, EDL digest, output hash, frame map and QA evidence. A failed or interrupted job must not become a ready edition.
9. Persist render jobs to `editing/jobs/<jobId>.json` (`queued`, `running`, `succeeded`, `failed`, `interrupted`) and serialize render operations per editing project. Returning 202 with job ID lets UI show progress. On restart, mark abandoned running jobs interrupted; do not silently re-export or overwrite an approved file. Filesystem atomic writes protect concurrent saves.
10. For no selected cuts, exporting produces a verified unchanged copy/reference edition with a visible `No cuts selected` label; do not invent seconds removed.
11. Remap the existing original word timestamps into the clean edition using the keep map. Drop fully removed words; flag partial speech words for review rather than silently treating them as intact. Preserve original transcript and save the remapped JSON alongside the edition. The transcript is a review aid; no subtitles are muxed or burned into the clean MP4.
12. `Approve this edit` is a separate user action referencing the exported edition hash. Only this sets `workflow.approvedEditionId`.

### 3. Derive new clips exclusively from the approved clean edition

1. `Create clip` validates an approved edition ID and hash, then interprets start/end in the **edited clock**. Use the edition's remapped words for optional captions. Never read `clips/source.mp4` as an implicit fallback.
2. Reuse `runClipCut` through a narrow CLI export for opt-in vertical/subtitle variants; add backwards-compatible explicit options `boundaryMode: 'snap-silence' | 'exact-reviewed'` and `durationPolicy: 'truncate' | 'reject'`. Existing CLI defaults remain unchanged; dashboard-reviewed ranges use `exact-reviewed` and `reject`, so no unseen boundary shift or sentence truncation follows approval.
3. Cut-only/original-aspect short exports use the long-edit FFmpeg slicing helpers with one edited-clock interval. Optional crop/blur and subtitles use the existing clip filter/subtitle primitives only when selected in the clip UI.
4. Keep outputs versioned under `editing/editions/<revisionId>/renders/clips/<clipId>/`; no new render replaces the existing legacy `renders/clips/*.mp4` files.
5. Each clip manifest records parent approved edition ID/hash, edited in/out, optional original-source map spans, explicit framing/subtitle settings, output hash, thumbnail path and QA. A source or EDL change never relabels an old clip as current; old clips remain watchable with `From previous edit` status.
6. The UI does not require paid analysis, shard scoring or pilot-policy overrides for a user-reviewed cut-only export. Those are separate optional automation features, not this job's prerequisites.

### 4. Replace the dashboard's product model, not just its labels

1. Keep `apps/dashboard` as the single TanStack Start app. Introduce cohesive feature modules:
   - `features/videos/VideoLibrary.tsx`: one card per imported source;
   - `features/videos/VideoWorkspace.tsx`: stage routing and current-media selection;
   - `features/editing/EditTimeline.tsx`, `CutReviewList.tsx`, `CutPreview.tsx`;
   - existing publishing feature delegates to canonical creator functions.
   Keep file routes thin. Use TanStack Query and validated server functions. New forms use shared form wrappers; no growing JSX/string monolith or duplicated API state.
2. Canonical route `/projects/$projectId` validates `step=original|edit|clips|publish` and optional media selection. Old `/imports`, `/projects`, and old deep clip links redirect to appropriate library/workspace steps. Internal catalog is removed from this user's navigation; preserve any read-only backend contract needed by other consumers.
3. Library cards show: title, real source thumbnail, original duration, source `From Mac`, clean-edit state, current-edition clip count, and publication badges from receipt evidence. No huge placeholder cards, empty support sidebar, or “3 ready” banner sourced from legacy prepared drafts.
4. Workspace layout: concise header + four-step rail; primary player always visible; one contextual sidebar; full-width timeline/cut list below. Collapsible transcript, never a second player silently labeled as an edited export. Desktop and mobile both provide a visible `Back to My videos` link.
5. Keep UI entirely English, including toast errors, badges, helpers, server-supplied descriptions and empty states. Remove paid-analysis messaging and subtitle controls from Full-length edit.
6. Editing state: `Original imported`, `Cuts to review`, `Exporting`, `Clean edit ready`, `Edit approved`.
   Per-media publishing state: `Not published`, `Ready for final review`, `Sending`, `Processing`, `Published`, `Needs status check`, `Failed`. Do not conflate exported, prepared or reviewed with published.

### 5. Protect publication identity and show actual history

1. Extend preparation with media/revision identity. A creator project must reference an approved clean full-length edition or a derived clip with exact current parent/output hashes. Legacy raw clips are not eligible through the recovery UI.
2. Use distinct immutable creator projects per output revision and selected account set; do not copy a different media file over an existing creator project with any durable intent. Existing YouTube posts remain historical evidence; they are not automatically replaced or resubmitted.
3. Bind destination selection, exact title/description, file/cover hash and parent edit/clip revision to the displayed approval. A changed form or edit disables Publish until re-prepared. Never let a checkbox that is unchecked in the UI still submit a hard-coded TikTok account.
4. Existing creator QA remains authoritative. Do not silently add loudness normalization to the clean master to satisfy a social preset. If a publishing format/audio conformance is required, show a clear blocker or an explicitly reviewed publishing-copy action; the cut-only edition stays intact.
5. Route all uploads/status through `publishCreator`/`statusCreator`; require exact approved account IDs. Treat `ok:false` as failure, not `published ✓`, and preserve `pending`/`uncertain` without automatic resubmit.
6. History enumerates both top-level creator projects and nested per-clip creator projects, validating manifest/intent/result identity with existing creator schemas. Persist original submit time from the intent rather than calling filesystem mtime “published at”. Render each target result with title, thumbnail, network, known submission time, verified state and safe URL.
7. Include the existing YouTube receipt for `vlog-agentes`. Empty clip receipts produce `Not published`, not a missing history entry claimed to prove publication. A manual `Check status` uses GET evidence; missing/corrupt receipts yield `Needs status check` and block resubmit.

## First usable delivery

Do not claim recovery finished after another navigation change. The first delivery must let the user open **vide-vlog-1**, watch Original, review actual proposed cuts, preview them, export a real clean full-length MP4, and compare Original/Clean. Only after that works should the short-clip and publishing stages be integrated.

## Critical anchors

- `packages/dashboard/src/clips.ts::loadProject/listProjects`: stop clip-manifest-first discovery; keep legacy reader behind the recovery migration.
- `packages/cli/src/pipeline/clip-cut.ts`: reuse measured-silence/filter logic; make reviewed-range behavior explicit.
- `projects/videos-editing/scripts/prepare-edit.ts`: read-only algorithm reference for keep ranges, frame map and remapping; do not reuse fixed vertical scaling or automatic destructive assumptions.
- `apps/dashboard/src/server/app.ts::preparePublication/confirmPublication`: prevent overwriting intended media, remove hard-coded target mismatch and raw fallback.
- `apps/dashboard/src/routes/projects.$projectId.tsx`: thin route to the new source-first workspace, not another patch of cards/sidebars.

## Verification

### Pure domain checks (no paid calls)

New tests:

- `packages/cli/src/pipeline/long-edit.test.ts`: silence parsing/clamping; conservative padding; overlapping ranges; undo; source boundaries; no cuts; all removed rejection; transcript remap; reviewed clip ranges refuse caps that would truncate speech.
- `packages/dashboard/src/video-workflow.test.ts`: a video with zero clips appears; hash identity migration; ambiguous size/name matches do not bind; version drift blocks clipping/publishing; missing media gives an actionable state; published top-level and nested creator projects both appear.
- `apps/dashboard/src/features/videos/VideoWorkspace.test.tsx`: stage navigation, cut approval/undo, output-file versus virtual-preview distinction, Clips disabled before edition approval, form changes invalidate publish readiness, English labels, and visible Back navigation.

Exact deterministic timeline fixture: a 10-second CFR30 source removes original `[2,4)`. Kept spans `[0,2)` and `[4,10)` produce 240 output frames / 8 seconds. An original word `[6,6.5)` maps to edited `[4,4.5)`. An edited clip `[3,5)` resolves to original `[5,7)`. Undo restores 300 frames / 10 seconds. A range crossing a removal seam returns multiple original spans, not a fabricated continuous one.

Run focused checks once after integration from the repo root:

`bun test packages/cli/src/pipeline/long-edit.test.ts packages/dashboard/src/video-workflow.test.ts`

`bun run --cwd apps/dashboard test:ui`

`bun run --cwd apps/dashboard typecheck`

`bun run --cwd apps/dashboard build`

### Real FFmpeg proof (bounded, synthetic, no user-media mutation)

Create an 8-second 30fps test pattern with one original audio stream: voiced sound 0–2 s and 4–8 s; silence 2–4 s. Default policy proposes the interior `[2.25,3.75)`, aligned inward to frames `[68,112)` to preserve at least 0.25 s of breathing room at both edges. After approval the export has 196 frames / 6.533333 s, unchanged dimensions, synchronized original audio, no subtitle stream and no subtitle/overlay/crop/tempo/loudness filters. Fully decode with FFmpeg and probe with ffprobe. Exporting the same approved revision twice reuses the verified artifact rather than overwriting it.

### Browser proof (real DOM and media playback, not HTTP 200 alone)

Use the native browser driver or existing Playwright tooling. Start the local app on all interfaces; inspect the actual page, console errors and media ready state. Open the vlog Original, play and seek; propose pauses, retain one and remove another, preview both sides, undo, save. Export without external calls, verify its render job survives refresh and the real clean player loads. Approve that file; create a clip from it; inspect the clip manifest's parent edition hash and remapped times. Verify clean master has no visible captions. Check History shows the already-published YouTube entry while new clips remain Not published.

For current full-size videos, analysis may run locally now, but exporting user cuts follows explicit user selection/approval. No paid AI prerequisite, automatic social publish, container/DB startup, broad test repair, stash, or changes to remote originals are part of this recovery.

## Current implementation evidence

- `bun test packages/cli/src/pipeline/long-edit.test.ts packages/dashboard/src/video-workflow.test.ts apps/dashboard/tests/video-recovery.test.ts`: 11 passed. Includes actual FFmpeg decode/probe/hash evidence and canonical publishing through fake network/storage dependencies; repeated confirmation submits once, processing remains processing, GET status reconciliation becomes published, and changed edit lineage blocks older media.
- `bun run --cwd apps/dashboard test:ui`: 8 passed, including English navigation, zero-clip source visibility, no-caption cut preview, approval gating, form-change invalidation, optional transcript review, and failure/pending distinction.
- App/shared schemas/dashboard/CLI typechecks passed; client and SSR builds passed. Parsed production JS has no unresolved bare runtime imports.
- `bun apps/dashboard/tests/video-browser.ts`: actual Chromium proof passed. Original playback, cut review, Remotion keep-map preview, clean export (6.533333 s), separate approval, approved-source clip (2 s), and persisted state after refresh all worked without browser errors.
- Current user-facing Tailscale workspace: native original played and sought at 3324×2160 with zero subtitle tracks; four stages reachable; existing YouTube post is shown; mobile library has no horizontal overflow.
- Both existing Mac videos are registered using their original SHA-256 identity with real thumbnails. The vlog has one conservative pause suggestion, zero automatically accepted cuts, and no approved edition yet. No new user media was silently exported, approved, or published.
