# Agent-first content projects

## Goal
Implement the accepted project workflow, including projects that start with a written idea, reviewed images and genuine network adaptation before canonical Zernio publication. A video is a source/result inside a project, not a prerequisite. No guarantee of virality is represented.

## Verified foundations
- `CreativeProjectSchema` and `createCreativeProject` already persist client-independent Studio `projects/<id>/project.json` with exclusive creation.
- Existing video identity/editing/clip artifacts live under `projects/<videoId>/editing` and must remain unchanged and reference-attached.
- `SocialPost.media` supports an empty array; creator QA/intents currently assume video+cover.
- Official Zernio OpenAPI documents image media and native X `platformSpecificData.threadItems`, including ordered root/replies. No independent tweets may masquerade as a thread.
- Current dashboard uses TanStack Start server functions/Query, English UI, existing explicit profile snapshots and submit-once receipts.

## Implementation units
1. Preserve canonical Studio project identity; add strict versioned editorial companions for brief/context revisions, sources, terminology/transcript corrections and decisions. Adopt existing video workflows explicitly; reject unrelated directory collisions. New ideas require no recording or publishing profile.
2. Add independent content pieces and immutable network adaptations with explicit source/context revision, hook/title/body/CTA, ordered thread entries and exact image/media selection. Drafting may precede account selection; publishing cannot.
3. Add local bitmap attachment/adaptation and reproducible typography-first graphics. No remote image fetch or paid generation. Decode/hash safe PNG/JPEG/WebP, retain originals, preserve source by default, create explicit aspect-ratio variants and alt text. Add explicit finished clip variants using approved clean-derived cuts, optional captions/framing/audio normalization, separate from clean masters.
4. Extend canonical creator/provider text/image/native-thread modes additively. Preserve legacy video hashes/intents and actual account/profile health checks. Bind exact payload/media/profile/context; no implicit approval, no uncertain retry and no fabricated per-thread-item receipts.
5. Add shared agent API/CLI for project/context/source/draft/images/feedback/render/prepare/confirm/check. Same services as dashboard. Agent authors adaptations from conversation/context; dashboard is review-first, with optional simple idea capture and Advanced editing fallback.
6. Replace source-only home with Projects; use Overview/Video/Content within projects and a unified Published feed. Show per-piece/destination state, source lineage, exact media and feedback resolution. Keep existing deep video links and direct verified Tailscale outputs functional.

## Ownership
Parent: new schemas/repository/project services/API/agent commands and integration. Publisher worker: canonical creator/provider extension. UI worker after contracts stabilize: project pages/shared shell, compact preview/review. No overlapping edits without coordination.

## Verification
Parent integrates then runs focused project/context/image/publication/agent tests, existing long-edit/video regressions and React review tests. Fake Zernio/storage only; verify exactly-once, pending/uncertain checks and stale copy/profile/media blocking. Production client/SSR build and targeted typechecks prove shared contract integration. Real desktop/mobile Chromium verifies text-first idea/project and image/thread previews plus existing video playback; synthetic media for render/export scenarios. Verify all-interface listener, Tailscale links and actual bytes. No live publication, paid generation, Docker/migrations, commits/stashes, originals or historical receipt edits.

## Constraints
No second publisher/client registry, invented account IDs or automatic brand selection. Preserve published receipts across context/copy revisions. Source clocks and derivative clocks are explicit. Text-only YouTube/Instagram/TikTok unsupported modes are blocked rather than fabricated. Native thread operation receipt is not evidence of individually published tweet URLs. Secret/private paths cannot be media attachments or public context.
