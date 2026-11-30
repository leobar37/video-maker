import { useState } from 'react';
import type { CalendarPackageResource } from '@videomaker/customer-assets';
import {
  calendarPackageActionSchema,
  calendarPublicUrlSchema,
  type CalendarPackageAction,
  type CalendarPackageReport,
} from '@videomaker/customer-assets/calendar';
import { ApiClientError, errorMessage } from '../../api/client';
import { TextAreaField, TextField } from '../../components/forms/fields';
import { ErrorBanner, ErrorState, Spinner } from '../../components/ui/primitives';
import {
  calendarIdempotencyKey,
  useCalendarAction,
  useCalendarPackage,
  useCalendarReport,
} from './hooks';

/** Minor units are exact integers; never truncate, round or silently coerce money. */
export function parseCalendarMinorUnits(value: string): number {
  if (!/^\d+$/.test(value.trim()))
    throw new Error('El importe debe ser un entero de unidades menores, sin decimales.');
  const amount = Number(value.trim());
  if (!Number.isSafeInteger(amount)) throw new Error('El importe excede el rango entero seguro.');
  return amount;
}

function ReportDetails({ report }: { report: CalendarPackageReport }) {
  const amount = (value: number | null) =>
    value === null ? 'Desconocido / incompleto' : `${value} ${report.currency} (unidades menores)`;
  return (
    <section className="card" aria-label="Informe comercial privado">
      <h3>Informe comercial del operador</h3>
      <dl>
        <dt>Precio contratado (última aceptación)</dt>
        <dd>
          {report.contractedPriceMinor === null
            ? 'Sin contrato aceptado'
            : amount(report.contractedPriceMinor)}
        </dd>
        <dt>Precio de la propuesta vigente</dt>
        <dd>{amount(report.proposedPriceMinor)}</dd>
        <dt>Cobros confirmados netos de reembolsos</dt>
        <dd>{amount(report.confirmedCollectedNetMinor)}</dd>
        <dt>Coste estimado total</dt>
        <dd>{amount(report.estimatedCostMinor)}</dd>
        <dt>Coste real total</dt>
        <dd>{amount(report.actualCostMinor)}</dd>
        <dt>Subtotal estimado conocido (no es el total)</dt>
        <dd>{amount(report.knownEstimatedCostMinor)}</dd>
        <dt>Subtotal real conocido (no es el total)</dt>
        <dd>{amount(report.knownActualCostMinor)}</dd>
        <dt>Margen proyectado</dt>
        <dd>{amount(report.projectedMarginMinor)}</dd>
        <dt>Margen realizado</dt>
        <dd>{amount(report.realizedMarginMinor)}</dd>
      </dl>
      <p>
        Costes{' '}
        {report.costsComplete ? 'completos' : 'incompletos: un desconocido nunca equivale a cero'}.
      </p>
      <p>Costes desconocidos: {report.unknownCostIds.join(', ') || 'ninguno registrado'}.</p>
      <p>
        Piezas sin coste de proveedor conocido:{' '}
        {report.unknownProviderPostIds.join(', ') || 'ninguna'}.
      </p>
      <p>
        Progreso: {report.approvedPosts}/{report.totalPosts} aprobadas · {report.deliveredPosts}/
        {report.totalPosts} entregadas.
      </p>
      <p>
        Alcance: {report.scopeAccepted ? 'vigente aceptado' : 'propuesta pendiente de aceptación'}.
      </p>
      <p>Piezas atrasadas: {report.latePostIds.join(', ') || 'ninguna'}.</p>
      <p>Piezas bloqueadas: {report.blockedPostIds.join(', ') || 'ninguna'}.</p>
      <p>Esperando al cliente: {report.waitingCustomerPostIds.join(', ') || 'ninguna'}.</p>
      <p>
        Rondas incluidas: {report.customerRevisionRoundsIncluded}{' '}
        {report.revisionAllowanceScope === 'post' ? 'por pieza' : 'por paquete'} · usadas:{' '}
        {report.customerRevisionRoundsUsed} · restantes:{' '}
        {report.customerRevisionRoundsRemaining ?? 'ver por pieza'}.
      </p>
      <ul>
        {report.postRevisionAllowances.map((entry) => (
          <li key={entry.postId}>
            {entry.postId}: {entry.included} incluidas · {entry.used} usadas · {entry.remaining}{' '}
            restantes
          </li>
        ))}
      </ul>
      <details>
        <summary>Auditoría comercial sanitizada</summary>
        <ul>
          {report.timeline.map((event) => (
            <li key={event.eventId}>
              {event.at} · {event.type}
              {event.postId && ` · ${event.postId}`}
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}

type AccountingKind = 'invoice' | 'payment' | 'cost';
function AccountingForm({
  kind,
  currency,
  disabled,
  prepare,
}: {
  kind: AccountingKind;
  currency: string;
  disabled: boolean;
  prepare: (action: CalendarPackageAction) => void;
}) {
  const [id, setId] = useState('');
  const [status, setStatus] = useState(
    kind === 'invoice' ? 'issued' : kind === 'payment' ? 'pending' : 'unknown',
  );
  const [minor, setMinor] = useState('');
  const [url, setUrl] = useState('');
  const [evidence, setEvidence] = useState('');
  const [reference, setReference] = useState('');
  const [category, setCategory] = useState(kind === 'payment' ? 'collection' : 'provider');
  const [invalid, setInvalid] = useState('');
  const label = kind === 'invoice' ? 'factura' : kind === 'payment' ? 'pago' : 'coste';
  return (
    <form
      className="card"
      aria-label={`Registrar ${label} externo`}
      onSubmit={(event) => {
        event.preventDefault();
        if (disabled) return;
        try {
          if (!evidence.trim()) throw new Error('La evidencia de la declaración es obligatoria.');
          const amountMinor =
            kind === 'cost' && status === 'unknown' ? null : parseCalendarMinorUnits(minor);
          if (kind === 'cost' && status === 'unknown' && minor.trim())
            throw new Error('Un coste desconocido no admite importe: deja el campo vacío.');
          const action = calendarPackageActionSchema.parse(
            kind === 'invoice'
              ? {
                  type: 'record-invoice',
                  invoice: {
                    id: id.trim(),
                    status,
                    amountMinor,
                    currency,
                    url: url.trim(),
                    evidence: evidence.trim(),
                  },
                }
              : kind === 'payment'
                ? {
                    type: 'record-payment',
                    payment: {
                      id: id.trim(),
                      status,
                      kind: category,
                      amountMinor,
                      currency,
                      ...(reference.trim() ? { invoiceId: reference.trim() } : {}),
                      ...(url.trim() ? { url: url.trim() } : {}),
                      evidence: evidence.trim(),
                    },
                  }
                : {
                    type: 'record-cost',
                    cost: {
                      id: id.trim(),
                      status,
                      kind: category,
                      amountMinor,
                      currency,
                      ...(reference.trim() ? { postId: reference.trim() } : {}),
                      evidence: evidence.trim(),
                    },
                  },
          );
          setInvalid('');
          prepare(action);
        } catch (error) {
          setInvalid(errorMessage(error));
        }
      }}
    >
      <h4>Registrar {label} externo</h4>
      <p>
        Moneda del paquete: {currency}. Registro declarado por un administrador humano con evidencia
        externa; no consulta sistemas externos.
      </p>
      <TextField
        label={`ID estable de ${label}`}
        name={`${kind}-id`}
        value={id}
        onChange={setId}
        required
        hint="Usa el mismo ID externo para actualizar su estado; no crees otro registro del mismo movimiento."
      />
      <TextField
        label={`Estado de ${label}`}
        name={`${kind}-status`}
        value={status}
        onChange={setStatus}
        hint={
          kind === 'invoice'
            ? 'issued, overdue, paid o void'
            : kind === 'payment'
              ? 'pending, confirmed o failed'
              : 'unknown, estimated o actual'
        }
      />
      {kind !== 'invoice' && (
        <TextField
          label={kind === 'payment' ? 'Tipo de pago' : 'Tipo de coste'}
          name={`${kind}-kind`}
          value={category}
          onChange={setCategory}
          hint={kind === 'payment' ? 'collection o refund' : 'provider, labor u other'}
        />
      )}
      <TextField
        label={`Importe de ${label} en unidades menores`}
        name={`${kind}-amount`}
        value={minor}
        onChange={setMinor}
        inputMode="numeric"
        hint={
          kind === 'cost'
            ? 'Entero seguro. Para unknown, déjalo vacío: se registra null, nunca cero.'
            : 'Entero seguro sin decimales; por ejemplo, céntimos para PEN.'
        }
      />
      {kind !== 'cost' && (
        <TextField
          label={`Enlace HTTPS de ${label}`}
          name={`${kind}-url`}
          value={url}
          onChange={setUrl}
          hint={
            kind === 'invoice'
              ? 'Obligatorio, sin credenciales ni parámetros secretos.'
              : 'Opcional, sin credenciales ni parámetros secretos.'
          }
        />
      )}
      {kind !== 'invoice' && (
        <TextField
          label={
            kind === 'payment'
              ? 'ID de factura relacionada (opcional)'
              : 'ID de pieza atribuida (opcional)'
          }
          name={`${kind}-reference`}
          value={reference}
          onChange={setReference}
        />
      )}
      <TextAreaField
        label={`Evidencia de ${label}`}
        name={`${kind}-evidence`}
        value={evidence}
        onChange={setEvidence}
      />
      {invalid && <ErrorBanner message={invalid} />}
      <button type="submit" className="btn" disabled={disabled}>
        Revisar registro de {label}
      </button>
    </form>
  );
}

function OperatorCommercial({
  userId,
  clientId,
  resource,
}: {
  userId: string;
  clientId: string;
  resource: CalendarPackageResource;
}) {
  const packageId = resource.package.id;
  const report = useCalendarReport(userId, clientId, packageId, true);
  const packageQuery = useCalendarPackage(userId, clientId, packageId);
  const mutation = useCalendarAction(userId, clientId, packageId);
  const [confirmation, setConfirmation] = useState<{
    action: CalendarPackageAction;
    revision: number;
  } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const disabled = mutation.isPending || mutation.isError || refreshing || packageQuery.isFetching;
  return (
    <section aria-label="Operaciones comerciales del administrador">
      {report.isPending ? (
        <Spinner label="Cargando informe comercial…" />
      ) : report.isError ? (
        <ErrorState
          message={errorMessage(report.error)}
          onRetry={() => {
            void report.refetch();
          }}
        />
      ) : (
        <ReportDetails report={report.data} />
      )}
      <p>
        Una factura marcada paid no confirma un cobro ni satisface por sí sola la condición de pago.
        Los pagos confirmed y los reembolsos se registran por separado. Ningún registro aprueba
        contenido ni autoriza publicación.
      </p>
      {mutation.isError && (
        <ErrorBanner
          message={
            mutation.error instanceof ApiClientError && mutation.error.status === 409
              ? 'Conflicto comercial: revisa la versión vigente y vuelve a confirmar el registro exacto.'
              : errorMessage(mutation.error)
          }
        />
      )}
      <button
        type="button"
        className="btn"
        disabled={mutation.isPending || refreshing}
        onClick={() => {
          setRefreshing(true);
          setConfirmation(null);
          void Promise.all([packageQuery.refetch(), report.refetch()])
            .then(([current, currentReport]) => {
              if (!current.isError && !currentReport.isError) mutation.reset();
            })
            .finally(() => setRefreshing(false));
        }}
      >
        Actualizar informe y revisar versión comercial
      </button>
      {mutation.isSuccess && (
        <p role="status">
          Registro externo guardado. Revisa los estados y el informe actualizados.
        </p>
      )}
      {(['invoice', 'payment', 'cost'] as const).map((kind) => (
        <AccountingForm
          key={kind}
          kind={kind}
          currency={resource.package.commercialSummary.currency}
          disabled={disabled}
          prepare={(action) => setConfirmation({ action, revision: resource.package.revision })}
        />
      ))}
      {confirmation && (
        <section className="card" aria-label="Confirmación de registro externo">
          <h4>Confirmación explícita del administrador</h4>
          <p>
            Declaro este registro externo y su evidencia en la versión {confirmation.revision}. No
            realiza operaciones en un proveedor.
          </p>
          <pre>{JSON.stringify(confirmation.action, null, 2)}</pre>
          {confirmation.revision !== resource.package.revision && (
            <ErrorBanner message="La versión cambió. Revisa el formulario y prepara nuevamente el registro." />
          )}
          <button
            type="button"
            className="btn btn-primary"
            disabled={disabled || confirmation.revision !== resource.package.revision}
            onClick={() => {
              if (disabled || confirmation.revision !== resource.package.revision) return;
              mutation.mutate(
                {
                  input: { expectedRevision: confirmation.revision, action: confirmation.action },
                  idempotencyKey: calendarIdempotencyKey(),
                },
                { onSuccess: () => setConfirmation(null) },
              );
            }}
          >
            Confirmar registro externo con evidencia
          </button>
          <button
            type="button"
            className="btn"
            disabled={mutation.isPending}
            onClick={() => setConfirmation(null)}
          >
            Cancelar confirmación
          </button>
        </section>
      )}
      {mutation.isError &&
        !(mutation.error instanceof ApiClientError && mutation.error.status === 409) &&
        mutation.variables && (
          <button
            type="button"
            className="btn"
            disabled={mutation.isPending || refreshing}
            onClick={() =>
              mutation.mutate(mutation.variables!, { onSuccess: () => setConfirmation(null) })
            }
          >
            Reintentar registro con la misma clave
          </button>
        )}
    </section>
  );
}

/** Members only receive their allowlisted billing projection; private hooks live in the admin child. */
export function CalendarCommercialPanel({
  userId,
  clientId,
  resource,
  operator,
}: {
  userId: string;
  clientId: string;
  resource: CalendarPackageResource;
  operator: boolean;
}) {
  const invoices = [
    ...new Map(resource.package.invoices.map((entry) => [entry.id, entry])).values(),
  ];
  const payments = [
    ...new Map(resource.package.payments.map((entry) => [entry.id, entry])).values(),
  ];
  return (
    <section aria-label="Facturación y pagos del paquete">
      <h3>Facturas y pagos externos</h3>
      <p>
        Estados declarados por el operador. Factura pagada y pago confirmado son registros
        distintos; no conceden aprobación editorial ni permiso de publicación.
      </p>
      {!invoices.length && <p>Sin facturas registradas.</p>}
      <ul>
        {invoices.map((invoice) => (
          <li key={invoice.id}>
            Factura {invoice.id} · {invoice.status} · {invoice.amountMinor} {invoice.currency}{' '}
            (unidades menores)
            {calendarPublicUrlSchema.safeParse(invoice.url).success && (
              <>
                {' '}
                ·{' '}
                <a href={invoice.url} target="_blank" rel="noopener noreferrer">
                  Ver factura externa
                </a>
              </>
            )}
          </li>
        ))}
      </ul>
      {!payments.length && <p>Sin pagos registrados.</p>}
      <ul>
        {payments.map((payment) => (
          <li key={payment.id}>
            {payment.kind === 'refund' ? 'Reembolso' : 'Cobro'} {payment.id} · {payment.status} ·{' '}
            {payment.amountMinor} {payment.currency} (unidades menores)
            {payment.invoiceId && ` · factura ${payment.invoiceId}`}
            {payment.url && calendarPublicUrlSchema.safeParse(payment.url).success && (
              <>
                {' '}
                ·{' '}
                <a href={payment.url} target="_blank" rel="noopener noreferrer">
                  Ver pago externo
                </a>
              </>
            )}
          </li>
        ))}
      </ul>
      <p>
        Cobros confirmados:{' '}
        {payments
          .filter((entry) => entry.kind === 'collection' && entry.status === 'confirmed')
          .map((entry) => `${entry.id}: ${entry.amountMinor} ${entry.currency}`)
          .join(', ') || 'ninguno'}
        .
      </p>
      <p>
        Reembolsos confirmados:{' '}
        {payments
          .filter((entry) => entry.kind === 'refund' && entry.status === 'confirmed')
          .map((entry) => `${entry.id}: ${entry.amountMinor} ${entry.currency}`)
          .join(', ') || 'ninguno'}
        .
      </p>
      {operator && resource.operatorState && (
        <OperatorCommercial userId={userId} clientId={clientId} resource={resource} />
      )}
    </section>
  );
}
