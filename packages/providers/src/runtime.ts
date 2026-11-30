/**
 * Concrete implementations of the injectable primitives from `./ports`:
 * a wall-clock and a Bun-backed process runner (used for the ffmpeg
 * transcode steps behind the media adapters).
 */
import { execFile } from 'node:child_process';
import type { Clock, ProcessResult, ProcessRunner } from './ports';

/** Wall clock. Tests inject a fixed `Clock` instead. */
export const systemClock: Clock = {
  now: () => new Date(),
};

/**
 * `ProcessRunner` sobre `Bun.spawn` cuando existe; en Node (p. ej. el SSR del
 * dashboard) usa `child_process` con el mismo contrato: nunca lanza por exit
 * code distinto de cero y captura stdout/stderr completos.
 */
export const bunProcessRunner: ProcessRunner = {
  async run(
    command: string,
    args: string[],
    opts?: { cwd?: string; env?: Record<string, string> },
  ): Promise<ProcessResult> {
    if (typeof Bun === 'undefined') {
      const { stdout, stderr, code } = await new Promise<{ stdout: string; stderr: string; code: number }>((resolve, reject) => {
        execFile(
          command,
          args,
          { cwd: opts?.cwd, env: { ...process.env, ...(opts?.env ?? {}) }, maxBuffer: 64 * 1024 * 1024 },
          (error, out, err) => {
            const exitCode = typeof (error as { code?: unknown })?.code === 'number' ? (error as { code: number }).code : null;
            if (error !== null && exitCode === null) reject(error);
            else resolve({ stdout: String(out), stderr: String(err), code: exitCode ?? 0 });
          },
        );
      });
      return { code, stdout, stderr };
    }
    const proc = Bun.spawn([command, ...args], {
      cwd: opts?.cwd,
      env: { ...process.env, ...(opts?.env ?? {}) },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { code, stdout, stderr };
  },
};
