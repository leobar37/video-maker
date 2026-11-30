import { describe, expect, test } from 'bun:test';
import { isMarkdownMediaType, isSafeMarkdownLink, MARKDOWN_CSP, MAX_MARKDOWN_BYTES, renderMarkdownDocument, type MarkdownDocumentMetadata } from './markdown';

const metadata: MarkdownDocumentMetadata = {
  title: 'Plan de trabajo', projectId: 'project-one', assetId: 'brief', revisionId: 'revision-one',
  outputName: 'brief', filename: 'brief.md', mediaType: 'text/markdown',
};

describe('standard, script-free Markdown reader', () => {
  test('CommonMark headings, lists, blockquotes, tables, strike and escaped fenced code', () => {
    const html = renderMarkdownDocument('# Heading\n\n- First\n- Second\n\n1. Ordered\n\n> Quote\n\n| Name | Value |\n| :--- | ---: |\n| item | 2 |\n\n~~removed~~\n\n```html\n<script>alert("x")</script>\n```\n', metadata);
    for (const fragment of ['<h1>Heading</h1>', '<ul>', '<li>First</li>', '<ol>', '<blockquote>', '<table>', '<th class="markdown-align-right">Value</th>', '<s>removed</s>', '<pre><code class="language-html">', '&lt;script&gt;']) {
      expect(html).toContain(fragment);
    }
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('style=');
    expect(html).toContain('href="/styles.css"');
  });

  test('raw HTML, scripts, event handlers, embeds and MDX remain escaped text', () => {
    const html = renderMarkdownDocument('<script>alert(1)</script>\n\n<img src="https://external.invalid/x" onerror="alert(1)">\n\n<iframe src="/api/files/x"></iframe>\n\n<Component onClick={run} />', metadata);
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('&lt;img');
    expect(html).toContain('&lt;iframe');
    expect(html).toContain('&lt;Component');
    expect(html).not.toMatch(/<(script|img|iframe|object|embed)\b/i);
    expect(html).not.toMatch(/<[^>]+\son(?:error|click)=/i);
  });

  test('only deliberate HTTP/HTTPS/mailto/fragment links survive; encoded schemes and paths do not', () => {
    for (const url of ['https://example.invalid/docs', 'http://example.invalid/', 'mailto:team@example.invalid', '#heading']) {
      expect(isSafeMarkdownLink(url)).toBe(true);
      expect(renderMarkdownDocument(`[link](${url})`, metadata)).toContain(`href="${url}"`);
    }
    for (const url of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'java%73cript:alert(1)', '%6a%61vascript:alert(1)', '%256aavascript:alert(1)', 'data:text/html;base64,AA', 'data:image/png;base64,AA', 'file:///etc/passwd', 'vbscript:msgbox(1)', 'java\nscript:alert(1)', '/api/files/arbitrary', '../private.md', '//external.invalid/x', 'https:\\external.invalid', '%23%0ajavascript:alert(1)']) {
      expect(isSafeMarkdownLink(url)).toBe(false);
      const html = renderMarkdownDocument(`[bad](<${url}>)`, metadata);
      expect(html).not.toContain('>bad</a>');
    }
  });

  test('all images are escaped descriptions, never local or external resource loads', () => {
    const html = renderMarkdownDocument('![remote <evil>](https://external.invalid/a.png)\n\n![local](/api/files/project/asset/rev/image)\n\n![relative](../image.png)\n\n![data](data:image/png;base64,AA)', metadata);
    expect(html).toContain('[Imagen: remote &lt;evil&gt;]');
    expect(html).toContain('![local]');
    expect(html).toContain('![relative]');
    expect(html).not.toMatch(/<(img|video|source)\b/i);
    expect(html).not.toContain('src=');
  });

  test('all output identity and title metadata is escaped, including attributes', () => {
    const hostile = '"/><script>alert(1)</script>&';
    const html = renderMarkdownDocument('# Safe', { title: hostile, projectId: hostile, assetId: hostile, revisionId: hostile, outputName: hostile, filename: hostile, mediaType: hostile });
    expect(html).not.toContain(hostile);
    expect(html).not.toContain('<script>');
    expect(html).toContain('&quot;/&gt;&lt;script&gt;alert(1)&lt;/script&gt;&amp;');
    expect(html).toContain('view=documents&amp;project=');
    expect(html).toContain('Descargar original');
    expect(MARKDOWN_CSP).toContain("script-src 'none'");
    expect(MARKDOWN_CSP).toContain("frame-src 'none'");
    expect(MARKDOWN_CSP).toContain('sandbox');
    expect(MARKDOWN_CSP).not.toContain('allow-scripts');
    expect(MARKDOWN_CSP).not.toContain('unsafe-inline');
  });

  test('Markdown aliases are explicit; render size is measured in UTF-8 bytes', () => {
    expect(isMarkdownMediaType('text/markdown')).toBe(true);
    expect(isMarkdownMediaType('text/x-markdown')).toBe(true);
    for (const mediaType of ['text/plain', 'text/html', 'application/javascript', 'image/svg+xml', 'constructor']) expect(isMarkdownMediaType(mediaType)).toBe(false);
    expect(() => renderMarkdownDocument('á'.repeat(MAX_MARKDOWN_BYTES / 2 + 1), metadata)).toThrow(RangeError);
  });
});
