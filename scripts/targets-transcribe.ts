/**
 * scripts/targets-transcribe.ts — transcribe los videos importados por el
 * protocolo de targets (docs/targets.md) para poder ENTENDERLOS sin reproducir.
 *
 * Uso:
 *   bun run targets:transcribe                  # todo lo del manifiesto sin transcript
 *   bun run targets:transcribe --target mac     # un solo target
 *   bun run targets:transcribe --file dos.mp4   # por fragmento de nombre
 *   bun run targets:transcribe --language es    # fijar idioma (default: auto)
 *
 * Reutiliza `transcribeToTranscript` del pipeline de clips: whisper LOCAL
 * (gratis, offline, word timestamps, modelo `base`). Por cada video deja:
 *   <video>.transcript.json — documento canónico (schemaVersion 1, words[])
 *   <video>.transcript.md   — legible: párrafos con [mm:ss] para leer/entender
 * y registra `transcript` en `imports/manifest.json`.
 */
import { execFile } from 'node:child_process';
import { access, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { bunProcessRunner } from '../packages/providers/src/runtime';
import { transcribeToTranscript, type TranscriptDocument } from '../packages/cli/src/pipeline/clip';

const run = promisify(execFile);

const CONFIG_PATH = 'config/targets.json';
const MANIFEST_NAME = 'manifest.json';
/** Pausa (s) que abre párrafo nuevo en el .md. */
const PARAGRAPH_GAP_SEC = 1.5;

interface TranscriptRef {
  jsonPath: string;
  mdPath: string;
  language: string | null;
  words: number;
}

interface ManifestEntry {
  target: string;
  root: string;
  relPath: string;
  localPath: string;
  durationSec?: number;
  hasAudio?: boolean;
  /** Marcado cuando el video no tiene stream de audio (no transcribible). */
  noAudio?: boolean;
  transcript?: TranscriptRef;
}

interface Manifest {
  schemaVersion: 1;
  updatedAt: string;
  files: ManifestEntry[];
}

function parseArgs(argv: string[]) {
  const args = { target: undefined as string | undefined, file: undefined as string | undefined, language: undefined as string | undefined, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--target') args.target = argv[++i];
    else if (a === '--file') args.file = argv[++i];
    else if (a === '--language') args.language = argv[++i];
    else if (a === '--json') args.json = true;
    else throw new Error(`flag desconocida: ${a}`);
  }
  return args;
}

function mmss(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

/** Agrupa palabras en párrafos por pausa o fin de oración; marcas [mm:ss]. */
function wordsToMarkdown(doc: TranscriptDocument, sourcePath: string): string {
  interface Paragraph {
    start: number;
    text: string;
  }
  const tidy = (text: string) => text.replace(/\s+([,.!?…;:])/g, '$1').trim();
  const paragraphs: Paragraph[] = [];
  let words: string[] = [];
  let startAt = 0;
  let prevEnd = Number.NEGATIVE_INFINITY;
  for (const w of doc.words) {
    const gap = w.start - prevEnd;
    const sentenceEnd = /[.!?…]$/.test(w.word.trimEnd());
    if (words.length > 0 && (gap > PARAGRAPH_GAP_SEC || sentenceEnd)) {
      paragraphs.push({ start: startAt, text: tidy(words.join('')) });
      words = [];
    }
    if (words.length === 0) startAt = w.start;
    words.push(w.word);
    prevEnd = w.end;
  }
  if (words.length > 0) paragraphs.push({ start: startAt, text: tidy(words.join('')) });
  const header = [
    `# Transcripción — ${sourcePath.split('/').pop()}`,
    '',
    `- Idioma: ${doc.language ?? 'auto-detectado'}`,
    `- Palabras: ${doc.words.length}`,
    '',
  ];
  return [...header, ...paragraphs.map((p) => `- [${mmss(p.start)}] ${p.text}`), ''].join('\n');
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

async function loadManifest(dest: string): Promise<Manifest> {
  const raw = await readFile(`${dest}/${MANIFEST_NAME}`, 'utf8');
  return JSON.parse(raw) as Manifest;
}

function manifestKey(e: { target: string; root: string; relPath: string }): string {
  return `${e.target}/${e.root}/${e.relPath}`;
}

async function probeHasAudio(localPath: string): Promise<boolean> {
  try {
    const { stdout } = await run('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index', '-of', 'csv=p=0', localPath]);
    return stdout.trim() !== '';
  } catch {
    return true; // no se pudo sondear: dejar que whisper falle con su mensaje
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cfg = JSON.parse(await readFile(CONFIG_PATH, 'utf8')) as { destination: string; targets: Array<{ id: string }> };
  const targetIds = args.target ? [args.target] : cfg.targets.map((t) => t.id);
  const dest = cfg.destination;
  const manifest = await loadManifest(dest);

  const candidates = manifest.files.filter(
    (f) =>
      targetIds.includes(f.target) &&
      f.transcript === undefined &&
      f.noAudio !== true &&
      (args.file === undefined || f.relPath.includes(args.file)),
  );
  const pendingResolved = (await Promise.all(candidates.map(async (f) => ({ f, ok: await pathExists(f.localPath) })))).filter((x) => x.ok).map((x) => x.f);

  if (pendingResolved.length === 0) {
    console.log('Nada para transcribir: todos los videos importados ya tienen transcript.');
    return;
  }

  console.log(`Transcribiendo ${pendingResolved.length} video(s) con whisper local (modelo base, offline):\n`);
  let okCount = 0;
  let failCount = 0;

  for (const entry of pendingResolved) {
    const base = entry.relPath.split('/').pop() ?? entry.relPath;
    if (!(await probeHasAudio(entry.localPath))) {
      entry.noAudio = true;
      console.log(`  ... ${base} SIN AUDIO (grabación muda) — no hay qué transcribir`);
      continue;
    }
    process.stdout.write(`  ... ${base} `);
    // Dir de trabajo por video: whisper vuelca JSON crudo ahí y la función
    // canónica escribe <work>/clips/transcript.json; al final se limpia.
    const work = join(dest, '.transcribe', base.replace(/\.[^.]+$/, ''));
    try {
      await mkdir(work, { recursive: true });
      const doc = await transcribeToTranscript(bunProcessRunner, work, {
        sourcePath: entry.localPath,
        language: args.language,
      });
      const jsonPath = `${entry.localPath}.transcript.json`;
      const mdPath = `${entry.localPath}.transcript.md`;
      await writeFile(jsonPath, `${JSON.stringify(doc, null, 2)}\n`);
      await writeFile(mdPath, wordsToMarkdown(doc, entry.localPath));
      entry.transcript = { jsonPath, mdPath, language: doc.language, words: doc.words.length };
      console.log(`OK · ${doc.words.length} palabras · ${doc.language ?? 'idioma auto'} · hasta ${mmss(doc.words[doc.words.length - 1]?.end ?? 0)}`);
      okCount += 1;
    } catch (err) {
      console.log(`FALLÓ: ${(err as Error).message.split('\n')[0]}`);
      failCount += 1;
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }

  manifest.updatedAt = new Date().toISOString();
  manifest.files = manifest.files.slice().sort((a, b) => manifestKey(a).localeCompare(manifestKey(b)));
  await writeFile(`${dest}/${MANIFEST_NAME}`, `${JSON.stringify(manifest, null, 2)}\n`);

  console.log(`\nListo: ${okCount} transcript(s), ${failCount} fallido(s). Manifiesto actualizado.`);
  if (failCount > 0) process.exitCode = 1;
}

main().catch((err: Error) => {
  console.error(`targets-transcribe: ${err.message}`);
  process.exit(1);
});
