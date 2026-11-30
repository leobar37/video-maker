/**
 * Stub de CLIENTE para `@/server/app` (alias solo en el entorno client del
 * build): el módulo real toca filesystem/creator y jamás debe entrar al
 * bundle del browser. Cualquier uso en cliente lanza error explícito.
 */
const unavailable = (name: string): never => {
  throw new Error(`${name} solo está disponible en el servidor del dashboard`);
};

export const repoRoot = unavailable('repoRoot');
export const clipsService = new Proxy({}, { get: (_t, prop) => () => unavailable(`clipsService.${String(prop)}`) }) as never;
export const csrfToken = '';
export const dashboardCsrfToken = '';
export function assertCsrf(): void { unavailable('assertCsrf'); }
export async function preparePublication(): Promise<never> { return unavailable('preparePublication'); }
export async function confirmPublication(): Promise<never> { return unavailable('confirmPublication'); }
export async function refreshStatus(): Promise<never> { return unavailable('refreshStatus'); }
export async function prepareClip(): Promise<never> { return unavailable('prepareClip'); }
export async function confirmClip(): Promise<never> { return unavailable('confirmClip'); }
export async function refreshClip(): Promise<never> { return unavailable('refreshClip'); }
export async function readMediaRange(): Promise<never> { return unavailable('readMediaRange'); }
import { z } from 'zod';
const passthrough = z.object({}).passthrough();
export const ConfirmPublicationInputSchema = passthrough;
export const PreparePublicationInputSchema = passthrough;
export const StatusInputSchema = passthrough;
