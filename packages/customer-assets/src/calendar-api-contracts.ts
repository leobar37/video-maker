import type {
  CalendarPackageCustomerView,
  CalendarPackageState,
  CalendarPackageTemplate,
  InstantiateCalendarPackageProposalInput,
} from './calendar-contracts';
export type {
  CreateCalendarPackageRequest,
  ApplyCalendarPackageActionRequest,
  CalendarPackageHistoryView,
  CalendarPackageReport,
} from './calendar-contracts';

export interface CalendarPackageSummary {
  id: string;
  title: string;
  revision: number;
  period: { start: string; end: string };
  scopeAccepted: boolean;
  posts: { total: number; approved: number; delivered: number };
}
export interface CalendarPackageMedia {
  deliveryId: string;
  outputId: string;
  outputName: string;
  mediaType: string;
  sha256: string;
  contentUrl: string;
}
export interface CalendarPackageResource {
  package: CalendarPackageCustomerView;
  media: CalendarPackageMedia[];
  operatorState?: CalendarPackageState;
}

export interface CalendarTemplateRecord {
  id: string;
  clientId: string;
  revision: number;
  digest: string;
  template: CalendarPackageTemplate;
  createdAt: string;
}
export interface CalendarTemplateWriteRequest {
  expectedRevision: number;
  template: CalendarPackageTemplate;
}
export interface CalendarTemplatePackageRequest {
  templateId: string;
  templateRevision: number;
  input: InstantiateCalendarPackageProposalInput;
}
