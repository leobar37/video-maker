import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import type { ContentFeedback } from "@videomaker/schemas";
import { FormInput, FormTextarea } from "../videos/form-controls";
import { getToken } from "../videos/server";
import { formatTime, unwrap } from "../videos/model";
import { addContentFeedback } from "./server";

export function ProjectFeedback({
  projectId,
  pieceId,
  revisionId,
  feedback,
  refresh,
}: {
  projectId: string;
  pieceId?: string;
  revisionId?: string;
  feedback: ContentFeedback[];
  refresh: () => Promise<unknown>;
}) {
  const [text, setText] = useState("");
  const [time, setTime] = useState("");
  const save = useMutation({
    mutationFn: async () => {
      unwrap(
        await addContentFeedback({
          data: {
            projectId,
            ...(pieceId ? { pieceId, revisionId } : {}),
            text: text.trim(),
            ...(time !== "" ? { timeSec: Number(time) } : {}),
            actor: "user",
            csrf: await getToken(),
          },
        }),
      );
      setText("");
      setTime("");
      await refresh();
    },
  });
  const scoped = feedback.filter((item) =>
    pieceId ? item.pieceId === pieceId : !item.pieceId,
  );
  return (
    <section
      className="project-feedback"
      aria-label={pieceId ? "Piece feedback" : "Project feedback"}
    >
      <h2>{pieceId ? "Feedback on this piece" : "Project feedback"}</h2>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (text.trim()) save.mutate();
        }}
      >
        <FormTextarea
          label="Feedback"
          rows={2}
          value={text}
          required
          maxLength={3000}
          onChange={(event) => setText(event.target.value)}
          placeholder="Tell your agent what to adjust"
        />
        <details>
          <summary>Optional timestamp</summary>
          <FormInput
            label="Timestamp (seconds)"
            type="number"
            min={0}
            step="any"
            value={time}
            onChange={(event) => setTime(event.target.value)}
          />
        </details>
        <button type="submit" disabled={!text.trim() || save.isPending}>
          Send feedback
        </button>
      </form>
      {save.error && <p role="alert">{save.error.message}</p>}
      <p className="muted">
        Your agent addresses and resolves these notes through the conversation.
      </p>
      {(["open", "resolved", "rejected"] as const).map((state) => {
        const items = scoped.filter((item) => item.state === state);
        if (!items.length) return null;
        const list = (
          <ul className="feedback-list">
            {items.map((item) => (
              <li key={item.id}>
                <p>
                  {item.text}
                  {item.timeSec !== undefined && (
                    <span className="badge">{formatTime(item.timeSec)}</span>
                  )}
                </p>
                <small>
                  {new Date(item.at).toLocaleString()} · {item.actor}
                  {item.revisionId && ` · ${item.revisionId}`}
                </small>
                {item.resolution && (
                  <p className="muted">{item.resolution.note}</p>
                )}
              </li>
            ))}
          </ul>
        );
        return state === "open" ? (
          <section key={state}>
            <h3>Open ({items.length})</h3>
            {list}
          </section>
        ) : (
          <details key={state}>
            <summary>
              {state === "resolved" ? "Resolved" : "Rejected"} ({items.length})
            </summary>
            {list}
          </details>
        );
      })}
    </section>
  );
}
