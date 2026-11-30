/**
 * Preview de EDICIÓN con Remotion Player: el segmento del source que
 * corresponde al clip, con las captions `WordSubtitles` del preset
 * (mismo estilo que el render final). Client-side; no renderiza nada.
 */
import { Player } from '@remotion/player';
import { useQuery } from '@tanstack/react-query';
import { AbsoluteFill, OffthreadVideo, useCurrentFrame } from 'remotion';

interface Word { t: number; end: number; text: string }
interface Captions { maxWords?: number; maxChars?: number; fontSize?: number; accentColor?: string; textColor?: string }

interface EditContext {
  sourceMediaPath: string;
  startSec: number;
  endSec: number;
  fps: number;
  width: number;
  height: number;
  captions: Captions;
  words: Word[];
}

async function fetchEdit(projectId: string, clipId: string): Promise<EditContext> {
  const response = await fetch(`/api/edit?projectId=${projectId}&clipId=${clipId}`, { headers: { accept: 'application/json' } });
  if (!response.ok) throw new Error('sin contexto de edición');
  return (await response.json()) as EditContext;
}

interface Cue { start: number; end: number; text: string }

/** Agrupa palabras en cues por presupuesto y pausas (>0.6s), como el render. */
function buildCues(words: Word[], maxWords: number, maxChars: number): Cue[] {
  const cues: Cue[] = [];
  let group: Word[] = [];
  let chars = 0;
  const flush = (): void => {
    if (group.length === 0) return;
    const text = group.map((w) => w.text).join('').replace(/\s+/g, ' ').trim();
    if (text !== '') cues.push({ start: group[0]!.t, end: group[group.length - 1]!.end, text });
    group = [];
    chars = 0;
  };
  let prevEnd = Number.NEGATIVE_INFINITY;
  for (const word of words) {
    const gap = word.t - prevEnd;
    if (group.length > 0 && (group.length >= maxWords || chars + word.text.length > maxChars || gap > 0.6)) flush();
    if (group.length === 0) prevEnd = word.t;
    group.push(word);
    chars += word.text.trim().length;
    prevEnd = word.end;
    const sentenceEnd = /[.!?…]$/.test(word.text.trimEnd());
    if (sentenceEnd) flush();
  }
  flush();
  return cues;
}

const SUB_PAD = 0.18; // s de gracia tras el fin del cue

function CaptionsOverlay(props: { cues: Cue[]; captions: Captions; startSec: number; fps: number }) {
  const frame = useCurrentFrame();
  const time = props.startSec + frame / props.fps;
  const active = props.cues.find((cue) => cue.start - SUB_PAD <= time && time <= cue.end + SUB_PAD);
  if (active === undefined) return null;
  const fontSize = props.captions.fontSize ?? 58;
  const accent = props.captions.accentColor ?? '#6AE6DF';
  const textColor = props.captions.textColor ?? '#FFFFFF';
  return (
    <AbsoluteFill style={{ justifyContent: 'flex-end', alignItems: 'center', paddingBottom: '18%' }}>
      <div
        style={{
          maxWidth: '86%', textAlign: 'center',
          fontSize, lineHeight: 1.15, fontWeight: 800,
          color: textColor, textShadow: `0 2px 14px rgba(0,0,0,.85), 0 0 3px ${accent}`,
        }}
      >
        {active.text}
      </div>
    </AbsoluteFill>
  );
}

function EditComposition(props: {
  videoSrc: string; startSec: number; endSec: number; fps: number;
  words: Word[]; captions: Captions;
}) {
  const durationInFrames = Math.max(1, Math.ceil((props.endSec - props.startSec) * props.fps));
  return (
    <AbsoluteFill style={{ backgroundColor: '#000' }}>
      <OffthreadVideo
        src={props.videoSrc}
        startFrom={Math.round(props.startSec * props.fps)}
        endAt={Math.round(props.endSec * props.fps)}
        style={{ width: '100%', height: '100%', objectFit: 'cover' }}
      />
      <CaptionsOverlay
        cues={buildCues(props.words, 5, 28)}
        captions={props.captions}
        startSec={props.startSec}
        fps={props.fps}
      />
    </AbsoluteFill>
  );
}

export function EditPreview(props: { projectId: string; clipId: string }) {
  const edit = useQuery({
    queryKey: ['edit', props.projectId, props.clipId],
    queryFn: () => fetchEdit(props.projectId, props.clipId),
    staleTime: Infinity,
  });
  if (edit.isPending) return <div className="empty">cargando preview de edición…</div>;
  if (edit.isError || edit.data === undefined) return <div className="empty">Preview no disponible para este clip.</div>;

  const ctx = edit.data;
  const durationInFrames = Math.max(1, Math.ceil((ctx.endSec - ctx.startSec) * ctx.fps));

  return (
    <div>
      <Player
        component={EditComposition}
        inputProps={{
          videoSrc: `/media/${ctx.sourceMediaPath}`,
          startSec: ctx.startSec,
          endSec: ctx.endSec,
          fps: ctx.fps,
          words: ctx.words,
          captions: ctx.captions,
        }}
        durationInFrames={durationInFrames}
        compositionWidth={ctx.width}
        compositionHeight={ctx.height}
        fps={ctx.fps}
        style={{ width: '100%', borderRadius: 10, overflow: 'hidden' }}
        controls
        loop
      />
      <div className="hint">
        Preview of the edit (preset captions over the source). The final render
        is produced by the pipeline and shows up as the “edited” file.
      </div>
    </div>
  );
}
