import { useState } from 'react';
import type {
  CalendarTemplateRecord,
  CalendarTemplatePackageRequest,
} from '@videomaker/customer-assets';
import {
  CalendarPackageTemplateSchema,
  instantiateCalendarPackageProposal,
  type CalendarTerms,
  type InstantiateCalendarPackageProposalInput,
} from '@videomaker/customer-assets/calendar';
import { ApiClientError, errorMessage } from '../../api/client';
import { TextAreaField, TextField } from '../../components/forms/fields';
import { ErrorBanner, ErrorState, Spinner } from '../../components/ui/primitives';
import { parseCalendarMinorUnits } from './CalendarCommercialPanel';
import {
  calendarIdempotencyKey,
  useCalendarTemplates,
  useSaveCalendarTemplate,
  useCreateCalendarPackageFromTemplate,
} from './hooks';

function OfferTerms({ terms }: { terms: CalendarTerms }) {
  return (
    <section aria-label="Términos exactos de la oferta">
      <p>
        Precio explícito: {terms.priceMinor} {terms.currency} (unidades menores).
      </p>
      <ul>
        {terms.deliverables.map((mix, index) => (
          <li key={index}>
            {mix.count} × {mix.format} · {mix.platforms.join(', ')}
          </li>
        ))}
      </ul>
      <p>
        Plazo: {terms.turnaroundDays} días · revisiones: {terms.customerRevisionRounds}{' '}
        {terms.revisionAllowanceScope === 'post' ? 'por pieza' : 'por paquete'}.
      </p>
      <p>Exclusiones: {terms.exclusions.join('; ') || 'ninguna declarada'}.</p>
      <ul>
        {terms.addons.map((addon) => (
          <li key={addon.id}>
            Adicional {addon.id}: {addon.description} · {addon.priceMinor} {terms.currency}
          </li>
        ))}
      </ul>
      <p>
        Excedentes:{' '}
        {terms.overage
          ? `${terms.overage.description} · ${terms.overage.priceMinor} ${terms.currency}`
          : 'sin tarifa declarada; requieren enmienda aceptada'}
        .
      </p>
      <p>
        Condición de pago: {terms.paymentGate}
        {terms.depositMinor !== undefined &&
          ` · depósito ${terms.depositMinor} ${terms.currency}`}{' '}
        · secuencia: {terms.sequentialPolicy}.
      </p>
    </section>
  );
}

function OperatorTemplateManager({
  userId,
  clientId,
  onCreated,
}: {
  userId: string;
  clientId: string;
  onCreated: (id: string) => void;
}) {
  const query = useCalendarTemplates(userId, clientId, true);
  const save = useSaveCalendarTemplate(userId, clientId);
  const create = useCreateCalendarPackageFromTemplate(userId, clientId);
  const [descriptor, setDescriptor] = useState('');
  const [expectedRevision, setExpectedRevision] = useState('0');
  const [editorId, setEditorId] = useState<string | null>(null);
  const [editorRevision, setEditorRevision] = useState<number | null>(null);
  const [selected, setSelected] = useState<{ id: string; revision: number } | null>(null);
  const [fragments, setFragments] = useState('');
  const [invalid, setInvalid] = useState('');
  const [preview, setPreview] = useState<{
    request: CalendarTemplatePackageRequest;
    terms: CalendarTerms;
  } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const record = query.data?.items.find(
    (entry) =>
      selected !== null &&
      entry.clientId === clientId &&
      entry.id === selected.id &&
      entry.revision === selected.revision,
  );
  const blocked =
    query.isFetching ||
    save.isPending ||
    create.isPending ||
    save.isError ||
    create.isError ||
    refreshing;
  const failure = save.isError ? save.error : create.isError ? create.error : null;
  const edit = (entry: CalendarTemplateRecord) => {
    setDescriptor(JSON.stringify(entry.template, null, 2));
    setExpectedRevision(String(entry.revision));
    setEditorId(entry.id);
    setEditorRevision(entry.revision);
    setInvalid('');
  };
  return (
    <section className="card" aria-label="Ofertas reutilizables del cliente">
      <h2>Ofertas reutilizables y versiones inmutables</h2>
      <p>
        Solo para este cliente. Los términos y precios provienen de tu entrada explícita; una nueva
        versión nunca modifica un paquete aceptado.
      </p>
      {query.isPending ? (
        <Spinner label="Cargando ofertas del cliente…" />
      ) : query.isError ? (
        <ErrorState
          message={errorMessage(query.error)}
          onRetry={() => {
            void query.refetch();
          }}
        />
      ) : !query.data.items.length ? (
        <p>Sin ofertas guardadas para este cliente.</p>
      ) : (
        query.data.items
          .filter((entry) => entry.clientId === clientId)
          .map((entry) => (
            <article className="card" key={`${entry.id}:${entry.revision}`}>
              <h3>
                {entry.template.name} · versión {entry.revision}
              </h3>
              <p>{entry.template.description}</p>
              <p>
                ID {entry.id} · período de referencia {entry.template.periodDays} días ·{' '}
                {entry.createdAt}
              </p>
              <p className="field-hint">Huella exacta: {entry.digest}</p>
              <OfferTerms terms={entry.template.terms} />
              <button type="button" className="btn" disabled={blocked} onClick={() => edit(entry)}>
                Editar oferta {entry.id} desde versión {entry.revision}
              </button>
              <button
                type="button"
                className="btn"
                disabled={blocked}
                aria-pressed={
                  record !== undefined &&
                  record.id === entry.id &&
                  record.revision === entry.revision
                }
                onClick={() => {
                  setSelected({ id: entry.id, revision: entry.revision });
                  setPreview(null);
                }}
              >
                Usar oferta {entry.id} versión {entry.revision}
              </button>
            </article>
          ))
      )}
      {failure && (
        <ErrorBanner
          message={
            failure instanceof ApiClientError && failure.status === 409
              ? 'Conflicto de versión: actualiza las ofertas y revisa la versión exacta antes de volver a enviar.'
              : errorMessage(failure)
          }
        />
      )}
      <button
        type="button"
        className="btn"
        disabled={save.isPending || create.isPending || refreshing}
        onClick={() => {
          setRefreshing(true);
          setPreview(null);
          void query
            .refetch()
            .then((result) => {
              if (!result.isError) {
                save.reset();
                create.reset();
                const latest = result.data?.items
                  .filter((entry) => entry.clientId === clientId && entry.id === editorId)
                  .toSorted((a, b) => b.revision - a.revision)[0];
                if (latest) edit(latest);
              }
            })
            .finally(() => setRefreshing(false));
        }}
      >
        Actualizar ofertas y revisar versiones
      </button>
      <form
        aria-label="Guardar versión de oferta"
        onSubmit={(event) => {
          event.preventDefault();
          if (blocked) return;
          try {
            const template = CalendarPackageTemplateSchema.parse(JSON.parse(descriptor));
            const revision = parseCalendarMinorUnits(expectedRevision);
            if (editorId && template.id !== editorId)
              throw new Error(
                'Para versionar una oferta conserva su ID. Usa una oferta nueva para otro ID.',
              );
            if (!editorId && revision !== 0)
              throw new Error(
                'Selecciona la versión existente antes de guardar una actualización.',
              );
            if (editorId && revision !== editorRevision)
              throw new Error(
                'La revisión esperada debe ser la versión seleccionada. Actualiza las ofertas antes de cambiarla.',
              );
            setInvalid('');
            save.mutate(
              {
                input: { expectedRevision: revision, template },
                idempotencyKey: calendarIdempotencyKey(),
              },
              { onSuccess: (saved) => edit(saved) },
            );
          } catch (error) {
            setInvalid(errorMessage(error));
          }
        }}
      >
        <h3>
          {editorId ? `Nueva versión de ${editorId}` : 'Crear oferta con términos explícitos'}
        </h3>
        <p>
          JSON exacto: id, name, description, periodDays y terms (currency, priceMinor, deliverables
          con format/platforms/count, customerRevisionRounds, revisionAllowanceScope,
          turnaroundDays, exclusions, addons, overage opcional, paymentGate y sequentialPolicy). No
          se inventan precios.
        </p>
        <TextAreaField
          label="Oferta completa (JSON)"
          name="template-descriptor"
          value={descriptor}
          onChange={setDescriptor}
          rows={10}
        />
        <TextField
          label="Revisión esperada de la oferta"
          name="template-expected-revision"
          value={expectedRevision}
          onChange={setExpectedRevision}
          hint="0 para crear; para actualizar, la revisión exacta seleccionada."
          inputMode="numeric"
        />
        <button type="submit" className="btn btn-primary" disabled={blocked}>
          Guardar versión exacta de oferta
        </button>
        <button
          type="button"
          className="btn"
          disabled={blocked}
          onClick={() => {
            setEditorId(null);
            setEditorRevision(null);
            setDescriptor('');
            setExpectedRevision('0');
            setInvalid('');
          }}
        >
          Preparar oferta nueva
        </button>
      </form>
      {save.isSuccess && (
        <p role="status">
          Versión de oferta guardada. Los paquetes existentes permanecen intactos.
        </p>
      )}
      <form
        aria-label="Crear paquete desde oferta exacta"
        onSubmit={(event) => {
          event.preventDefault();
          if (blocked || !record) return;
          try {
            const input = JSON.parse(fragments) as InstantiateCalendarPackageProposalInput;
            const proposal = instantiateCalendarPackageProposal(record.template, input);
            if (proposal.clientId !== clientId)
              throw new Error('Los fragmentos pertenecen a otro cliente.');
            setInvalid('');
            setPreview({
              request: { templateId: record.id, templateRevision: record.revision, input },
              terms: proposal.terms,
            });
          } catch (error) {
            setInvalid(errorMessage(error));
            setPreview(null);
          }
        }}
      >
        <h3>Paquete completo desde una versión explícita</h3>
        <p>
          {record
            ? `Oferta seleccionada: ${record.id}, versión ${record.revision}, huella ${record.digest}.`
            : 'Selecciona una versión de oferta de la lista.'}
        </p>
        <p>
          Pega los fragmentos de propuesta: id, clientId, studioClientId, title, period, ownership
          privada, weeklyPlans con sus huellas originales y posts completos. Los cambios opcionales
          de terms son explícitos y se muestran antes de crear. El cliente debe aceptar la propuesta
          resultante.
        </p>
        <TextAreaField
          label="Fragmentos fuente del paquete (JSON)"
          name="template-source-fragments"
          value={fragments}
          onChange={(value) => {
            setFragments(value);
            setPreview(null);
          }}
          rows={10}
        />
        <button type="submit" className="btn" disabled={blocked || !record}>
          Revisar paquete desde versión seleccionada
        </button>
      </form>
      {invalid && <ErrorBanner message={invalid} />}
      {preview && (
        <section className="card" aria-label="Confirmación de paquete desde oferta">
          <h3>Propuesta exacta preparada</h3>
          <p>
            Oferta {preview.request.templateId} · versión {preview.request.templateRevision}
          </p>
          <OfferTerms terms={preview.terms} />
          <pre>{JSON.stringify(preview.request.input, null, 2)}</pre>
          <button
            type="button"
            className="btn btn-primary"
            disabled={
              blocked ||
              !record ||
              record.id !== preview.request.templateId ||
              record.revision !== preview.request.templateRevision
            }
            onClick={() => {
              if (
                blocked ||
                !record ||
                record.id !== preview.request.templateId ||
                record.revision !== preview.request.templateRevision
              )
                return;
              create.mutate(
                { input: preview.request, idempotencyKey: calendarIdempotencyKey() },
                {
                  onSuccess: (resource) => {
                    setPreview(null);
                    onCreated(resource.package.id);
                  },
                },
              );
            }}
          >
            Crear paquete con esta oferta y fuentes exactas
          </button>
          <button
            type="button"
            className="btn"
            disabled={create.isPending}
            onClick={() => setPreview(null)}
          >
            Cancelar paquete preparado
          </button>
        </section>
      )}
      {failure &&
        !(failure instanceof ApiClientError && failure.status === 409) &&
        (save.isError ? save.variables : create.variables) && (
          <button
            type="button"
            className="btn"
            disabled={save.isPending || create.isPending || refreshing}
            onClick={() => {
              if (save.isError && save.variables)
                save.mutate(save.variables, { onSuccess: (saved) => edit(saved) });
              else if (create.isError && create.variables)
                create.mutate(create.variables, {
                  onSuccess: (resource) => {
                    setPreview(null);
                    onCreated(resource.package.id);
                  },
                });
            }}
          >
            Reintentar oferta con la misma clave
          </button>
        )}
    </section>
  );
}

export function CalendarTemplateManager({
  userId,
  clientId,
  operator,
  onCreated,
}: {
  userId: string;
  clientId: string;
  operator: boolean;
  onCreated: (id: string) => void;
}) {
  return operator ? (
    <OperatorTemplateManager userId={userId} clientId={clientId} onCreated={onCreated} />
  ) : null;
}
