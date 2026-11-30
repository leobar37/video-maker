/**
 * GET/HEAD /media/$ — servicePath validado → bytes con Range acotado (8 MB).
 * Sin paths absolutos al browser; resolución solo por allowlist de clips.ts.
 */
import { createFileRoute } from "@tanstack/react-router";
import { stat } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import path from "node:path";
import { clipsService, readMediaRange } from "@/server/app";
import { resolveWorkflowMedia } from "@/server/videos";
import { contentService } from "@/server/projects";

const MAX_WINDOW = 8 * 1024 * 1024;

async function handle(request: Request): Promise<Response> {
  const url = new URL(request.url);
  let servicePath: string;
  try {
    servicePath = decodeURIComponent(url.pathname.replace(/^\/media\//, ""));
  } catch {
    return new Response("Invalid media URL", { status: 400 });
  }
  if (
    servicePath
      .split("/")
      .some((part) => part === ".." || part === "." || !part)
  )
    return new Response("not found", { status: 404 });
  let media;
  try {
    media = servicePath.startsWith("content/")
      ? await contentService.resolveMedia(servicePath.split("/").slice(1))
      : servicePath.startsWith("workflow/")
        ? await resolveWorkflowMedia(servicePath.split("/").slice(1))
        : await clipsService.resolveMedia(servicePath);
  } catch {
    return new Response("not found", { status: 404 });
  }
  if (media === null) return new Response("not found", { status: 404 });
  const file = await stat(media.absolutePath);
  const size = file.size;
  const range = request.headers.get("range");
  const headers = new Headers({
    "content-type": media.mediaType,
    "accept-ranges": "bytes",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  if (url.searchParams.get("download") === "1")
    headers.set(
      "content-disposition",
      `attachment; filename="${path.basename(media.absolutePath).replace(/["\r\n]/g, "")}"`,
    );
  if (request.method.toUpperCase() === "HEAD") {
    headers.set("content-length", String(size));
    return new Response(null, { headers });
  }
  if (range === null) {
    headers.set("content-length", String(size));
    return new Response(
      // Node and Bun declare separate Web Stream types; the runtime stream is WHATWG-compatible.
      Readable.toWeb(
        createReadStream(media.absolutePath),
      ) as unknown as BodyInit,
      { headers },
    );
  }
  let start = 0;
  let end = Math.min(size - 1, MAX_WINDOW - 1);
  let partial = false;
  if (range !== null) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match || (match[1] === "" && match[2] === "")) {
      headers.set("content-range", `bytes */${size}`);
      return new Response(null, { status: 416, headers });
    }
    const suffix = match[1] === "" ? Number(match[2]) : null;
    start = suffix !== null ? Math.max(0, size - suffix) : Number(match[1]);
    const requestedEnd =
      suffix !== null || match[2] === ""
        ? size - 1
        : Math.min(Number(match[2]), size - 1);
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(requestedEnd) ||
      start >= size ||
      requestedEnd < start ||
      (suffix !== null && (!Number.isSafeInteger(suffix) || suffix <= 0))
    ) {
      headers.set("content-range", `bytes */${size}`);
      return new Response(null, { status: 416, headers });
    }
    end = Math.min(requestedEnd, start + MAX_WINDOW - 1);
    partial = true;
  }
  const bytes = await readMediaRange(media.absolutePath, start, end);
  if (partial)
    headers.set(
      "content-range",
      `bytes ${start}-${start + bytes.length - 1}/${size}`,
    );
  headers.set("content-length", String(bytes.length));
  return new Response(new Uint8Array(bytes), {
    status: partial ? 206 : 200,
    headers,
  });
}

export const Route = createFileRoute("/media/$")({
  server: {
    handlers: {
      GET: ({ request }) => handle(request),
      HEAD: ({ request }) => handle(request),
    },
  },
});
