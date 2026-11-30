import MarkdownIt from 'markdown-it';

/** Rendering is bounded independently of the original, always-downloadable file. */
export const MAX_MARKDOWN_BYTES = 256 * 1024;
export const MARKDOWN_CSP = "default-src 'none'; style-src 'self'; script-src 'none'; img-src 'none'; media-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; sandbox allow-same-origin allow-downloads";

const MARKDOWN_TYPES: Record<string, true> = { 'text/markdown': true, 'text/x-markdown': true };

export function isMarkdownMediaType(mediaType: string): boolean {
  return MARKDOWN_TYPES[mediaType.trim().toLowerCase()] === true;
}

/** No relative resources or obfuscated schemes; percent decoding is bounded. */
export function isSafeMarkdownLink(url: string): boolean {
  let decoded = url;
  for (let pass = 0; pass < 8; pass++) {
    let next: string;
    try {
      next = decodeURIComponent(decoded);
    } catch {
      return false;
    }
    if (next === decoded) break;
    decoded = next;
    if (pass === 7) return false;
  }
  if (/[\s\u0000-\u001f\u007f\\]/u.test(decoded)) return false;
  if (decoded.startsWith('#')) return true;
  if (!/^(https?:\/\/|mailto:)/i.test(decoded)) return false;
  try {
    const parsed = new URL(decoded);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'mailto:';
  } catch {
    return false;
  }
}

const markdown = new MarkdownIt('commonmark', { html: false, linkify: false, typographer: false, maxNesting: 32 });
markdown.enable(['table', 'strikethrough']);
markdown.validateLink = isSafeMarkdownLink;
markdown.renderer.rules.link_open = (tokens, index, options, _env, renderer) => {
  const token = tokens[index]!;
  // Defense in depth after the parser's link normalization.
  if (!isSafeMarkdownLink(String(token.attrGet('href') ?? ''))) token.attrSet('href', '#');
  token.attrSet('rel', 'noopener noreferrer nofollow');
  return renderer.renderToken(tokens, index, options);
};
markdown.renderer.rules.image = (tokens, index, options, env, renderer) => {
  const token = tokens[index]!;
  const alt = renderer.renderInlineAsText(token.children ?? [], options, env);
  // No Markdown image ever becomes a network request, even same-origin paths.
  return `<span class="markdown-image-note">${markdown.utils.escapeHtml(`[Imagen: ${alt || token.content || 'sin descripción'}]`)}</span>`;
};
const TABLE_ALIGNMENT: Record<string, string> = { 'text-align:left': 'markdown-align-left', 'text-align:center': 'markdown-align-center', 'text-align:right': 'markdown-align-right' };
for (const rule of ['th_open', 'td_open']) {
  markdown.renderer.rules[rule] = (tokens, index, options, _env, renderer) => {
    const token = tokens[index]!;
    const alignment = TABLE_ALIGNMENT[String(token.attrGet('style') ?? '')];
    token.attrs = token.attrs?.filter(([name]) => name !== 'style') ?? null;
    if (alignment) token.attrSet('class', alignment);
    return renderer.renderToken(tokens, index, options);
  };
}

export interface MarkdownDocumentMetadata {
  title: string;
  projectId: string;
  assetId: string;
  revisionId: string;
  outputName: string;
  filename: string;
  mediaType: string;
}

/** A dedicated, script-free reader, never persisted as an output or executed as MDX. */
export function renderMarkdownDocument(source: string, metadata: MarkdownDocumentMetadata): string {
  if (new TextEncoder().encode(source).length > MAX_MARKDOWN_BYTES) {
    throw new RangeError('Markdown exceeds the reader size limit.');
  }
  const escape = markdown.utils.escapeHtml;
  const identity = [metadata.projectId, metadata.assetId, metadata.revisionId, metadata.outputName].map(encodeURIComponent).join('/');
  const backQuery = new URLSearchParams({ view: 'documents', project: metadata.projectId });
  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex, nofollow" />
<title>${escape(metadata.title)} · ${escape(metadata.outputName)} · Studio</title>
<link rel="stylesheet" href="/styles.css" />
</head>
<body class="markdown-reader">
<header class="document-header">
<p class="app-kicker">Studio · Documento sellado</p>
<h1>${escape(metadata.title)}</h1>
<p class="muted">${escape(metadata.projectId)} / ${escape(metadata.assetId)} · Versión ${escape(metadata.revisionId)}</p>
<p class="document-format">${escape(metadata.outputName)} · ${escape(metadata.filename)} · ${escape(metadata.mediaType)}</p>
<nav class="card-actions" aria-label="Acciones del documento">
<a class="action-secondary" href="/?${escape(backQuery.toString())}">Volver a Documentos</a>
<a class="action-primary" href="/api/files/${escape(identity)}?download=1" download="${escape(metadata.filename)}">Descargar original</a>
</nav>
</header>
<main class="markdown-content" aria-label="Contenido del documento">${markdown.render(source)}</main>
<footer class="document-footer muted">Solo lectura · Markdown estándar con tablas y tachado. Imágenes como texto; HTML y MDX no se ejecutan.</footer>
</body>
</html>
`;
}
