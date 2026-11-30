import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  ApplyCalendarPackageActionRequest,
  CreateCalendarPackageRequest,
  CalendarTemplatePackageRequest,
  CalendarTemplateWriteRequest,
} from '@videomaker/customer-assets';
import { portal } from '../../api/client';
import { clientScopeKey } from '../../api/keys';

export const calendarPackagesKey = (userId: string, clientId: string) =>
  [...clientScopeKey(userId, clientId), 'calendar-packages'] as const;
export const calendarPackageKey = (userId: string, clientId: string, packageId: string) =>
  [...calendarPackagesKey(userId, clientId), packageId] as const;

export function useCalendarPackages(userId: string, clientId: string) {
  return useQuery({
    queryKey: calendarPackagesKey(userId, clientId),
    queryFn: () => portal.listCalendarPackages(clientId),
    retry: false,
  });
}
export function useCalendarPackage(userId: string, clientId: string, packageId: string) {
  return useQuery({
    queryKey: calendarPackageKey(userId, clientId, packageId),
    queryFn: () => portal.getCalendarPackage(clientId, packageId),
    retry: false,
  });
}

/** A key belongs to one explicit submission; never retry a decision automatically. */
export function calendarIdempotencyKey(): string {
  return crypto.randomUUID();
}
export function useCreateCalendarPackage(userId: string, clientId: string) {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: ({
      input,
      idempotencyKey,
    }: {
      input: CreateCalendarPackageRequest;
      idempotencyKey: string;
    }) => portal.createCalendarPackage(clientId, input, idempotencyKey),
    retry: false,
    onSuccess: (resource) => {
      cache.setQueryData(calendarPackageKey(userId, clientId, resource.package.id), resource);
    },
    onSettled: async () => {
      await cache.invalidateQueries({ queryKey: calendarPackagesKey(userId, clientId) });
    },
  });
}
export function useCalendarAction(userId: string, clientId: string, packageId: string) {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: ({
      input,
      idempotencyKey,
    }: {
      input: ApplyCalendarPackageActionRequest;
      idempotencyKey: string;
    }) => portal.applyCalendarPackageAction(clientId, packageId, input, idempotencyKey),
    retry: false,
    onSuccess: (resource) =>
      cache.setQueryData(calendarPackageKey(userId, clientId, packageId), resource),
    // Conflicts must refresh the exact visible proposal/review before another decision.
    onSettled: async () => {
      await cache.invalidateQueries({ queryKey: calendarPackagesKey(userId, clientId) });
    },
  });
}

export const calendarReportKey = (userId: string, clientId: string, packageId: string) =>
  [...calendarPackageKey(userId, clientId, packageId), 'report'] as const;
export const calendarTemplatesKey = (userId: string, clientId: string) =>
  [...clientScopeKey(userId, clientId), 'calendar-templates'] as const;

/** Private queries are disabled unless the caller is an authorized operator. */
export function useCalendarReport(
  userId: string,
  clientId: string,
  packageId: string,
  operator: boolean,
) {
  return useQuery({
    queryKey: calendarReportKey(userId, clientId, packageId),
    queryFn: () => portal.getCalendarPackageReport(clientId, packageId),
    enabled: operator,
    retry: false,
  });
}

export function useCalendarTemplates(userId: string, clientId: string, operator: boolean) {
  return useQuery({
    queryKey: calendarTemplatesKey(userId, clientId),
    queryFn: () => portal.listCalendarTemplates(clientId),
    enabled: operator,
    retry: false,
  });
}

export function useSaveCalendarTemplate(userId: string, clientId: string) {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: ({
      input,
      idempotencyKey,
    }: {
      input: CalendarTemplateWriteRequest;
      idempotencyKey: string;
    }) => portal.saveCalendarTemplate(clientId, input, idempotencyKey),
    retry: false,
    onSettled: async () => {
      await cache.invalidateQueries({ queryKey: calendarTemplatesKey(userId, clientId) });
    },
  });
}

export function useCreateCalendarPackageFromTemplate(userId: string, clientId: string) {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: ({
      input,
      idempotencyKey,
    }: {
      input: CalendarTemplatePackageRequest;
      idempotencyKey: string;
    }) => portal.createCalendarPackageFromTemplate(clientId, input, idempotencyKey),
    retry: false,
    onSuccess: (resource) => {
      cache.setQueryData(calendarPackageKey(userId, clientId, resource.package.id), resource);
    },
    onSettled: async () => {
      await cache.invalidateQueries({ queryKey: calendarPackagesKey(userId, clientId) });
    },
  });
}
