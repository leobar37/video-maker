/**
 * Panel de publicación + control + feedback de un candidato. Reutilizable en
 * cualquier vista que muestre un clip. Mutaciones vía server functions con
 * CSRF; resultados tipados y redactados; cada cambio invalida el estado global.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { DashboardClip, FeedbackDoc } from '@videomaker/schemas';
import { saveFeedback } from './data';
import { EditPreview } from './EditPreview';
import {
  confirmPublication, getCsrfToken, preparePublication, refreshPublicationStatus,
} from '../publishing/publishing';

const STATE_LABEL: Record<string, string> = {
  draft: 'draft',
  prepared: 'prepared — review the digest',
  publishing: 'publishing…',
  pending: 'pending (accepted by provider, not live yet)',
  published: 'published ✓',
  failed: 'failed',
  uncertain: 'uncertain — NEVER retried; use Check status',
};

export interface PublishPanelProps {
  projectId: string;
  clip: DashboardClip;
  feedback: FeedbackDoc['clips'][string];
  digest: string | null;
  reviewResults: Array<{ platform: string; accountId: string; state: string; url?: string; detail?: string }>;
  onChanged: () => void;
}

export function PublishPanel(props: PublishPanelProps) {
  const { projectId, clip, feedback } = props;
  const queryClient = useQueryClient();
  const csrfQuery = useQuery({ queryKey: ['csrf'], queryFn: () => getCsrfToken(), staleTime: Infinity });
  const csrf = csrfQuery.data ?? '';

  const [title, setTitle] = useState(clip.title);
  const [description, setDescription] = useState(clip.caption ?? '');
  const [tiktokSelected, setTiktokSelected] = useState(true);
  const [feedbackText, setFeedbackText] = useState('');
  const [feedbackApprove, setFeedbackApprove] = useState(false);
  const [notice, setNotice] = useState('');

  function invalidate(): void {
    void queryClient.invalidateQueries({ queryKey: ['state'] });
    void queryClient.invalidateQueries({ queryKey: ['clip', projectId, clip.clipId] });
    props.onChanged();
  }

  const prepare = useMutation({
    mutationFn: preparePublication,
    onSuccess: (result) => {
      setNotice(result.ok ? `prepared · digest ${result.digest?.slice(0, 12)}…` : '');
      invalidate();
    },
    onError: () => setNotice('error al preparar'),
  });
  const confirm = useMutation({
    mutationFn: confirmPublication,
    onSuccess: () => { setNotice('publicación enviada ✓'); invalidate(); },
    onError: () => setNotice('error al confirmar'),
  });
  const refresh = useMutation({
    mutationFn: refreshPublicationStatus,
    onSuccess: () => { setNotice('estado actualizado ✓'); invalidate(); },
    onError: () => setNotice('error al actualizar'),
  });
  const feedbackMutation = useMutation({
    mutationFn: saveFeedback,
    onSuccess: () => { setFeedbackText(''); setFeedbackApprove(false); setNotice('feedback guardado ✓'); invalidate(); },
    onError: () => setNotice('error al guardar feedback'),
  });

  const busy = prepare.isPending || confirm.isPending || refresh.isPending || feedbackMutation.isPending;
  const digest = props.digest;
  const publishedUrl = props.reviewResults.find((result) => result.state === 'published')?.url;
  const tikTokAccount = { platform: 'tiktok', accountId: '6ab44f6c8d284ffb2137f74c' };

  return (
    <>
      <section className="section card">
        <h3>Edit (Remotion preview)</h3>
        <EditPreview projectId={projectId} clipId={clip.clipId} />
      </section>

      <section className="section card">
        <h3>Publish</h3>
        <input
          type="text"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          placeholder="Post title"
          aria-label="Post title"
        />
        <textarea
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          placeholder="Post description"
          aria-label="Post description"
          style={{ marginTop: 8 }}
        />
        <div className="row">
          <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12.5 }}>
            <input
              type="checkbox"
              checked={tiktokSelected}
              onChange={(event) => setTiktokSelected(event.target.checked)}
              style={{ accentColor: 'var(--accent)' }}
            />
            TikTok · @theleonbar37
          </label>
        </div>
        <div className="row">
          <button
            type="button"
            className="btn"
            disabled={busy || title.trim() === '' || description.trim() === '' || !tiktokSelected}
            onClick={() => prepare.mutate({
              data: { projectId, clipId: clip.clipId, title: title.trim(), description: description.trim(), targets: [tikTokAccount] },
              headers: { 'x-dashboard-csrf': csrf },
            })}
          >
            Preparar publicación
          </button>
          <button
            type="button"
            className="btn secondary"
            disabled={busy || clip.state !== 'prepared' || digest === null}
            onClick={() => {
              if (digest === null) return;
              confirm.mutate({
                data: { projectId, clipId: clip.clipId, digest, targets: [tikTokAccount] },
                headers: { 'x-dashboard-csrf': csrf },
              });
            }}
          >
            Confirmar y publicar
          </button>
          {props.reviewResults.length > 0 ? (
            <button
              type="button"
              className="btn secondary"
              disabled={busy}
              onClick={() => refresh.mutate({
                data: { projectId, clipId: clip.clipId },
                headers: { 'x-dashboard-csrf': csrf },
              })}
            >
              Actualizar estado
            </button>
          ) : null}
          <span className="saved">{busy ? 'working…' : notice}</span>
        </div>
        <div className={`state-line${clip.state === 'published' ? ' published' : ''}`}>
          Publishes the raw cut (burned-in subtitles). The Remotion edit comes from the pipeline render.
          estado: {STATE_LABEL[clip.state] ?? clip.state}
          {clip.state === 'published' ? ' (published = the provider confirms your post is live on the network)' : ''}
          {clip.state === 'pending' ? ' (pending = accepted and queued; not live yet)' : ''}
          {digest !== null && clip.state === 'prepared' ? ` · digest ${digest.slice(0, 12)}…` : ''}
          {publishedUrl !== undefined ? <> · <a href={publishedUrl} target="_blank" rel="noreferrer">{publishedUrl}</a></> : null}
        </div>
        {prepare.data !== undefined && !prepare.data.ok && prepare.data.error !== undefined ? (
          <div className="error-box">{prepare.data.error}</div>
        ) : null}
        {confirm.data !== undefined && !confirm.data.ok && confirm.data.error !== undefined ? (
          <div className="error-box">{confirm.data.error}</div>
        ) : null}
        {refresh.isError ? <div className="error-box">{String(refresh.error.message)}</div> : null}
      </section>

      <section className="section card">
        <h3>Review</h3>
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
          <input
            type="checkbox"
            checked={feedbackApprove || feedback.approved === true}
            disabled={feedback.approved === true}
            onChange={(event) => setFeedbackApprove(event.target.checked)}
            style={{ accentColor: 'var(--accent)', width: 15, height: 15 }}
          />
          Approve this clip for publishing (TikTok @theleonbar37)
        </label>
        {feedback.approved === true ? <div className="badge-ok">✓ approved {(feedback.approvedAt ?? '').slice(0, 16).replace('T', ' ')}</div> : null}
        <textarea
          value={feedbackText}
          onChange={(event) => setFeedbackText(event.target.value)}
          placeholder="Feedback: what to cut, caption tweaks, whether this clip ships…"
          aria-label="Clip feedback"
          style={{ marginTop: 10 }}
        />
        <div className="row">
          <button
            type="button"
            className="btn"
            disabled={feedbackMutation.isPending}
            onClick={() => {
              if (feedbackText.trim() === '' && !feedbackApprove) return;
              feedbackMutation.mutate({
                data: { projectId, clipId: clip.clipId, text: feedbackText.trim(), approve: feedbackApprove && !feedback.approved },
                headers: { 'x-dashboard-csrf': csrf },
              });
            }}
          >
            Guardar feedback
          </button>
          <span className="saved">{feedbackMutation.isPending ? 'saving…' : ''}</span>
        </div>
      </section>

      {feedback.items.length > 0 ? (
        <section className="section">
          <h3>Recorded feedback</h3>
          {[...feedback.items].reverse().map((item) => (
            <div key={item.at} className="fb-item">
              <div className="at">{item.at.slice(0, 16).replace('T', ' ')}</div>
              {item.text}
            </div>
          ))}
        </section>
      ) : null}
    </>
  );
}
