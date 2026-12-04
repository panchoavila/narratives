import { test, expect, project } from '../../fixtures/test';
import { MATERIAL_COMPONENT } from '../../../src/code/project/default-code-components/Material';

const photo = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"><defs><linearGradient id="sky" x2="0" y2="1"><stop stop-color="#f5c991"/><stop offset="1" stop-color="#406970"/></linearGradient></defs><rect width="640" height="480" fill="url(#sky)"/><circle cx="460" cy="125" r="65" fill="#fff5d8"/><path d="M0 380L180 110L390 410L490 240L640 390V480H0" fill="#203b49"/><path d="M100 232L180 110L270 240L205 214L174 235L148 201" fill="#f3e7d9"/><path d="M0 440Q320 360 640 435V480H0" fill="#608779"/></svg>`;
const seed = (extra = '') => project().page(`<main data-id="root" style={{ width: '100%', display: 'flex', flexDirection: 'column', padding: '24px', backgroundColor: '#07151d' }}>
  <Material data-id="surface" image="http://localhost:4333/material-test.svg" alt="Mountain at sunset" preset="hologram" ${extra} style={{ position: 'relative', flex: '0 0 auto', width: '100%', height: '360px' }} />
</main>`, { imports: ["import Material from '@/components/Material';"], tiles: [{ id: 'desktop', label: 'Desktop', width: 720 }] })
  .file('components/Material.tsx', MATERIAL_COMPONENT).build();

test.beforeEach(async ({ context }) => {
  await context.route('**/material-test.svg', route => route.fulfill({ contentType: 'image/svg+xml', headers: { 'Access-Control-Allow-Origin': '*' }, body: photo }));
});

test('Material edits, undoes, reopens and exports the same hologram', async ({ page, editor }, info) => {
  await editor.load(seed());
  const surface = editor.sandbox().locator('[data-revyme-material]');
  await expect(surface).toHaveAttribute('data-material-state', 'static');
  await expect(surface.locator('canvas')).toHaveCSS('opacity', '1');
  await editor.select(['surface']);
  const row = page.getByText('Intensity', { exact: true }).locator('xpath=ancestor::*[@data-tool-row][1]');
  const before = await editor.code();
  await row.locator('input').last().fill('0.65');
  await row.locator('input').last().press('Enter');
  await expect.poll(() => editor.attr('surface', 'intensity')).toBe('0.65');
  await expect(editor).toUndoInOneStep(before);
  await page.reload(); await editor.waitForCanvas(); await editor.settled();
  await expect.poll(() => editor.attr('surface', 'intensity')).toBe('0.65');
  await expect(surface).toHaveAttribute('data-material-state', 'static');
  await surface.screenshot({ path: info.outputPath('material-editor.png') });
  await page.locator('[data-tutorial="header-preview-button"]').click();
  const live = page.frameLocator('[data-preview-overlay] iframe').locator('[data-revyme-material]');
  await expect(live).toHaveAttribute('data-material-state', 'playing');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(live).toHaveAttribute('data-material-state', 'static');
  await live.screenshot({ path: info.outputPath('material-preview.png') });
  const exported = await page.evaluate(async files => {
    const { buildSourceExport } = await import(/* @vite-ignore */ '/src/code/project/source-export.ts');
    return buildSourceExport(files, { name: 'Material', runtimeRange: '^0.0.32' });
  }, await editor.snapshotFiles());
  expect(exported.files['app/page.client.tsx']).toContain('intensity={0.65}');
  expect(exported.files['components/Material.tsx']).toContain('RevymeMaterial');
  expect(JSON.parse(exported.files['package.json']).dependencies['@revyme/runtime']).toBe('file:./vendor/revyme-runtime');
  expect(exported.files['vendor/revyme-runtime/dist/index.js']).toContain('RevymeMaterial');
});

test('Material restores the photo on context loss and recovers the hologram', async ({ page, editor }, info) => {
  await editor.load(seed('playing={false}'));
  await page.locator('[data-tutorial="header-preview-button"]').click();
  const surface = page.frameLocator('[data-preview-overlay] iframe').locator('[data-revyme-material]');
  await expect(surface).toHaveAttribute('data-material-state', 'static');
  await surface.locator('canvas').evaluate(el => {
    const ext = (el as HTMLCanvasElement).getContext('webgl2')!.getExtension('WEBGL_lose_context')!;
    (window as unknown as { restoreMaterial: () => void }).restoreMaterial = () => ext.restoreContext();
    ext.loseContext();
  });
  await expect(surface).toHaveAttribute('data-material-state', 'fallback');
  await expect(surface.getByRole('img', { name: 'Mountain at sunset' })).toHaveCSS('opacity', '1');
  await expect(surface.locator('canvas')).toHaveCSS('opacity', '0');
  await surface.screenshot({ path: info.outputPath('material-fallback.png') });
  await surface.evaluate(() => (window as unknown as { restoreMaterial: () => void }).restoreMaterial());
  await expect(surface).toHaveAttribute('data-material-state', 'static');
  await page.setViewportSize({ width: 390, height: 844 });
  // The editor preview has its own chrome; use its actual viewport, not the outer window.
  await expect.poll(() => surface.evaluate(el => ({ width: el.clientWidth, expected: window.innerWidth - 48 })) ).toEqual({ width: 278, expected: 278 });
  await surface.screenshot({ path: info.outputPath('material-mobile.png') });
});

test('Material keeps the image when WebGL is unavailable', async ({ page, editor }) => {
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...args: unknown[]) {
      if (type === 'webgl2') return null;
      return Reflect.apply(original, this, [type, ...args]);
    } as typeof original;
  });
  await editor.load(seed());
  const surface = editor.sandbox().locator('[data-revyme-material]');
  await expect(surface).toHaveAttribute('data-material-state', 'fallback');
  await expect(surface.getByRole('img', { name: 'Mountain at sunset' })).toHaveCSS('opacity', '1');
  await expect(surface.locator('canvas')).toHaveCSS('opacity', '0');
});

test('exported Material pauses offscreen, respects reduced motion and releases GPU resources', async ({ page }) => {
  await page.addInitScript(() => {
    const counters = { draws: 0, uploads: 0, programsDeleted: 0, texturesDeleted: 0 };
    Object.assign(window, { materialCounters: counters });
    const proto = WebGL2RenderingContext.prototype;
    for (const [method, counter] of [['drawArrays', 'draws'], ['texImage2D', 'uploads'], ['deleteProgram', 'programsDeleted'], ['deleteTexture', 'texturesDeleted']] as const) {
      const original = proto[method];
      Object.defineProperty(proto, method, { value: function (...args: unknown[]) {
        counters[counter]++; return Reflect.apply(original, this, args);
      } });
    }
  });
  await page.goto('/e2e/fixtures/material.html');
  const surface = page.locator('[data-revyme-material]');
  const counts = () => page.evaluate(() => (window as unknown as { materialCounters: { draws: number; uploads: number; programsDeleted: number; texturesDeleted: number } }).materialCounters);
  const frames = () => page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))));
  await expect(surface).toHaveAttribute('data-material-state', 'playing');
  const initial = await counts();
  await expect.poll(async () => (await counts()).draws).toBeGreaterThan(initial.draws);
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect(surface).toHaveAttribute('data-material-state', 'static');
  const paused = await counts(); await frames();
  expect((await counts()).draws).toBe(paused.draws);
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect(surface).toHaveAttribute('data-material-state', 'playing');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(surface).toHaveAttribute('data-material-state', 'static');
  const reduced = await counts(); await frames();
  expect((await counts()).draws).toBe(reduced.draws);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect(surface).toHaveAttribute('data-material-state', 'playing');
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect(surface).not.toBeInViewport(); await frames();
  const offscreen = await counts(); await frames();
  expect((await counts()).draws).toBe(offscreen.draws);
  expect(offscreen.uploads).toBe(initial.uploads);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.getByRole('button', { name: 'Unmount', exact: true }).click();
  await expect(surface).toHaveCount(0);
  expect((await counts()).programsDeleted).toBe(initial.programsDeleted + 1);
  expect((await counts()).texturesDeleted).toBe(initial.texturesDeleted + 1);
  const removed = await counts(); await frames();
  expect((await counts()).draws).toBe(removed.draws);
});
