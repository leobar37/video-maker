/**
 * `@videomaker/cli` — declarative production CLI (FR-013).
 *
 * Commands are `CommandSpec` data in a registry; `runCli` interprets them.
 * Plan mode (`--plan`/`--dry-run`) never touches the network or credentials.
 */
export * from './spec-types';
export * from './args';
export * from './registry';
export * from './runtime';
export * from './all-specs';
export { inspectSpecs, filterVideos, CATALOG_RELATIVE } from './specs/inspect';
export { sceneSpecs, SCENE_AGENT_IDS } from './specs/scene';
export type { SceneAgentId } from './specs/scene';
/**
 * Superficie creator para el dashboard local (apps/dashboard): el operador
 * prepara/aprueba/publica vía ESTAS funciones canónicas; nunca un segundo
 * publisher ni estados paralelos.
 */
export {
  initProject, loadProject, localPath, writeJson, approvalDigest,
  PresetSchema, DraftSchema, ProjectSchema, QaSchema,
} from './creator/model';
export { runCreatorQa, planPublication } from './creator/qa';
export {
  publishCreator, statusCreator, defaultCreatorDeps,
  type CreatorDeps, type CreatorPublishOptions, type TargetResult,
} from './creator/workflow';
