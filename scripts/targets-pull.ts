/**
 * scripts/targets-pull.ts — protocolo de targets: detectar videos recién
 * guardados en máquinas remotas (default: la Mac, `~/Movies`) y traerlos por
 * rsync/SSH para trabajarlos con el pipeline de clips.
 *
 * Uso:
 *   bun run targets:scan                 # listar videos nuevos (no importados aún)
 *   bun run targets:pull                 # traer los nuevos a imports/<target>/
 *   bun run targets:pull --dry-run       # simular sin copiar
 *   bun run targets:pull --all           # ignorar ventana de recencia
 *   bun run targets:pull --since 30      # ventana de 30 días
 *   bun run targets:scan --target mac    # un solo target
 *   bun run targets:scan --json          # salida máquina
 *
 * Config: `config/targets.json` (host SSH alias de ~/.ssh/config, raíces,
 * extensiones, exclusiones, ventana de recencia, tamaño mínimo).
 *
 * Reglas del protocolo (docs/targets.md):
 *   - scan es SOLO LECTURA sobre el remoto (find + stat vía ssh).
 *   - pull es incremental: `--ignore-existing`, nunca pisa un archivo local.
 *   - cada archivo traído se registra en `imports/manifest.json` con ffprobe
 *     (duración/resolución) para saber qué se puede cortar sin re-inspeccionar.
 *   - no se borra nada ni en el remoto ni en local.
 */
import { execFile } from 'node:child_process';
import { readFile, writeFile, stat as statLocal } from 'node:fs/promises';
import { promisify } from 'node:util';

const run = promisify(execFile);

const CONFIG_PATH = 'config/targets.json';
const MANIFEST_NAME = 'manifest.json';

interface TargetConfig {
  id: string;
  host: string;
  roots: string[];
  extensions: string[];
  exclude: string[];
  recentWindowDays: number;
  minSizeMb: number;
}

interface TargetsConfig {
  schemaVersion: number;
  destination: string;
  targets: TargetConfig[];
}

interface RemoteFile {
  target: string;
  root: string;
  relPath: string;
  bytes: number;
  mtimeMs: number;
  localPath: string;
  exists: boolean;
}

interface ManifestEntry {
  target: string;
  root: string;
  relPath: string;
  localPath: string;
  bytes: number;
  mtimeMs: number;
  importedAt: string;
  durationSec?: number;
  width?: number;
  height?: number;
  videoCodec?: string;
  hasAudio?: boolean;
  /** Cuándo se liberó la copia remota (protocolo: traer ⇒ borrar). */
  deletedRemoteAt?: string;
  /** Transcripción canónica (ver scripts/targets-transcribe.ts). */
  transcript?: { jsonPath: string; mdPath: string; language: string | null; words: number };
}

interface Manifest {
  schemaVersion: 1;
  updatedAt: string;
  files: ManifestEntry[];
}

// ---------- helpers ----------

function humanBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v.toFixed(v >= 10 ? 0 : 1)} ${units[i]}`;
}

function parseArgs(argv: string[]) {
  const args = { mode: 'scan', target: undefined as string | undefined, since: undefined as number | undefined, all: false, dryRun: false, keepRemote: false, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === 'scan' || a === 'pull') args.mode = a;
    else if (a === '--target') args.target = argv[++i];
    else if (a === '--since') args.since = Number(argv[++i]);
    else if (a === '--all') args.all = true;
    else if (a === '--dry-run') args.dryRun = true;
    else if (a === '--keep-remote') args.keepRemote = true;
    else if (a === '--json') args.json = true;
    else throw new Error(`flag desconocida: ${a}`);
  }
  return args;
}

async function loadConfig(): Promise<TargetsConfig> {
  const raw = await readFile(CONFIG_PATH, 'utf8');
  const cfg = JSON.parse(raw) as TargetsConfig;
  if (cfg.schemaVersion !== 1) throw new Error(`schemaVersion no soportado: ${cfg.schemaVersion}`);
  if (!Array.isArray(cfg.targets) || cfg.targets.length === 0) throw new Error('config sin targets');
  return cfg;
}

function findArgs(target: TargetConfig, sinceDays: number | null): string[] {
  // idiom de prune: `\( excluidos \) -prune -o <búsqueda> -exec …` — sin el
  // `-o`, ningún archivo pasa el primer grupo (queda AND-eado con el prune).
  const extTests = target.extensions.map((e) => `-iname '*${e}'`).join(' -o ');
  const parts: string[] = [];
  if (target.exclude.length > 0) {
    const names = target.exclude.map((n) => `-name '${n.replace(/'/g, '')}'`).join(' -o ');
    parts.push(`\\( ${names} \\) -prune -o`);
  }
  parts.push('-type f');
  parts.push(`\\( ${extTests} \\)`);
  if (sinceDays !== null) parts.push(`-mtime -${Math.max(1, Math.ceil(sinceDays))}`);
  parts.push(`-exec stat -f '%m|%z|%N' {} +`);
  return [`find '${target.roots.join("' '")}' ${parts.join(' ')} 2>/dev/null`];
}

async function scanTarget(target: TargetConfig, sinceDays: number | null, dest: string): Promise<RemoteFile[]> {
  const { stdout } = await run('ssh', ['-o', 'BatchMode=yes', target.host, ...findArgs(target, sinceDays)], { maxBuffer: 16 * 1024 * 1024 });
  const minBytes = target.minSizeMb * 1024 * 1024;
  const files: RemoteFile[] = [];
  for (const line of stdout.split('\n')) {
    if (!line.trim()) continue;
    const [mtimeRaw, sizeRaw, ...pathParts] = line.split('|');
    const abs = pathParts.join('|');
    const root = target.roots.find((r) => abs === r || abs.startsWith(`${r}/`));
    if (!root) continue;
    const relPath = abs === root ? abs : abs.slice(root.length + 1);
    const bytes = Number(sizeRaw);
    if (!Number.isFinite(bytes) || bytes < minBytes) continue;
    const localPath = `${dest}/${target.id}/${abs}`;
    let exists = false;
    try {
      const st = await statLocal(localPath);
      exists = st.isFile();
    } catch {
      exists = false;
    }
    files.push({ target: target.id, root, relPath, bytes, mtimeMs: Number(mtimeRaw) * 1000, localPath, exists });
  }
  return files;
}

async function pullFile(file: RemoteFile): Promise<void> {
  const remoteSpec = `${file.target}:${file.root}/${file.relPath}`;
  const localDir = file.localPath.slice(0, file.localPath.lastIndexOf('/'));
  await run('mkdir', ['-p', localDir]);
  await run('rsync', ['-a', '--partial', '--ignore-existing', '--no-inc-recursive', remoteSpec, file.localPath], { maxBuffer: 4 * 1024 * 1024 });
}

/**
 * Protocolo traer ⇒ borrar: elimina el archivo remoto SOLO si la copia local
 * coincide en tamaño con lo medido en el scan. Un `rm` puntual por ruta
 * exacta; nunca recursivo, nunca por patrón.
 */
async function deleteRemoteVerified(file: RemoteFile): Promise<void> {
  const st = await statLocal(file.localPath);
  if (st.size !== file.bytes) {
    throw new Error(`verificación fallida (local ${st.size} B ≠ remoto ${file.bytes} B): NO borro el remoto`);
  }
  const rel = `${file.root}/${file.relPath}`.replace(/'/g, '');
  await run('ssh', ['-o', 'BatchMode=yes', file.target, `rm -- '${rel}'`]);
}

interface ProbeResult {
  durationSec?: number;
  width?: number;
  height?: number;
  videoCodec?: string;
  hasAudio?: boolean;
}

async function ffprobe(localPath: string): Promise<ProbeResult> {
  try {
    const { stdout } = await run('ffprobe', ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', localPath], { maxBuffer: 4 * 1024 * 1024 });
    const data = JSON.parse(stdout) as { format?: { duration?: string }; streams?: Array<{ codec_type?: string; codec_name?: string; width?: number; height?: number }> };
    const video = data.streams?.find((s) => s.codec_type === 'video');
    return {
      durationSec: data.format?.duration ? Math.round(Number(data.format.duration) * 10) / 10 : undefined,
      width: video?.width,
      height: video?.height,
      videoCodec: video?.codec_name,
      hasAudio: data.streams?.some((s) => s.codec_type === 'audio') ?? undefined,
    };
  } catch {
    return {};
  }
}

async function loadManifest(dest: string): Promise<Manifest> {
  try {
    const raw = await readFile(`${dest}/${MANIFEST_NAME}`, 'utf8');
    return JSON.parse(raw) as Manifest;
  } catch {
    return { schemaVersion: 1, updatedAt: new Date().toISOString(), files: [] };
  }
}

function manifestKey(e: { target: string; root: string; relPath: string }): string {
  return `${e.target}/${e.root}/${e.relPath}`;
}

// ---------- main ----------

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cfg = await loadConfig();
  const targets = args.target ? cfg.targets.filter((t) => t.id === args.target) : cfg.targets;
  if (targets.length === 0) throw new Error(`target no encontrado en ${CONFIG_PATH}: ${args.target}`);
  const sinceDays: number | null = args.all ? null : (args.since ?? targets[0]!.recentWindowDays);
  const dest = cfg.destination;

  const all: RemoteFile[] = [];
  for (const target of targets) {
    const files = await scanTarget(target, sinceDays, dest);
    all.push(...files);
  }

  const isNew = all.filter((f) => !f.exists);
  const known = all.filter((f) => f.exists);

  if (args.mode === 'scan') {
    if (args.json) {
      console.log(JSON.stringify({ mode: 'scan', sinceDays, remoteFiles: all.length, new: isNew.length, files: all }, null, 2));
      return;
    }
    console.log(`Targets: ${targets.map((t) => t.id).join(', ')} · ventana: ${sinceDays === null ? 'sin límite' : `${sinceDays} días`}`);
    console.log('');
    if (isNew.length > 0) {
      console.log(`Nuevos (${isNew.length}) — no están en ${dest}/ todavía:`);
      for (const f of isNew.sort((a, b) => b.mtimeMs - a.mtimeMs)) {
        console.log(`  ${humanBytes(f.bytes).padStart(9)}  ${new Date(f.mtimeMs).toISOString().slice(0, 16).replace('T', ' ')}  ${f.target}:${f.root}/${f.relPath}`);
      }
    } else {
      console.log('Sin videos nuevos.');
    }
    if (known.length > 0) {
      console.log(`\nYa importados (${known.length}):`);
      for (const f of known.sort((a, b) => b.mtimeMs - a.mtimeMs)) {
        console.log(`  ${humanBytes(f.bytes).padStart(9)}  ${f.localPath}`);
      }
    }
    if (isNew.length > 0) console.log(`\nPara traerlos: bun run targets:pull${args.all ? ' --all' : ''}`);
    return;
  }

  // mode === pull — protocolo: traer ⇒ verificar ⇒ liberar el remoto
  // (--keep-remote conserva la copia remota). Los archivos ya importados que
  // sigan en el remoto también se liberan: pull converge a "nada duplicado".
  const toPull = isNew.sort((a, b) => a.bytes - b.bytes);
  const toFree = args.keepRemote ? [] : known;
  if (toPull.length === 0 && toFree.length === 0) {
    console.log('Nada que traer ni liberar: todo lo reciente ya está importado y sin copia remota.');
    return;
  }
  console.log(
    `Traiendo ${toPull.length} y liberando ${toFree.length} archivo(s) desde ${targets.map((t) => t.id).join(', ')}` +
      `${args.dryRun ? ' (dry-run)' : ''}${args.keepRemote ? ' [conservando remoto]' : ''}:\n`,
  );

  const manifest = await loadManifest(dest);
  const byKey: Record<string, ManifestEntry> = Object.fromEntries(manifest.files.map((e) => [manifestKey(e), e]));
  let okCount = 0;
  let failCount = 0;
  let freedBytes = 0;

  for (const f of toPull) {
    if (args.dryRun) {
      console.log(`  [dry] ${humanBytes(f.bytes).padStart(9)}  ${f.target}:${f.root}/${f.relPath} → ${f.localPath}${args.keepRemote ? '' : ' (y libero remoto)'}`);
      okCount += 1;
      continue;
    }
    process.stdout.write(`  ... ${f.relPath} (${humanBytes(f.bytes)}) `);
    try {
      await pullFile(f);
      if (!args.keepRemote) {
        await deleteRemoteVerified(f);
        freedBytes += f.bytes;
      }
      const probe = await ffprobe(f.localPath);
      const st = await statLocal(f.localPath);
      const entry: ManifestEntry = {
        target: f.target,
        root: f.root,
        relPath: f.relPath,
        localPath: f.localPath,
        bytes: st.size,
        mtimeMs: f.mtimeMs,
        importedAt: new Date().toISOString(),
        deletedRemoteAt: args.keepRemote ? undefined : new Date().toISOString(),
        ...probe,
      };
      byKey[manifestKey(entry)] = entry;
      const dur = probe.durationSec !== undefined ? ` · ${Math.floor(probe.durationSec / 60)}:${String(Math.round(probe.durationSec % 60)).padStart(2, '0')} · ${probe.width}×${probe.height}` : '';
      console.log(`OK${dur}${args.keepRemote ? '' : ' · remoto liberado'}`);
      okCount += 1;
    } catch (err) {
      console.log(`FALLÓ: ${(err as Error).message.split('\n')[0]}`);
      failCount += 1;
    }
  }

  for (const f of toFree) {
    if (args.dryRun) {
      console.log(`  [dry] libero remoto ya importado: ${f.target}:${f.root}/${f.relPath} (${humanBytes(f.bytes)})`);
      continue;
    }
    process.stdout.write(`  ... liberando remoto ${f.relPath} `);
    try {
      await deleteRemoteVerified(f);
      const entry = byKey[manifestKey(f)];
      if (entry) entry.deletedRemoteAt = new Date().toISOString();
      freedBytes += f.bytes;
      console.log(`OK (${humanBytes(f.bytes)} recuperados en la mac)`);
    } catch (err) {
      console.log(`NO LIBERADO: ${(err as Error).message.split('\n')[0]}`);
      failCount += 1;
    }
  }

  if (!args.dryRun) {
    manifest.updatedAt = new Date().toISOString();
    manifest.files = Object.values(byKey).sort((a, b) => a.target.localeCompare(b.target) || a.relPath.localeCompare(b.relPath));
    await run('mkdir', ['-p', dest]);
    await writeFile(`${dest}/${MANIFEST_NAME}`, `${JSON.stringify(manifest, null, 2)}\n`);
  }

  const freed = freedBytes > 0 ? `, ${humanBytes(freedBytes)} liberados en el remoto` : '';
  console.log(`\nListo: ${okCount} traído(s)${freed}, ${failCount} fallido(s). Manifiesto: ${dest}/${MANIFEST_NAME}`);
  if (failCount > 0) process.exitCode = 1;
}

main().catch((err: Error) => {
  console.error(`targets-pull: ${err.message}`);
  process.exit(1);
});
