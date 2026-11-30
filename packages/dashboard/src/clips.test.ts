/**
 * Pruebas de la capa de servicio del dashboard de proyectos (clips.ts):
 * descubrimiento validado, defaults heredados, feedback y resolución de
 * media por servicePath con allowlist estricta. Fixture efímera, sin red.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

import { createClipsService, type ClipsService } from './clips';

const MP4_BYTES = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]);
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

let root = '';
let service: ClipsService;

async function writeJson(absolute: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, `${JSON.stringify(value, null, 2)}\n`);
}

beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'vm-clips-'));
  service = createClipsService({ repoRoot: root });

  const clipFile = path.join(root, 'projects/p1/renders/clips/tt-a.mp4');
  const coverFile = path.join(root, 'projects/p1/renders/clips/tt-a.png');
  const sourceFile = path.join(root, 'projects/p1/clips/source.mp4');
  const importFile = path.join(root, 'imports/mac/Movies/a.mp4');
  for (const file of [clipFile, coverFile, sourceFile, importFile]) {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, file.endsWith('.png') ? PNG_BYTES : MP4_BYTES);
  }

  await writeJson(path.join(root, 'projects/p1/renders/clips/manifest.json'), {
    schemaVersion: 1,
    source: sourceFile,
    clips: [{ id: 'tt-a', file: clipFile, cover: coverFile, startSec: 0, endSec: 30, sourceStartSec: 2, sourceEndSec: 31 }],
  });
  await writeJson(path.join(root, 'projects/p1/clips/captions.json'), {
    'tt-a': 'Gancho primero.\n\nCuerpo del argumento.\n\n#IA #Dev',
  });
  await writeJson(path.join(root, 'projects/p1/clips/words.json'), {
    words: [
      { t: 2, end: 2.5, text: 'Esto ' },
      { t: 2.5, end: 3, text: 'es ' },
      { t: 3, end: 3.4, text: 'un gancho.' },
    ],
  });
  await writeJson(path.join(root, 'imports/manifest.json'), {
    schemaVersion: 1,
    updatedAt: new Date().toISOString(),
    files: [{
      target: 'mac', root: 'Movies', relPath: 'a.mp4', localPath: importFile,
      bytes: MP4_BYTES.length, mtimeMs: 0, importedAt: new Date().toISOString(),
      durationSec: 12, width: 1920, height: 1080,
      transcript: {
        jsonPath: path.join(root, 'imports/a.mp4.transcript.json'),
        mdPath: path.join(root, 'imports/a.mp4.transcript.md'),
        language: 'es', words: 6,
      },
    }],
  });
  await writeFile(path.join(root, 'imports/a.mp4.transcript.md'), '- [0:00] Primera línea del import.\n');
});

afterAll(async () => {
  await import('node:fs/promises').then((fs) => fs.rm(root, { recursive: true, force: true }));
});

describe('clips service', () => {
  test('descubre el proyecto con source, clip y defaults heredados', async () => {
    const project = await service.getProject('p1');
    expect(project).not.toBeNull();
    expect(project!.source?.mediaPath).toBe('source/p1/source.mp4');
    expect(project!.clips).toHaveLength(1);
    const clip = project!.clips[0]!;
    expect(clip.title).toBe('Gancho primero.');
    expect(clip.caption).toContain('#IA');
    expect(clip.description).toContain('En este clip: Esto es un gancho.');
    expect(clip.sourceStartSec).toBe(2);
  });

  test('rechaza proyecto/clip desconocidos y traversal', async () => {
    expect(await service.getProject('nope')).toBeNull();
    expect(await service.getClip('p1', 'nope')).toBeNull();
    expect(await service.getClip('../etc', 'passwd')).toBeNull();
  });

  test('feedback persiste y valida clip desconocido', async () => {
    const doc = await service.saveFeedback({ projectId: 'p1', clipId: 'tt-a', text: 'ajusta el corte', approve: true });
    expect(doc.clips['tt-a']?.approved).toBe(true);
    expect(doc.clips['tt-a']?.items).toHaveLength(1);
    expect(service.saveFeedback({ projectId: 'p1', clipId: 'zz', text: 'x', approve: false })).rejects.toThrow(/desconocido/);
  });

  test('resolveMedia: clips por allowlist, source e imports; rechaza lo demás', async () => {
    expect((await service.resolveMedia('clips/p1/tt-a.mp4'))?.mediaType).toBe('video/mp4');
    expect((await service.resolveMedia('clips/p1/tt-a.png'))?.mediaType).toBe('image/png');
    expect(await service.resolveMedia('clips/p1/otro.mp4')).toBeNull();
    expect((await service.resolveMedia('source/p1/source.mp4'))?.mediaType).toBe('video/mp4');
    expect((await service.resolveMedia('imports/mac/Movies/a.mp4'))?.mediaType).toBe('video/mp4');
    expect(await service.resolveMedia('imports/../secrets')).toBeNull();
    expect(await service.resolveMedia('descargar/etc/passwd')).toBeNull();
  });

  test('imports con transcript: párrafos y descripción', async () => {
    const imports = await service.listImports();
    expect(imports).toHaveLength(1);
    expect(imports[0]!.paragraphs[0]?.text).toBe('Primera línea del import.');
    expect(imports[0]!.description).toBe('Primera línea del import.');
  });
});
