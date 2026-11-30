import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

/** Minimal DOM test seam: exercises the real shell script, not a duplicate classifier. */
class ShellElement {
  children: (ShellElement | string)[] = [];
  attributes: Record<string, string> = {};
  listeners: Record<string, ((event: { target: ShellElement }) => void)[]> = {};
  dataset: Record<string, string> = {};
  className = '';
  textContent = '';
  value = '';
  hidden = false;
  open = false;
  selectedIndex = 0;
  download = '';
  id = '';
  readonly tagName: string;
  onReplaceChildren?: () => void;
  constructor(tag: string) { this.tagName = tag.toUpperCase(); }
  classList = {
    toggle: (name: string, enabled: boolean) => {
      const classes = this.className.split(/\s+/).filter(Boolean).filter((item) => item !== name);
      if (enabled) classes.push(name);
      this.className = classes.join(' ');
    },
  };
  get href() { return this.attributes.href ?? ''; }
  set href(value: string) { this.attributes.href = value; }
  setAttribute(name: string, value: string) {
    this.attributes[name] = String(value);
    if (name === 'value') this.value = String(value);
  }
  removeAttribute(name: string) { delete this.attributes[name]; }
  append(...children: (ShellElement | string)[]) {
    this.children.push(...children);
    if (this.tagName === 'SELECT' && !this.value) {
      const first = this.children.find((child): child is ShellElement => child instanceof ShellElement);
      if (first) this.value = first.value;
    }
  }
  replaceChildren(...children: (ShellElement | string)[]) {
    this.children = [];
    if (this.tagName === 'SELECT') this.value = '';
    this.append(...children);
    this.onReplaceChildren?.();
  }
  addEventListener(name: string, callback: (event: { target: ShellElement }) => void) {
    (this.listeners[name] ??= []).push(callback);
  }
  emit(name: string) {
    for (const callback of this.listeners[name] ?? []) callback({ target: this });
  }
  close() { this.open = false; }
  showModal() { this.open = true; }
}

function descendants(node: ShellElement, predicate: (node: ShellElement) => boolean): ShellElement[] {
  const found = predicate(node) ? [node] : [];
  for (const child of node.children) if (child instanceof ShellElement) found.push(...descendants(child, predicate));
  return found;
}

function catalogEntry(id: string, types: string[], kind = 'image') {
  return {
    projectId: 'project-one', assetId: id, revisionId: 'revision-one', rootHash: 'a'.repeat(64),
    project: { id: 'project-one', name: 'Project One' }, asset: { id, title: `Title ${id}`, kind },
    clients: [{ id: 'client-one', name: 'Client One' }], presets: [], errors: [],
    backup: { status: 'local', receiptVerified: false }, editorialStatus: 'draft',
    production: { presentOutputs: types.map((_, index) => `output-${index}`), missingOutputs: [] },
    outputs: types.map((mediaType, index) => ({ name: `output-${index}`, mediaType, role: 'deliverable', visibility: 'private', servicePath: `files/project-one/${id}/revision-one/output-${index}` })),
  };
}

const entries = [
  catalogEntry('visual', ['image/png', 'video/mp4'], 'other'),
  catalogEntry('document', ['text/markdown']),
  catalogEntry('mixed', ['image/jpeg', 'text/x-markdown', 'application/pdf']),
  catalogEntry('opaque', ['text/html', 'application/javascript', 'image/svg+xml']),
];

async function runShell(search = '', catalogEntries = entries) {
  const [html, script] = await Promise.all([
    readFile(new URL('./ui/index.html', import.meta.url), 'utf8'),
    readFile(new URL('./ui/app.js', import.meta.url), 'utf8'),
  ]);
  const elements: Record<string, ShellElement> = {};
  for (const match of html.matchAll(/<([a-z]+)[^>]*\bid="([^"]+)"/gi)) {
    const node = new ShellElement(match[1]!);
    node.id = match[2]!;
    elements[node.id] = node;
  }
  const body = new ShellElement('body');
  let url = `/${search}`;
  const requests: string[] = [];
  const rendered = Promise.withResolvers<void>();
  elements.status!.onReplaceChildren = () => {
    const status = elements.status!.children[0];
    if (!(status instanceof ShellElement) || status.dataset.kind !== 'loading') rendered.resolve();
  };
  runInNewContext(script, {
    document: { body, getElementById: (id: string) => elements[id], createElement: (tag: string) => new ShellElement(tag) },
    location: { search }, history: { replaceState: (_state: unknown, _unused: string, next: string) => { url = next; } },
    URLSearchParams, setTimeout, clearTimeout,
    fetch: async (request: string) => {
      requests.push(request);
      return { json: async () => ({ ok: true, data: { entries: catalogEntries } }) };
    },
  });
  await rendered.promise;
  return { elements, body, requests, currentUrl: () => url };
}

describe('dashboard output views and navigation', () => {
  test('gallery contains only visual outputs regardless of asset.kind; documents and others stay compact', async () => {
    const shell = await runShell();
    const host = shell.elements.entries!;
    expect(host.children.filter((node) => node instanceof ShellElement).map((node) => (node as ShellElement).attributes['data-asset'])).toEqual(['visual', 'mixed']);
    expect(descendants(host, (node) => node.tagName === 'IMG' || node.tagName === 'VIDEO')).toHaveLength(2);
    shell.elements['view-documents']!.emit('click');
    expect(host.children.map((node) => (node as ShellElement).attributes['data-asset'])).toEqual(['document', 'mixed']);
    expect(descendants(host, (node) => node.tagName === 'IMG' || node.tagName === 'VIDEO')).toHaveLength(0);
    expect(descendants(host, (node) => node.className.includes('card-compact'))).toHaveLength(2);
    expect(descendants(host, (node) => node.className === 'preview').every((node) => node.hidden && node.children.length === 0)).toBe(true);
    const reader = descendants(host, (node) => node.textContent === 'Leer documento' && node.className === 'action-primary')[0]!;
    expect(reader.href).toBe('/api/markdown/project-one/document/revision-one/output-0');
    shell.elements['view-files']!.emit('click');
    expect(host.children.map((node) => (node as ShellElement).attributes['data-asset'])).toEqual(['mixed', 'opaque']);
    expect(descendants(host, (node) => node.tagName === 'IMG' || node.tagName === 'VIDEO')).toHaveLength(0);
    const download = descendants(host, (node) => node.textContent === 'Descargar original')[0]!;
    expect(download.href).toContain('?download=1');
  });

  test('view URLs load directly and switching retains all four filters, even empty catalogs', async () => {
    for (const view of ['documents', 'files', 'other']) {
      const shell = await runShell(`?view=${view}&client=client-one&project=project-one&asset=mixed&kind=image`);
      expect(shell.body.dataset.view).toBe(view === 'other' ? 'files' : view);
      expect(shell.requests[0]).toBe('/api/catalog?client=client-one&project=project-one&asset=mixed&kind=image');
      shell.elements['view-gallery']!.emit('click');
      const params = new URL(shell.currentUrl(), 'http://dashboard.internal').searchParams;
      for (const [key, value] of Object.entries({ client: 'client-one', project: 'project-one', asset: 'mixed', kind: 'image', view: 'gallery' })) expect(params.get(key)).toBe(value);
    }
    const empty = await runShell('?view=documents&project=missing-project&client=missing-client', []);
    empty.elements['view-files']!.emit('click');
    expect(empty.currentUrl()).toContain('project=missing-project');
    expect(empty.currentUrl()).toContain('client=missing-client');
    expect(descendants(empty.elements.status!, (node) => node.dataset.kind === 'empty')).toHaveLength(1);
  });

  test('mixed-output selector switches safely between reader, visual preview and download; diff and badges remain', async () => {
    const shell = await runShell('?view=documents');
    const mixed = (shell.elements.entries!.children as ShellElement[]).find((node) => node.attributes['data-asset'] === 'mixed')!;
    expect(descendants(mixed, (node) => node.className === 'diff')).toHaveLength(1);
    expect(descendants(mixed, (node) => node.className.startsWith('badge '))).toHaveLength(2);
    const selector = descendants(mixed, (node) => node.attributes['aria-label'] === 'Output (nombre declarado)')[0]!;
    const action = descendants(mixed, (node) => node.className === 'action-primary')[0]!;
    const preview = descendants(mixed, (node) => node.className === 'preview')[0]!;
    selector.value = 'output-0';
    selector.emit('change');
    expect(preview.hidden).toBe(false);
    expect(descendants(preview, (node) => node.tagName === 'IMG')).toHaveLength(1);
    expect(action.textContent).toBe('Ampliar');
    selector.value = 'output-2';
    selector.emit('change');
    expect(preview.hidden).toBe(true);
    expect(preview.children).toHaveLength(0);
    expect(action.hidden).toBe(true);
    selector.value = 'output-1';
    selector.emit('change');
    expect(action.textContent).toBe('Leer documento');
    expect(action.href).toBe('/api/markdown/project-one/mixed/revision-one/output-1');
  });

  test('Instagram uses only raster/video deliverables, never document or active download types', async () => {
    const shell = await runShell('?view=instagram');
    const tiles = descendants(shell.elements['instagram-view']!, (node) => node.className === 'ig-tile');
    expect(tiles).toHaveLength(2);
    expect(tiles.map((node) => node.attributes['aria-label'])).toEqual(['Abrir propuesta 1: Title visual', 'Abrir propuesta 2: Title mixed']);
    expect(shell.elements.entries!.hidden).toBe(true);
    expect(shell.elements['view-instagram']!.attributes['aria-pressed']).toBe('true');
  });
});
