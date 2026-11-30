import { useState } from 'react';
import type { CalendarPackageMedia, CalendarPackageResource } from '@videomaker/customer-assets';
import {
  calendarPackageActionSchema,
  calendarProposalSchema,
} from '@videomaker/customer-assets/calendar';
import type {
  CalendarPackageAction,
  CalendarPackageCustomerView,
  CalendarProposal,
} from '@videomaker/customer-assets/calendar';
import { ApiClientError, errorMessage } from '../../api/client';
import { TextAreaField, TextField } from '../../components/forms/fields';
import {
  Badge,
  EmptyState,
  ErrorBanner,
  ErrorState,
  Spinner,
} from '../../components/ui/primitives';
import { useSession } from '../auth/session';
import {
  calendarIdempotencyKey,
  useCalendarAction,
  useCalendarPackage,
  useCalendarPackages,
  useCreateCalendarPackage,
} from './hooks';
import { CalendarCommercialPanel } from './CalendarCommercialPanel';
import { CalendarTemplateManager } from './CalendarTemplateManager';

const STAGES: Record<string, string> = {
  queued: 'Planificado',
  'in-production': 'En producción',
  blocked: 'Bloqueado',
  review: 'En revisión',
  approved: 'Aprobado',
  delivered: 'Entregado',
};
const PUBLICATION_STATES: Record<string, string> = {
  scheduled: 'Programado (no publicado)',
  submitted: 'Enviado (sin confirmar)',
  pending: 'Pendiente (sin confirmar)',
  uncertain: 'Resultado desconocido: requiere conciliación',
  published: 'Publicado: recibo registrado',
  failed: 'Fallido',
};
const money = (minor: number, currency: string) =>
  new Intl.NumberFormat('es', { style: 'currency', currency }).format(minor / 100);

/** Accept only the exact protected endpoint generated for this verified output. */
export function safeCalendarMediaUrl(media: CalendarPackageMedia): string | null {
  const expected = `/api/v1/deliveries/${encodeURIComponent(media.deliveryId)}/outputs/${encodeURIComponent(media.outputName)}`;
  return media.contentUrl === expected ? expected : null;
}

function ProposalDetails({ proposal }: { proposal: CalendarProposal }) {
  const { terms } = proposal;
  return (
    <>
      <p>
        {proposal.period.start} — {proposal.period.end} · Propiedad del cliente · Privado
      </p>
      <p>
        <strong>Precio del alcance: {money(terms.priceMinor, terms.currency)}</strong>
      </p>
      <p>
        Revisiones incluidas: {terms.customerRevisionRounds}{' '}
        {terms.revisionAllowanceScope === 'post' ? 'por pieza' : 'para todo el paquete'}. Plazo de
        respuesta: {terms.turnaroundDays} días.
      </p>
      <p>
        Condición de pago:{' '}
        {terms.paymentGate === 'none'
          ? 'sin bloqueo por pago'
          : terms.paymentGate === 'deposit'
            ? `anticipo de ${money(terms.depositMinor ?? 0, terms.currency)}`
            : 'pago completo'}
        . Producción secuencial:{' '}
        {terms.sequentialPolicy === 'predecessor-approved'
          ? 'predecesor aprobado'
          : 'predecesor entregado'}
        .
      </p>
      <h4>Entregables incluidos</h4>
      <ul>
        {terms.deliverables.map((entry, index) => (
          <li key={index}>
            {entry.count} · {entry.format} · {entry.platforms.join(', ')}
          </li>
        ))}
      </ul>
      <h4>Exclusiones</h4>
      {terms.exclusions.length ? (
        <ul>
          {terms.exclusions.map((entry, index) => (
            <li key={index}>{entry}</li>
          ))}
        </ul>
      ) : (
        <p>Sin exclusiones declaradas.</p>
      )}
      <h4>Adicionales y excedentes</h4>
      {terms.addons.length ? (
        <ul>
          {terms.addons.map((entry) => (
            <li key={entry.id}>
              {entry.description}: {money(entry.priceMinor, terms.currency)}
            </li>
          ))}
        </ul>
      ) : (
        <p>Sin adicionales declarados.</p>
      )}
      <p>
        {terms.overage
          ? `${terms.overage.description}: ${money(terms.overage.priceMinor, terms.currency)}`
          : 'Sin tarifa de excedente acordada; requiere enmienda aceptada.'}
      </p>
      {proposal.context?.stuff && (
        <p>
          Contexto Stuff: {proposal.context.stuff.appId} {proposal.context.stuff.publicUrl}
        </p>
      )}
      {proposal.context?.avileo && (
        <p>
          Contexto Avileo verificado: {proposal.context.avileo.businessName} ·{' '}
          {proposal.context.avileo.origin} · {proposal.context.avileo.storefrontUrl}
        </p>
      )}
      {proposal.weeklyPlans.map((week) => (
        <section key={week.id} aria-label={`Semana ${week.week}`}>
          <h4>
            Semana {week.week} · revisión {week.revision}
          </h4>
          <p className="field-hint">Huella del plan: {week.digest}</p>
          <ul>
            {week.items.map((item) => (
              <li key={item.id}>
                <strong>{item.title}</strong>
                {item.description && <p>{item.description}</p>}
              </li>
            ))}
          </ul>
          <ol>
            {proposal.posts
              .filter((post) => post.weeklyPlanId === week.id)
              .sort((a, b) => a.sequence - b.sequence)
              .map((post) => (
                <li key={post.id}>
                  <strong>
                    {post.sequence}. {post.title}
                  </strong>
                  <p>{post.brief}</p>
                  <p>
                    {post.format} · {post.platforms.join(', ')} · Fecha límite: {post.dueAt}
                  </p>
                  <p>Dependencias: {post.dependsOn.join(', ') || 'ninguna'}</p>
                </li>
              ))}
          </ol>
        </section>
      ))}
    </>
  );
}

function CreatePackage({
  userId,
  clientId,
  onCreated,
}: {
  userId: string;
  clientId: string;
  onCreated: (id: string) => void;
}) {
  const mutation = useCreateCalendarPackage(userId, clientId);
  const [descriptor, setDescriptor] = useState('');
  const [invalid, setInvalid] = useState('');
  return (
    <details className="card">
      <summary>Operador: crear paquete desde propuesta completa</summary>
      <p>
        Importa el descriptor de propuesta con todas las semanas, propiedad privada, términos y
        piezas. Los IDs deben corresponder a este cliente. No genera contenido ni publica.
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (mutation.isPending || mutation.isError) return;
          try {
            const proposal = calendarProposalSchema.parse(JSON.parse(descriptor));
            if (proposal.clientId !== clientId)
              throw new Error('La propuesta pertenece a otro cliente.');
            setInvalid('');
            mutation.mutate(
              { input: { proposal }, idempotencyKey: calendarIdempotencyKey() },
              { onSuccess: (resource) => onCreated(resource.package.id) },
            );
          } catch (error) {
            setInvalid(errorMessage(error));
          }
        }}
      >
        <TextAreaField
          label="Propuesta completa (JSON)"
          name="proposal"
          value={descriptor}
          onChange={(value) => {
            setDescriptor(value);
            if (!mutation.isPending) mutation.reset();
          }}
          rows={10}
          error={invalid || undefined}
        />
        {mutation.isError && (
          <ErrorBanner
            message={
              mutation.error instanceof ApiClientError && mutation.error.status === 409
                ? 'Conflicto al crear: revisa los paquetes actualizados y corrige el descriptor antes de volver a enviar.'
                : errorMessage(mutation.error)
            }
          />
        )}
        {mutation.isError &&
          !(mutation.error instanceof ApiClientError && mutation.error.status === 409) &&
          mutation.variables && (
            <button
              className="btn"
              type="button"
              onClick={() =>
                mutation.mutate(mutation.variables!, {
                  onSuccess: (resource) => onCreated(resource.package.id),
                })
              }
            >
              Reintentar creación con la misma clave
            </button>
          )}
        <button
          className="btn btn-primary"
          disabled={mutation.isPending || mutation.isError}
          type="submit"
        >
          {mutation.isPending ? 'Creando…' : 'Crear paquete'}
        </button>
      </form>
    </details>
  );
}

const OPERATOR_ACTIONS = [
  ['propose', 'Proponer nueva versión'],
  ['amend', 'Proponer enmienda comercial'],
  ['bind-production', 'Vincular producción exacta'],
  ['start', 'Iniciar siguiente pieza'],
  ['block', 'Bloquear pieza'],
  ['retry', 'Reintentar pieza'],
  ['internal-correction', 'Corrección interna (sin consumir ronda)'],
  ['bind-review', 'Vincular nueva revisión visible'],
  ['deliver', 'Marcar entrega aprobada'],
  ['configure-publication', 'Configurar cuentas y programación'],
  ['record-publication', 'Registrar recibo de publicación'],
  ['reconcile-publication', 'Conciliar resultado desconocido'],
] as const;

function OperatorControls({
  resource,
  pending,
  disabled,
  submit,
}: {
  resource: CalendarPackageResource;
  pending: boolean;
  disabled: boolean;
  submit: (action: CalendarPackageAction) => void;
}) {
  const [descriptor, setDescriptor] = useState('');
  const [invalid, setInvalid] = useState('');
  const current = resource.package.proposalRevisions.find(
    (entry) => entry.digest === resource.package.currentProposalDigest,
  )!;
  const next =
    resource.package.posts.find(
      (post) => post.stage !== 'delivered' && post.stage !== 'approved',
    ) ?? resource.package.posts[0];
  const [postId, setPostId] = useState(next?.id ?? '');
  const [producerId, setProducerId] = useState('');
  const [reason, setReason] = useState('');
  const selected = resource.package.posts.find((post) => post.id === postId);
  const selectedState = resource.operatorState?.posts.find((post) => post.id === postId);
  const planned = current.proposal.posts.find((post) => post.id === postId);
  const previous = current.proposal.posts.find(
    (post) => planned && post.sequence === planned.sequence - 1,
  );
  const dependencyIds = planned ? [...planned.dependsOn, ...(previous ? [previous.id] : [])] : [];
  const dependenciesReady =
    Boolean(planned) &&
    dependencyIds.every((id) => {
      const predecessor = resource.package.posts.find((post) => post.id === id);
      return current.proposal.terms.sequentialPolicy === 'predecessor-delivered'
        ? predecessor?.stage === 'delivered'
        : predecessor?.stage === 'approved' || predecessor?.stage === 'delivered';
    });
  const canProduce =
    resource.package.scopeAccepted &&
    Boolean(selectedState?.binding) &&
    dependenciesReady &&
    !resource.package.posts.some((post) => post.stage === 'in-production');
  const simpleAction = (action: CalendarPackageAction) => {
    const parsed = calendarPackageActionSchema.safeParse(action);
    if (!parsed.success) {
      setInvalid(parsed.error.message);
      return;
    }
    setInvalid('');
    submit(parsed.data);
  };
  const placeholders: Record<string, Record<string, unknown>> = {
    propose: { type: 'propose', proposal: current.proposal },
    amend: { type: 'amend', proposal: current.proposal, reason: '' },
    'bind-production': {
      type: 'bind-production',
      postId: next?.id,
      binding: {
        studio: { projectId: '', assetId: '', revisionId: '', rootHash: '' },
        verified: true,
      },
    },
    start: { type: 'start', postId: next?.id, producerId: '', attemptId: '' },
    block: { type: 'block', postId: next?.id, reason: '' },
    retry: { type: 'retry', postId: next?.id, producerId: '', attemptId: '', reason: '' },
    'internal-correction': { type: 'internal-correction', postId: next?.id, reason: '' },
    'bind-review': {
      type: 'bind-review',
      postId: next?.id,
      review: {
        studio: { projectId: '', assetId: '', revisionId: '', rootHash: '' },
        delivery: {
          deliveryId: '',
          outputId: '',
          sha256: '',
          verified: true,
          visibility: 'client_visible',
        },
        caption: '',
        captionDigest: '',
        mediaDigest: '',
      },
    },
    deliver: {
      type: 'deliver',
      postId,
      reviewDigest: selected?.activeReviewDigest ?? '',
      evidence: '',
    },
    'configure-publication': {
      type: 'configure-publication',
      postId: next?.id,
      configuration: {
        targets: [{ platform: 'instagram', profileId: '', accountId: '' }],
        profileDigest: '',
        scheduleAt: null,
        payloadDigest: '',
      },
    },
    'record-publication': {
      type: 'record-publication',
      postId: next?.id,
      attemptId: '',
      status: 'uncertain',
      evidence: '',
    },
    'reconcile-publication': {
      type: 'reconcile-publication',
      postId: next?.id,
      attemptId: '',
      status: 'published',
      evidence: '',
    },
  };
  return (
    <details className="card">
      <summary>Operador: cumplimiento secuencial y recibos</summary>
      <p>
        1. Alcance aceptado y pago acordado → 2. vincular fuente exacta → 3. iniciar una pieza → 4.
        vincular revisión → 5. aprobación del cliente → 6. entrega. La autorización de publicación
        es independiente. Estos controles no llaman proveedores.
      </p>
      <p>
        Alcance: {resource.package.scopeAccepted ? 'aceptado' : 'pendiente; no iniciar producción'}.
        Trabajo activo:{' '}
        {resource.package.posts
          .filter((post) => post.stage === 'in-production')
          .map((post) => post.id)
          .join(', ') || 'ninguno'}
        .
      </p>
      {resource.operatorState && (
        <ul>
          {resource.operatorState.posts.map((post) => (
            <li key={post.id}>
              {post.id}: {STAGES[post.stage]} · Intentos: {post.attempts.length}
              {post.blockedReason && ` · Bloqueo: ${post.blockedReason}`}
            </li>
          ))}
        </ul>
      )}
      <section aria-label="Controles secuenciales de pieza">
        <h4>Acciones de la pieza seleccionada</h4>
        <TextField
          label="ID de pieza a operar"
          name="operator-post"
          value={postId}
          onChange={setPostId}
          hint={current.proposal.posts.map((post) => `${post.id}: ${post.title}`).join(' · ')}
          error={selected ? undefined : 'Elige una pieza de este paquete.'}
        />
        <TextField
          label="Productor asignado"
          name="operator-producer"
          value={producerId}
          onChange={setProducerId}
        />
        <TextAreaField
          label="Motivo o evidencia operativa"
          name="operator-reason"
          value={reason}
          onChange={setReason}
          maxLength={10000}
        />
        <p>
          Dependencias: {dependenciesReady ? 'listas' : 'pendientes'}. Fuente exacta:{' '}
          {selectedState?.binding ? 'vinculada' : 'pendiente'}. El servidor valida también el pago y
          la vigencia del alcance.
        </p>
        <div className="form-actions">
          <button
            className="btn"
            disabled={
              pending ||
              disabled ||
              !canProduce ||
              selected?.stage !== 'queued' ||
              !producerId.trim()
            }
            onClick={() =>
              simpleAction({
                type: 'start',
                postId,
                producerId: producerId.trim(),
                attemptId: crypto.randomUUID(),
              })
            }
          >
            Iniciar siguiente pieza
          </button>
          <button
            className="btn"
            disabled={
              pending ||
              disabled ||
              !canProduce ||
              selected?.stage !== 'blocked' ||
              !producerId.trim() ||
              !reason.trim()
            }
            onClick={() =>
              simpleAction({
                type: 'retry',
                postId,
                producerId: producerId.trim(),
                attemptId: crypto.randomUUID(),
                reason: reason.trim(),
              })
            }
          >
            Reintentar pieza bloqueada
          </button>
          <button
            className="btn"
            disabled={pending || disabled || selected?.stage !== 'in-production' || !reason.trim()}
            onClick={() => simpleAction({ type: 'block', postId, reason: reason.trim() })}
          >
            Bloquear producción de esta pieza
          </button>
          <button
            className="btn"
            disabled={
              pending || disabled || !selected || selected.stage === 'delivered' || !reason.trim()
            }
            onClick={() =>
              simpleAction({ type: 'internal-correction', postId, reason: reason.trim() })
            }
          >
            Registrar corrección interna sin consumir ronda
          </button>
          <button
            className="btn"
            disabled={
              pending ||
              disabled ||
              selected?.stage !== 'approved' ||
              selected.approval?.digest !== selected.activeReviewDigest ||
              !selected.activeReviewDigest ||
              !reason.trim()
            }
            onClick={() =>
              simpleAction({
                type: 'deliver',
                postId,
                reviewDigest: selected!.activeReviewDigest!,
                evidence: reason.trim(),
              })
            }
          >
            Confirmar entrega de revisión aprobada
          </button>
        </div>
      </section>
      <h4>Descriptores avanzados: propuestas, fuentes inmutables y recibos</h4>
      <div className="form-actions">
        {OPERATOR_ACTIONS.map(([type, label]) => (
          <button
            key={type}
            type="button"
            className="btn btn-sm"
            disabled={pending || disabled}
            onClick={() => {
              setDescriptor(
                JSON.stringify(
                  {
                    ...placeholders[type],
                    ...(!['propose', 'amend'].includes(type) ? { postId } : {}),
                  },
                  null,
                  2,
                ),
              );
              setInvalid('');
            }}
          >
            Descriptor: {label}
          </button>
        ))}
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          try {
            const action = calendarPackageActionSchema.parse(JSON.parse(descriptor));
            if (!OPERATOR_ACTIONS.some(([type]) => type === action.type))
              throw new Error(
                'Este panel solo admite acciones operativas; las decisiones del cliente requieren sus controles explícitos.',
              );
            setInvalid('');
            submit(action);
          } catch (error) {
            setInvalid(errorMessage(error));
          }
        }}
      >
        <TextAreaField
          label="Acción operativa exacta (JSON)"
          name="operator-action"
          value={descriptor}
          onChange={setDescriptor}
          rows={10}
          error={invalid || undefined}
          hint="Completa IDs, huellas, evidencia y motivo. Para texto: binding kind:text con plan/item/revisión/digest; review kind:text con caption y captionDigest. Carrusel: delivery principal y additionalMedia en orden. La verificación real ocurre en el servidor."
        />
        <button
          className="btn btn-primary"
          type="submit"
          disabled={pending || disabled || !descriptor.trim()}
        >
          Registrar acción operativa
        </button>
      </form>
    </details>
  );
}

type CustomerPost = CalendarPackageCustomerView['posts'][number];
function PostReview({
  post,
  planned,
  media,
  customer,
  pending,
  disabled,
  scopeAccepted,
  commercial,
  submit,
}: {
  post: CustomerPost;
  planned: CalendarProposal['posts'][number];
  media: CalendarPackageMedia[];
  customer: boolean;
  pending: boolean;
  disabled: boolean;
  scopeAccepted: boolean;
  commercial: CalendarPackageCustomerView['commercialSummary'];
  submit: (action: CalendarPackageAction) => void;
}) {
  const [comment, setComment] = useState('');
  const [reason, setReason] = useState('');
  const exact = post.reviews.find((entry) => entry.digest === post.activeReviewDigest);
  const review = exact?.review;
  const pins =
    review && review.kind !== 'text' ? [review.delivery, ...(review.additionalMedia ?? [])] : [];
  const outputs = pins.map((pin) =>
    media.find(
      (entry) =>
        entry.deliveryId === pin.deliveryId &&
        entry.outputId === pin.outputId &&
        entry.sha256 === pin.sha256,
    ),
  );
  const visible = Boolean(
    review &&
    (review.kind === 'text' ||
      (outputs.length &&
        outputs.every(
          (entry) =>
            entry && safeCalendarMediaUrl(entry) && /^(image\/|video\/)/.test(entry.mediaType),
        ))),
  );
  const approved = Boolean(post.approval && post.approval.digest === post.activeReviewDigest);
  const authorized = Boolean(
    post.publication.authorization &&
    post.publication.authorization.reviewDigest === post.activeReviewDigest &&
    post.publication.authorization.publicationDigest === post.publication.digest,
  );
  const publication = post.publication.configuration;
  const decisionDisabled = pending || disabled || !visible || !scopeAccepted;
  const allowance = commercial.postRevisionAllowances.find((entry) => entry.postId === post.id);
  const remaining =
    commercial.revisionAllowanceScope === 'post'
      ? (allowance?.remaining ?? 0)
      : (commercial.customerRevisionRoundsRemaining ?? 0);
  return (
    <article className="card" aria-label={`Pieza ${planned.title}`}>
      <h3>
        {planned.sequence}. {planned.title}
      </h3>
      <Badge>{STAGES[post.stage] ?? post.stage}</Badge>
      <p>
        Planificado: {planned.format} · {planned.platforms.join(', ')} · Entrega límite:{' '}
        {planned.dueAt}
      </p>
      <p>{planned.brief}</p>
      <p>
        Producido: {exact ? `revisión ${exact.revision}` : 'todavía sin revisión visible'}.
        Dependencias: {planned.dependsOn.join(', ') || 'ninguna'}.
      </p>
      <p>
        Rondas de esta pieza utilizadas: {post.customerRevisionRoundsUsed}. Asignación vigente:{' '}
        {commercial.revisionAllowanceScope === 'post'
          ? `${allowance?.included ?? 0} por pieza; ${remaining} restantes`
          : `${commercial.customerRevisionRoundsIncluded} compartidas en el paquete; ${remaining} restantes en el paquete`}
        .
      </p>
      {review && (
        <section aria-label="Revisión exacta visible">
          <h4>Contenido y caption de la revisión {exact!.revision}</h4>
          {review.kind === 'text' ? (
            <p>Publicación de texto (sin archivo multimedia).</p>
          ) : visible ? (
            outputs.map(
              (entry, index) =>
                entry && (
                  <figure key={`${entry.outputId}-${index}`}>
                    {entry.mediaType.startsWith('video/') ? (
                      <video
                        controls
                        preload="metadata"
                        src={safeCalendarMediaUrl(entry)!}
                        aria-label={`Media ${index + 1}: ${entry.outputName}`}
                      />
                    ) : (
                      <img
                        src={safeCalendarMediaUrl(entry)!}
                        alt={`Media ${index + 1}: ${entry.outputName}`}
                        style={{ maxWidth: '100%', maxHeight: 480 }}
                      />
                    )}
                    <figcaption>
                      {index + 1}. {entry.outputName} · SHA256: {entry.sha256}
                    </figcaption>
                  </figure>
                ),
            )
          ) : (
            <p role="alert">
              Media no disponible o no verificada. No se puede aprobar esta revisión.
            </p>
          )}
          <p style={{ whiteSpace: 'pre-wrap' }}>{review.caption || '(Sin caption)'}</p>
          <p className="field-hint">Huella del caption: {review.captionDigest}</p>
          <p className="field-hint">Huella de revisión completa: {exact!.digest}</p>
          <p>
            Aprobación editorial activa:{' '}
            {approved ? `aprobada · ${post.approval!.at}` : 'no aprobada'}. No autoriza publicación.
          </p>
          {customer && (
            <>
              <button
                className="btn btn-primary"
                disabled={decisionDisabled || approved}
                onClick={() =>
                  submit({ type: 'approve', postId: post.id, reviewDigest: exact!.digest })
                }
              >
                Aprobar este contenido y caption exactos
              </button>
              <TextAreaField
                label={`Comentario para ${planned.title}`}
                name={`comment-${post.id}`}
                value={comment}
                onChange={setComment}
                maxLength={10000}
                hint="El comentario queda vinculado a esta revisión. Solicitar cambios consume una ronda; comentar no."
              />
              <button
                className="btn"
                disabled={decisionDisabled || !comment.trim()}
                onClick={() =>
                  submit({
                    type: 'comment',
                    postId: post.id,
                    reviewDigest: exact!.digest,
                    comment: comment.trim(),
                  })
                }
              >
                Enviar comentario de esta revisión
              </button>{' '}
              <button
                className="btn"
                disabled={decisionDisabled || remaining <= 0 || !comment.trim()}
                onClick={() =>
                  submit({
                    type: 'request-changes',
                    postId: post.id,
                    reviewDigest: exact!.digest,
                    comment: comment.trim(),
                  })
                }
              >
                Solicitar cambios de esta revisión
              </button>
              {remaining <= 0 && (
                <p>
                  Rondas agotadas. Una revisión adicional requiere enmienda aceptada; comentar sigue
                  disponible.
                </p>
              )}
            </>
          )}
        </section>
      )}
      <section aria-label="Autorización independiente de publicación">
        <h4>Publicación: autorización independiente</h4>
        {publication ? (
          <>
            <ul>
              {publication.targets.map((target) => (
                <li key={`${target.platform}:${target.profileId}:${target.accountId}`}>
                  {target.platform} · Perfil: {target.profileId} · Cuenta: {target.accountId}
                </li>
              ))}
            </ul>
            <p>
              Programación exacta:{' '}
              {publication.scheduleAt ?? 'sin programación (publicación inmediata autorizada)'}
            </p>
            <p className="field-hint">Huella de perfiles: {publication.profileDigest}</p>
            <p className="field-hint">Huella del payload: {publication.payloadDigest}</p>
            <p className="field-hint">Huella de publicación: {post.publication.digest}</p>
            <p>
              Permiso activo:{' '}
              {authorized ? 'autorizado para esta revisión y configuración' : 'no autorizado'}.
            </p>
            {customer && (
              <button
                className="btn btn-primary"
                disabled={decisionDisabled || !approved || !post.publication.digest || authorized}
                onClick={() =>
                  submit({
                    type: 'authorize-publication',
                    postId: post.id,
                    reviewDigest: exact!.digest,
                    publicationDigest: post.publication.digest!,
                  })
                }
              >
                Autorizar estas cuentas y programación exactas
              </button>
            )}
          </>
        ) : (
          <p>Sin cuentas y programación configuradas. Ningún permiso de publicación implícito.</p>
        )}
        {customer && authorized && (
          <>
            <TextField
              label={`Motivo de revocación para ${planned.title}`}
              name={`revoke-${post.id}`}
              value={reason}
              onChange={setReason}
            />
            <button
              className="btn"
              disabled={pending || disabled || !reason.trim()}
              onClick={() =>
                submit({ type: 'revoke-publication', postId: post.id, reason: reason.trim() })
              }
            >
              Revocar permiso de publicación
            </button>
          </>
        )}
        <h4>Resultados de publicación (no equivalen a entrega)</h4>
        {post.publication.attempts.length ? (
          <ul>
            {post.publication.attempts.map((attempt) => (
              <li key={attempt.id}>
                {attempt.id}: {PUBLICATION_STATES[attempt.status] ?? attempt.status}
                <p>
                  Revisión: {attempt.reviewDigest} · Publicación: {attempt.publicationDigest}
                </p>
                <ul>
                  {attempt.receipts.map((receipt, index) => (
                    <li key={index}>
                      {PUBLICATION_STATES[receipt.status]} · {receipt.at}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        ) : (
          <p>Sin publicación registrada.</p>
        )}
        <details>
          <summary>Historial de permisos de publicación</summary>
          <ul>
            {post.publication.authorizations.map((entry, index) => (
              <li key={index}>
                {entry.granted ? 'Autorizado' : 'Revocado'} · {entry.at} · {entry.reviewDigest} ·{' '}
                {entry.publicationDigest}
              </li>
            ))}
          </ul>
        </details>
      </section>
      <details>
        <summary>Historial editorial (no es aprobación activa)</summary>
        {post.decisions.length ? (
          <ul>
            {post.decisions.map((entry, index) => (
              <li key={index}>
                {entry.kind === 'approve'
                  ? 'Aprobación histórica'
                  : entry.kind === 'request-changes'
                    ? 'Solicitud de cambios'
                    : 'Comentario'}{' '}
                · {entry.at} · {entry.digest}
                <p>{entry.comment}</p>
              </li>
            ))}
          </ul>
        ) : (
          <p>Sin decisiones históricas.</p>
        )}
        <ul>
          {post.reviews.map((entry) => (
            <li key={entry.digest}>
              Revisión {entry.revision} · {entry.at} · {entry.digest}
              {entry.digest !== post.activeReviewDigest && (
                <details>
                  <summary>Caption histórico de revisión {entry.revision}</summary>
                  <p style={{ whiteSpace: 'pre-wrap' }}>
                    {entry.review.caption || '(Sin caption)'}
                  </p>
                  <p>Huella de caption: {entry.review.captionDigest}</p>
                </details>
              )}
            </li>
          ))}
        </ul>
      </details>
      <p>
        Entrega:{' '}
        {post.delivery
          ? `confirmada · ${post.delivery.at} · revisión ${post.delivery.digest}`
          : 'no confirmada'}
        .
      </p>
    </article>
  );
}

function ProposalFeedback({
  view,
  pending,
  disabled,
  submit,
}: {
  view: CalendarPackageCustomerView;
  pending: boolean;
  disabled: boolean;
  submit: (action: CalendarPackageAction) => void;
}) {
  const [comment, setComment] = useState('');
  const [postId, setPostId] = useState('');
  const current = view.proposalRevisions.find(
    (entry) => entry.digest === view.currentProposalDigest,
  )!;
  const validPost =
    !postId.trim() || current.proposal.posts.some((post) => post.id === postId.trim());
  const send = (decision: 'comment' | 'request-changes' | 'reject') =>
    submit({
      type: 'proposal-feedback',
      proposalDigest: current.digest,
      decision,
      comment: comment.trim(),
      ...(postId.trim() ? { postId: postId.trim() } : {}),
    });
  return (
    <section className="card" aria-label="Comentarios del calendario propuesto">
      <h3>Revisar el plan antes de producir</h3>
      <p>
        Los comentarios se vinculan a la propuesta {current.revision}: {current.digest}. Solicitar
        cambios o rechazar una propuesta pendiente no consume rondas de revisión de contenido.
      </p>
      <TextAreaField
        label="Comentario sobre el calendario propuesto"
        name="proposal-feedback"
        value={comment}
        onChange={setComment}
        maxLength={10000}
      />
      <TextField
        label="ID de pieza del plan (opcional)"
        name="proposal-feedback-post"
        value={postId}
        onChange={setPostId}
        error={validPost ? undefined : 'Indica un ID de pieza de esta propuesta.'}
        hint={current.proposal.posts.map((post) => `${post.id}: ${post.title}`).join(' · ')}
      />
      <button
        className="btn"
        disabled={pending || disabled || !comment.trim() || !validPost}
        onClick={() => send('comment')}
      >
        Comentar esta propuesta exacta
      </button>{' '}
      <button
        className="btn"
        disabled={pending || disabled || view.scopeAccepted || !comment.trim() || !validPost}
        onClick={() => send('request-changes')}
      >
        Solicitar cambios del plan propuesto
      </button>{' '}
      <button
        className="btn"
        disabled={pending || disabled || view.scopeAccepted || !comment.trim() || !validPost}
        onClick={() => send('reject')}
      >
        Rechazar esta propuesta pendiente
      </button>
      {view.scopeAccepted && (
        <p>
          El acuerdo aceptado no se revoca con comentarios. Los cambios de alcance requieren una
          nueva enmienda.
        </p>
      )}
    </section>
  );
}

function PackageReview({
  userId,
  clientId,
  packageId,
  customer,
  operator,
}: {
  userId: string;
  clientId: string;
  packageId: string;
  customer: boolean;
  operator: boolean;
}) {
  const query = useCalendarPackage(userId, clientId, packageId);
  const mutation = useCalendarAction(userId, clientId, packageId);
  const [refreshing, setRefreshing] = useState(false);
  if (query.isPending) return <Spinner label="Cargando propuesta exacta…" />;
  if (query.isError)
    return (
      <ErrorState
        message={errorMessage(query.error)}
        onRetry={() => {
          void query.refetch();
        }}
      />
    );
  const resource = query.data;
  const view = resource.package;
  const current = view.proposalRevisions.find(
    (entry) => entry.digest === view.currentProposalDigest,
  );
  if (!current) return <ErrorState message="No hay una propuesta vigente verificable." />;
  const paused = mutation.isError || refreshing || query.isFetching;
  const submit = (action: CalendarPackageAction) => {
    if (mutation.isPending || paused) return;
    mutation.mutate({
      input: { expectedRevision: view.revision, action },
      idempotencyKey: calendarIdempotencyKey(),
    });
  };
  const portfolio =
    view.portfolioConsents.filter((entry) => entry.proposalDigest === current.digest).at(-1)
      ?.granted === true;
  const accepted = view.acceptances.findLast((entry) => entry.proposalDigest === current.digest);
  return (
    <section aria-label={`Paquete ${current.proposal.title}`}>
      <h2>{current.proposal.title}</h2>
      <p>
        Versión operativa {view.revision} · Propuesta {current.revision}
      </p>
      {mutation.isPending && <Spinner label="Guardando decisión exacta…" />}
      {mutation.isError && (
        <ErrorBanner
          message={
            mutation.error instanceof ApiClientError && mutation.error.status === 409
              ? 'Conflicto: la versión cambió o la acción no es válida en el estado actual. Revisa la versión actualizada antes de decidir nuevamente.'
              : errorMessage(mutation.error)
          }
        />
      )}
      {mutation.isError &&
        !(mutation.error instanceof ApiClientError && mutation.error.status === 409) &&
        mutation.variables && (
          <button
            className="btn"
            disabled={refreshing || query.isFetching}
            onClick={() => mutation.mutate(mutation.variables!)}
          >
            Reintentar el mismo envío (misma clave)
          </button>
        )}
      <button
        className="btn btn-sm"
        disabled={mutation.isPending || refreshing}
        onClick={() => {
          setRefreshing(true);
          void query
            .refetch()
            .then((result) => {
              if (!result.isError) mutation.reset();
            })
            .finally(() => setRefreshing(false));
        }}
      >
        Actualizar y revisar versión vigente
      </button>
      <p>
        Alcance vigente:{' '}
        {view.scopeAccepted ? 'aceptado' : 'propuesto; pendiente de aceptación explícita'}.{' '}
        {accepted && `Aceptado el ${accepted.at}.`}
      </p>
      <p className="field-hint">Huella de propuesta exacta: {current.digest}</p>
      <p>
        Precio aceptado:{' '}
        {view.commercialSummary.contractedPriceMinor === null
          ? 'todavía no contratado'
          : money(view.commercialSummary.contractedPriceMinor, view.commercialSummary.currency)}
        . Precio propuesto:{' '}
        {money(view.commercialSummary.proposedPriceMinor, view.commercialSummary.currency)}.
      </p>
      <ProposalDetails proposal={current.proposal} />
      <CalendarCommercialPanel
        userId={userId}
        clientId={clientId}
        resource={resource}
        operator={operator}
      />
      {customer && (
        <section className="card" aria-label="Aceptación comercial">
          <h3>1. Aceptación del paquete y sus términos</h3>
          <p>
            Aceptas únicamente esta propuesta completa. No aprueba contenido, no autoriza cuentas ni
            concede uso en portfolio.
          </p>
          <button
            className="btn btn-primary"
            disabled={mutation.isPending || paused || view.scopeAccepted}
            onClick={() => submit({ type: 'accept', proposalDigest: current.digest })}
          >
            Aceptar esta propuesta y términos exactos
          </button>
        </section>
      )}
      <section className="card" aria-label="Consentimiento de portfolio">
        <h3>Portfolio: consentimiento separado y opcional</h3>
        <p>
          Estado para esta propuesta: {portfolio ? 'concedido' : 'no concedido'}. La propiedad
          permanece privada; aceptar el paquete no concede este permiso.
        </p>
        {customer && (
          <button
            className="btn"
            disabled={mutation.isPending || paused}
            onClick={() =>
              submit({
                type: 'portfolio-consent',
                granted: !portfolio,
                proposalDigest: current.digest,
              })
            }
          >
            {portfolio
              ? 'Revocar consentimiento de portfolio'
              : 'Conceder consentimiento de portfolio para esta propuesta'}
          </button>
        )}
        <details>
          <summary>Historial de consentimiento de portfolio</summary>
          <ul>
            {view.portfolioConsents.map((entry, index) => (
              <li key={index}>
                {entry.granted ? 'Concedido' : 'Revocado'} · {entry.at} · {entry.proposalDigest}
              </li>
            ))}
          </ul>
        </details>
      </section>
      {customer && (
        <ProposalFeedback
          key={current.digest}
          view={view}
          pending={mutation.isPending}
          disabled={paused}
          submit={submit}
        />
      )}
      <details className="card">
        <summary>Historial de comentarios y decisiones del plan</summary>
        {view.proposalFeedback.length ? (
          <ul>
            {view.proposalFeedback.map((entry, index) => (
              <li key={index}>
                {entry.decision === 'reject'
                  ? 'Propuesta rechazada'
                  : entry.decision === 'request-changes'
                    ? 'Cambios del plan solicitados'
                    : 'Comentario del plan'}{' '}
                · propuesta {entry.proposalRevision} · {entry.proposalDigest} · {entry.at}
                {entry.postId && ` · pieza ${entry.postId}`}
                <p>{entry.comment}</p>
              </li>
            ))}
          </ul>
        ) : (
          <p>Sin comentarios del plan.</p>
        )}
      </details>
      <details className="card">
        <summary>Versiones propuestas, aceptadas y enmiendas históricas</summary>
        {view.proposalRevisions.map((entry) => (
          <section key={entry.digest}>
            <h3>
              Propuesta {entry.revision}{' '}
              {entry.digest === current.digest ? '(vigente)' : '(histórica)'}
            </h3>
            <p>
              {view.acceptances.some((acceptance) => acceptance.proposalDigest === entry.digest)
                ? 'Aceptada'
                : 'No aceptada'}{' '}
              · {entry.at} · {entry.digest}
            </p>
            <ProposalDetails proposal={entry.proposal} />
          </section>
        ))}
        <ul>
          {view.acceptances.map((entry, index) => (
            <li key={index}>
              {entry.kind === 'amendment' ? 'Enmienda aceptada' : 'Aceptación'} · propuesta{' '}
              {entry.proposalRevision} · {entry.at} · {entry.proposalDigest}
            </li>
          ))}
        </ul>
      </details>
      <h3>2. Contenido producido y 3. autorización de publicación</h3>
      <p>
        Asignación comercial vigente: {view.commercialSummary.customerRevisionRoundsIncluded} rondas{' '}
        {view.commercialSummary.revisionAllowanceScope === 'post' ? 'por pieza' : 'para el paquete'}{' '}
        · utilizadas: {view.commercialSummary.customerRevisionRoundsUsed} · restantes:{' '}
        {view.commercialSummary.customerRevisionRoundsRemaining ?? 'ver cada pieza'}. Las
        correcciones internas no consumen rondas; los excedentes requieren enmienda aceptada.
      </p>
      {current.proposal.posts
        .toSorted((a, b) => a.sequence - b.sequence)
        .map((planned) => {
          const post = view.posts.find((entry) => entry.id === planned.id);
          return post ? (
            <PostReview
              key={`${post.id}:${post.activeReviewDigest ?? 'planned'}`}
              post={post}
              planned={planned}
              media={resource.media}
              customer={customer}
              pending={mutation.isPending}
              disabled={paused}
              scopeAccepted={view.scopeAccepted}
              commercial={view.commercialSummary}
              submit={submit}
            />
          ) : (
            <article className="card" key={planned.id}>
              <h3>{planned.title}</h3>
              <p>Planificado, todavía sin producción.</p>
            </article>
          );
        })}
      {view.posts.some(
        (post) => !current.proposal.posts.some((planned) => planned.id === post.id),
      ) && (
        <details className="card">
          <summary>Piezas fuera de la propuesta vigente (solo historial; sin acciones)</summary>
          {view.posts
            .filter((post) => !current.proposal.posts.some((planned) => planned.id === post.id))
            .map((post) => {
              const planned = [...view.proposalRevisions]
                .reverse()
                .flatMap((entry) => entry.proposal.posts)
                .find((entry) => entry.id === post.id);
              return (
                planned && (
                  <PostReview
                    key={`historic:${post.id}`}
                    post={post}
                    planned={planned}
                    media={resource.media}
                    customer={false}
                    pending={false}
                    disabled
                    scopeAccepted={false}
                    commercial={view.commercialSummary}
                    submit={submit}
                  />
                )
              );
            })}
        </details>
      )}
      {operator && resource.operatorState && (
        <OperatorControls
          resource={resource}
          pending={mutation.isPending}
          disabled={paused}
          submit={submit}
        />
      )}
      <details className="card">
        <summary>Historial del paquete</summary>
        <ul>
          {view.timeline.map((entry, index) => (
            <li key={index}>
              {entry.at} · {entry.type}
              {entry.postId && ` · ${entry.postId}`}
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}

export function CalendarPackagesPage({ clientId }: { clientId: string }) {
  const { me } = useSession();
  const userId = me.me.userId;
  const customer = me.me.kind === 'member';
  const operator = me.me.role === 'admin';
  const list = useCalendarPackages(userId, clientId);
  const [selected, setSelected] = useState<string | null>(null);
  // Only resolve selections from this authenticated client's current list.
  const packageId = list.data?.items.some((entry) => entry.id === selected)
    ? selected
    : list.data?.items[0]?.id;
  return (
    <div className="page-stack">
      <header className="page-header">
        <h1>Calendarios y paquetes</h1>
        <p>Plan completo, aceptación comercial, revisión editorial y permisos independientes.</p>
      </header>
      {operator && (
        <CreatePackage
          key={`${userId}:${clientId}`}
          userId={userId}
          clientId={clientId}
          onCreated={setSelected}
        />
      )}
      {list.isPending ? (
        <Spinner label="Cargando calendarios…" />
      ) : list.isError ? (
        <ErrorState
          message={errorMessage(list.error)}
          onRetry={() => {
            void list.refetch();
          }}
        />
      ) : !list.data.items.length ? (
        <EmptyState
          title="Sin paquetes de calendario"
          hint="Las propuestas aparecerán aquí cuando el operador las prepare."
        />
      ) : (
        <>
          <nav aria-label="Paquetes del cliente" className="form-actions">
            {list.data.items.map((entry) => (
              <button
                key={entry.id}
                className="btn"
                aria-pressed={packageId === entry.id}
                onClick={() => setSelected(entry.id)}
              >
                {entry.title} · {entry.period.start} — {entry.period.end} ·{' '}
                {entry.scopeAccepted ? 'aceptado' : 'propuesto'} · {entry.posts.approved}/
                {entry.posts.total} aprobadas · {entry.posts.delivered} entregadas
              </button>
            ))}
          </nav>
          {packageId && (
            <PackageReview
              key={`${userId}:${clientId}:${packageId}`}
              userId={userId}
              clientId={clientId}
              packageId={packageId}
              customer={customer}
              operator={operator}
            />
          )}
        </>
      )}
      <CalendarTemplateManager
        key={`${userId}:${clientId}:templates`}
        userId={userId}
        clientId={clientId}
        operator={operator}
        onCreated={setSelected}
      />
    </div>
  );
}
