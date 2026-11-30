/**
 * Server functions de clips: detalle por clip y persistencia de feedback.
 */
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { FeedbackInputSchema } from '@videomaker/schemas';
import { clipsService } from '@/server/app';

export const getClip = createServerFn({ method: 'GET' })
  .validator(z.object({ projectId: z.string().min(1), clipId: z.string().min(1) }))
  .handler(async ({ data }) => {
    const lookup = await clipsService.getClip(data.projectId, data.clipId);
    if (lookup === null) throw new Error(`clip desconocido: ${data.projectId}/${data.clipId}`);
    const feedback = await clipsService.readFeedback(data.projectId);
    return {
      project: lookup.project,
      clip: lookup.clip,
      feedback: feedback.clips[data.clipId] ?? { items: [] },
    };
  });

export const saveFeedback = createServerFn({ method: 'POST' })
  .validator(FeedbackInputSchema)
  .handler(async ({ data }) => {
    return clipsService.saveFeedback(data);
  });
