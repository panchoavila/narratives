// scene-inspection.ts — drives the 3D inspection camera on a disk site
// (`/builder/<site>`) and reads what its performance depends on.
//
// The checks are shared: Narratives runs them on the canvas demo
// (e2e/specs/09-scene), and downstream layers run them on their own sites.
// Failure modes they cover, written before the code:
//   freeze never on during an orbit or a 3D pinch; never off at rest (blurry);
//   left on after leaving 3D; the grid left out of it (SCENE-PERF-001);
//   the floor still sized by the viewport's height (SCENE-PERF-002);
//   a full measure pass still running in 3D; no remeasure on exit, or one taken
//   through the rotation, so 2D overlays miss their nodes (SCENE-PERF-003).
//
// Opening a disk site lets the editor persist its 2D camera into the site's
// `_meta/page-camera.json` and touch `_revyme/project-meta.json`;
// `preserveSiteState` puts both back so a run leaves the checkout clean.

import fs from 'node:fs';
import path from 'node:path';
import type { CDPSession, Frame, Page } from '@playwright/test';
import { test, expect } from '../fixtures/test';
import type { Editor } from './editor';

const SANDBOX_PORT = ':5174';
/** The editor's DEV-only test hooks this file uses (src/ProjectLoader.tsx). */
type E2EHooks = {
  traceEntries(pattern: string): Array<{ category: string; data: unknown }>;
  select(ids: string[], vpId?: string): void;
  interactingViewport(): string;
};
/** Longer than the freeze's rest delay (250 ms), so a released freeze has ended. */
const REST_MS = 600;
/** Wheel ticks per pinch direction: about what a trackpad pinch-in sends. */
const PINCH_TICKS = 40;

export function preserveSiteState(site: string): () => void {
  const files = ['_meta/page-camera.json', '_revyme/project-meta.json'].map((f) => path.resolve('sites', site, f));
  const saved = files.map((f) => (fs.existsSync(f) ? fs.readFileSync(f) : null));
  return () => files.forEach((f, i) => {
    const before = saved[i];
    if (before) fs.writeFileSync(f, before);
    else if (fs.existsSync(f)) fs.rmSync(f);
  });
}

export async function openSite(page: Page, editor: Editor, site: string): Promise<Frame> {
  await page.addInitScript(() => localStorage.setItem('revyme-onboarding-completed', 'true'));
  await page.goto(`/builder/${site}`);
  await editor.waitForCanvas();
  await editor.settled();
  const frame = page.frames().find((f) => f.url().includes(SANDBOX_PORT));
  if (!frame) throw new Error('canvas sandbox frame not found');
  return frame;
}

const contentRoot = (editor: Editor) => editor.sandbox().locator('[data-content-root]');

/** Waits for every transition the enter/exit started (rotation, layer separation). */
async function settleTransitions(editor: Editor): Promise<void> {
  await contentRoot(editor).evaluate((el) =>
    Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => {}))));
}

export async function enter3d(page: Page, editor: Editor): Promise<void> {
  await page.getByTitle('Isometric view', { exact: true }).click();
  await expect(contentRoot(editor)).toHaveAttribute('data-scene-inspection', 'isometric');
  await expect(page.locator('.scene-axis-gizmo')).toBeVisible();
  await settleTransitions(editor);
  await page.waitForTimeout(REST_MS);
}

export async function exit3d(page: Page, editor: Editor): Promise<void> {
  await page.keyboard.press('Escape');
  await expect(contentRoot(editor)).not.toHaveAttribute('data-scene-inspection');
  await expect(page.getByTitle('Isometric view', { exact: true })).toBeVisible();
  await editor.settled();
}

/** Centre of the canvas area left visible by the side panels. */
export async function canvasCentre(page: Page): Promise<{ x: number; y: number }> {
  return page.evaluate(() => {
    const host = document.querySelector('[data-canvas-root]')!.getBoundingClientRect();
    const left = document.querySelector('[data-editor-panel="left-primary"]')?.getBoundingClientRect().right ?? host.left;
    const right = document.querySelector('[data-properties-panel]')?.getBoundingClientRect().left ?? host.right;
    return { x: (Math.max(left, host.left) + Math.min(right, host.right)) / 2, y: host.top + host.height / 2 };
  });
}

/** A trackpad pinch: ctrl+wheel, in then back out. */
export async function pinch(page: Page, at: { x: number; y: number }, ticks = PINCH_TICKS): Promise<void> {
  await page.mouse.move(at.x, at.y);
  await page.keyboard.down('Control');
  for (let i = 0; i < ticks * 2; i++) await page.mouse.wheel(0, i < ticks ? -6 : 6);
  await page.keyboard.up('Control');
}

/** Presses on the axis gizmo and orbits; the press stays down until `release`. */
export async function startOrbit(page: Page, steps = 24): Promise<{ release: () => Promise<void> }> {
  const box = (await page.locator('.scene-axis-gizmo').boundingBox())!;
  const x = box.x + box.width / 2 + 2;
  const y = box.y + box.height / 2 + 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= steps; i++) await page.mouse.move(x + i * 8, y + i * 2);
  return { release: () => page.mouse.up() };
}

/** Whether the 3D layers are frozen at their raster scale right now. */
export function freezeState(frame: Frame) {
  return frame.evaluate(() => {
    const root = document.querySelector<HTMLElement>('[data-content-root]')!;
    const viewport = [...root.querySelectorAll<HTMLElement>('[data-viewport][data-node-id]')]
      .find((v) => getComputedStyle(v).visibility !== 'hidden');
    const node = viewport?.querySelector<HTMLElement>('[data-node-id] [data-node-id]') ?? null;
    const floor = root.querySelector<HTMLElement>(':scope > [data-scene-grid] > :not([data-scene-axis])');
    return {
      gesture: root.hasAttribute('data-scene-gesture'),
      node: node ? getComputedStyle(node).willChange : null,
      grid: floor ? getComputedStyle(floor).willChange : null,
    };
  });
}

/** Layouts run by the canvas renderer (the whole page when the sandbox shares its process). */
export async function layoutCounter(page: Page, frame: Frame): Promise<() => Promise<number>> {
  let session: CDPSession;
  try {
    session = await page.context().newCDPSession(frame);
  } catch {
    session = await page.context().newCDPSession(page);
  }
  await session.send('Performance.enable');
  return async () => {
    const { metrics } = await session.send('Performance.getMetrics');
    return metrics.find((m) => m.name === 'LayoutCount')?.value ?? 0;
  };
}

/** The host's selection outline in page pixels: drawn from the host's rect cache, so it
 *  only lines up with the node when that cache holds the node's current 2D geometry. */
export function selectionOutlineBox(page: Page) {
  return page.evaluate(() => {
    const fade = document.querySelector('[data-selection-fade]');
    const svg = fade && [...fade.querySelectorAll(':scope > svg')].find((s) => s.querySelectorAll(':scope > line').length === 4);
    if (!svg) return null;
    const lines = [...svg.querySelectorAll('line')].map((l) => l.getBoundingClientRect());
    const x = Math.min(...lines.map((r) => r.left));
    const y = Math.min(...lines.map((r) => r.top));
    return { x, y, width: Math.max(...lines.map((r) => r.right)) - x, height: Math.max(...lines.map((r) => r.bottom)) - y };
  });
}

/** Full measure passes the sandbox ran (each emits one `allRects-measure` trace). */
export function measurePasses(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as { __e2e: E2EHooks }).__e2e.traceEntries('allRects-measure').length);
}

/** Defines the shared 3D-performance checks for one disk site. */
export function defineScenePerformanceSpecs(site: string, label: string): void {
  test.describe(`3D inspection performance on ${label}`, () => {
    let restore: () => void = () => {};
    test.beforeAll(() => { restore = preserveSiteState(site); });
    test.afterAll(() => restore());

    test(`SCENE-PERF-001 ${label}: orbit and pinch freeze the 3D raster scale, rest releases it`, { tag: ['@p1', '@scene'] }, async ({ page, editor }, info) => {
      const frame = await openSite(page, editor, site);
      await enter3d(page, editor);
      const rested = await freezeState(frame);
      expect(rested.gesture, 'no freeze before the camera moves').toBe(false);
      expect(rested.node).toBe('auto');

      // F1 + G4: while the gizmo is dragged, every 3D layer and the grid keep their raster scale.
      const orbit = await startOrbit(page);
      await expect.poll(() => freezeState(frame)).toEqual({ gesture: true, node: 'transform', grid: 'transform' });
      await page.screenshot({ path: info.outputPath(`${site}-orbit-held.png`) });
      await orbit.release();
      // F3: at rest the layers re-raster at the scale they are seen at.
      await expect.poll(() => freezeState(frame), { timeout: 3_000 }).toEqual({ gesture: false, node: 'auto', grid: 'auto' });

      // F2: a pinch in 3D holds the freeze while the wheel runs and releases it after.
      const centre = await canvasCentre(page);
      await page.mouse.move(centre.x, centre.y);
      await page.keyboard.down('Control');
      for (let i = 0; i < 8; i++) await page.mouse.wheel(0, -6);
      const duringPinch = await freezeState(frame);
      await page.keyboard.up('Control');
      expect(duringPinch.gesture, 'a 3D pinch freezes the raster scale').toBe(true);
      await expect.poll(() => freezeState(frame), { timeout: 3_000 }).toMatchObject({ gesture: false, node: 'auto' });
      await page.screenshot({ path: info.outputPath(`${site}-zoomed-rested.png`) });

      // F5: nothing of the freeze survives the exit, even a release armed just before it.
      const late = await startOrbit(page, 6);
      await late.release();
      await exit3d(page, editor);
      await page.waitForTimeout(REST_MS);
      const after = await frame.evaluate(() => {
        const root = document.querySelector<HTMLElement>('[data-content-root]')!;
        const node = root.querySelector<HTMLElement>('[data-viewport] [data-node-id] [data-node-id]');
        return { gesture: root.hasAttribute('data-scene-gesture'), node: node ? getComputedStyle(node).willChange : null };
      });
      expect(after).toEqual({ gesture: false, node: 'auto' });
    });

    test(`SCENE-PERF-002 ${label}: the floor grid is sized by the viewport width, not its height`, { tag: ['@p1', '@scene'] }, async ({ page, editor }, info) => {
      const frame = await openSite(page, editor, site);
      await enter3d(page, editor);
      const grid = await frame.evaluate(() => {
        const root = document.querySelector<HTMLElement>('[data-content-root]')!;
        const viewport = [...root.querySelectorAll<HTMLElement>('[data-viewport][data-node-id]')]
          .find((v) => getComputedStyle(v).visibility !== 'hidden')!;
        const floor = root.querySelector<HTMLElement>(':scope > [data-scene-grid] > :not([data-scene-axis])')!;
        return {
          viewportWidth: viewport.offsetWidth,
          viewportHeight: viewport.offsetHeight,
          floor: parseFloat(floor.style.width),
          axes: root.querySelectorAll(':scope > [data-scene-grid] > [data-scene-axis]').length,
        };
      });
      await page.screenshot({ path: info.outputPath(`${site}-grid.png`) });
      // G1: the floor spans the page's width with a margin, never twice its height.
      expect(grid.floor).toBeGreaterThanOrEqual(grid.viewportWidth);
      expect(grid.floor).toBeLessThanOrEqual(Math.max(2 * grid.viewportWidth, 1600));
      expect(grid.floor).toBeLessThanOrEqual(4000);
      expect(grid.axes).toBe(3); // G3
    });

    test(`SCENE-PERF-003 ${label}: no full remeasure while inspecting, one on exit`, { tag: ['@p1', '@scene'] }, async ({ page, editor }, info) => {
      const frame = await openSite(page, editor, site);
      const layouts = await layoutCounter(page, frame);
      const centre = await canvasCentre(page);

      // The same pinch in 2D is the yardstick.
      const before2d = await layouts();
      await pinch(page, centre);
      await page.waitForTimeout(REST_MS);
      const layouts2d = (await layouts()) - before2d;

      await enter3d(page, editor);
      const passes = await measurePasses(page);
      const before3d = await layouts();
      await pinch(page, centre);
      await startOrbit(page, 12).then((o) => o.release());
      await page.waitForTimeout(REST_MS);
      const layouts3d = (await layouts()) - before3d;
      // M1: no measure pass ran in 3D, and the canvas laid out about as often as in 2D.
      expect(await measurePasses(page), 'full measure passes while inspecting').toBe(passes);
      expect(layouts3d, `3D pinch layouts ${layouts3d} vs 2D ${layouts2d}`).toBeLessThan(layouts2d + 500);

      // M2/M3: leaving remeasures once, after the rotation is gone, so 2D overlays line up.
      await exit3d(page, editor);
      await expect.poll(() => measurePasses(page)).toBeGreaterThan(passes);
      const target = await frame.evaluate(() => {
        const viewport = document.querySelector<HTMLElement>('[data-viewport][data-node-id]')!;
        const pick = [...viewport.children].find((el) => {
          const r = el.getBoundingClientRect();
          return el.getAttribute('data-id') && r.width > 40 && r.height > 20 && r.top >= 0 && r.top < innerHeight;
        });
        return pick?.getAttribute('data-id') ?? viewport.getAttribute('data-id');
      });
      await page.evaluate((id) => (window as unknown as { __e2e: E2EHooks }).__e2e.select([id!]), target);
      await editor.settled();
      const node = (await editor.nodeBox(target!))!;
      await expect.poll(async () => {
        const b = await selectionOutlineBox(page);
        if (!b) return Infinity;
        return Math.max(Math.abs(b.x - node.x), Math.abs(b.y - node.y), Math.abs(b.width - node.width), Math.abs(b.height - node.height));
      }, { message: 'the selection outline must match the node after leaving 3D' }).toBeLessThan(3);
      await page.screenshot({ path: info.outputPath(`${site}-after-exit-selection.png`) });
      await info.attach('measure-counts', {
        body: JSON.stringify({ site, layouts2d, layouts3d, target }, null, 2),
        contentType: 'application/json',
      });
    });
  });
}

// ─── 3D continues the 2D view (ENTRY-*) ─────────────────────────────────
// Failure modes, written before the code (Websites
// research/2026-11-25-3d-continuous-entry/FAILURE-MODES.md): the camera jumps on
// entry (C1); the pivot is not the point at the centre of the screen (C2) or
// moves after entry (C3); the header plane and the canvas disagree (C4); the
// grid follows the pivot (C5); an off-screen breakpoint gives an empty 3D
// view (C6); 3D shows another breakpoint than the one on screen (C7); a centre
// outside every breakpoint (C8); exit restores the pre-entry camera (C9);
// re-entry reuses the old pivot (C10); a double click or Escape during entry
// leaves 3D half on (C11); switching breakpoint in 3D does not reframe (C12);
// entering 3D changes where edits go (C14); a re-entry during the exit
// animation moves the pivot while the plane is still turned (C15).
//
// The probe is a 2x2 element inside the scene root at a scene point. It is not
// a canvas node, so layer separation never moves it: only the camera and the
// plane's rotation do, which is exactly what the view continuity is about.

/** Largest on-screen drift of the point being looked at, in CSS px. */
const DRIFT_PX = 2;
/** How long to sample the probe after a click on the 3D toggle or Escape. */
const SAMPLE_MS = 900;

interface SceneViewportBox { id: string; x: number; y: number; width: number; height: number }
interface Point { x: number; y: number }

/** The breakpoints in scene coordinates, read from the sandbox DOM. A breakpoint
 *  off screen is culled (display:none); its placeholder keeps its exact box. */
function sceneViewports(frame: Frame): Promise<SceneViewportBox[]> {
  return frame.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-content-root] > [data-viewport][data-node-id]')]
    .map((el) => {
      const id = el.dataset.viewport!;
      const ph = document.querySelector<HTMLElement>(`[data-content-root] > [data-culling-placeholder="${id}"]`);
      return {
        id,
        x: parseFloat(el.style.left) || el.offsetLeft,
        y: parseFloat(el.style.top) || el.offsetTop,
        width: el.offsetWidth || parseFloat(ph?.style.width ?? '') || parseFloat(el.style.width) || 0,
        height: el.offsetHeight || parseFloat(ph?.style.height ?? '') || 0,
      };
    }));
}

/** The breakpoint 3D shows: the one not hidden by the inspection CSS. */
function shownViewport(frame: Frame): Promise<string | null> {
  return frame.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-content-root] > [data-viewport][data-node-id]')]
    .find((el) => getComputedStyle(el).visibility !== 'hidden')?.dataset.viewport ?? null);
}

/** The 2D camera as the sandbox applies it (translate3d + scale on `[data-canvas-camera]`). */
function cameraTransform(frame: Frame): Promise<string> {
  return frame.evaluate(() => document.querySelector<HTMLElement>('[data-content-root]')!.parentElement!.style.transform);
}

/** 2D scene -> page mapping, from two probes at scene (0,0) and (1000,0): never
 *  culled, unlike a breakpoint. Valid only while the plane is flat. */
async function sceneMapping(frame: Frame): Promise<{ s: number; ox: number; oy: number }> {
  await addProbe(frame, 'map-a', { x: 0, y: 0 });
  await addProbe(frame, 'map-b', { x: 1000, y: 0 });
  const a = await probeAt(frame, 'map-a'), b = await probeAt(frame, 'map-b');
  await frame.evaluate(() => document.querySelectorAll('[data-e2e-probe^="map-"]').forEach((el) => el.remove()));
  return { s: (b.x - a.x) / 1000, ox: a.x, oy: a.y };
}

async function sceneAtPage(frame: Frame, p: Point): Promise<Point> {
  const m = await sceneMapping(frame);
  return { x: (p.x - m.ox) / m.s, y: (p.y - m.oy) / m.s };
}

/** Pans (plain wheel) until the scene point `target` sits at the canvas centre. */
async function panSceneTo(page: Page, frame: Frame, target: Point): Promise<void> {
  const centre = await canvasCentre(page);
  await page.mouse.move(centre.x, centre.y);
  // Up to 30 wheel steps: under a loaded full run a step can move less than asked, and 12
  // was not always enough to cross 1.2 screens (ENTRY-003 on Thayér, 2026-11-29).
  for (let i = 0; i < 30; i++) {
    const m = await sceneMapping(frame);
    const dx = m.ox + target.x * m.s - centre.x, dy = m.oy + target.y * m.s - centre.y;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
    await page.mouse.wheel(Math.max(-600, Math.min(600, dx)), Math.max(-600, Math.min(600, dy)));
    await page.waitForTimeout(80);
  }
  throw new Error(`could not pan scene point ${JSON.stringify(target)} to the canvas centre`);
}

/** A trackpad pinch in one direction only, at the canvas centre. */
async function zoomAtCentre(page: Page, ticks: number): Promise<void> {
  const centre = await canvasCentre(page);
  await page.mouse.move(centre.x, centre.y);
  await page.keyboard.down('Control');
  for (let i = 0; i < Math.abs(ticks); i++) await page.mouse.wheel(0, ticks > 0 ? -6 : 6);
  await page.keyboard.up('Control');
  await page.waitForTimeout(REST_MS);
}

async function addProbe(frame: Frame, name: string, p: Point): Promise<void> {
  await frame.evaluate(({ name, p }) => {
    const probe = document.createElement('div');
    probe.dataset.e2eProbe = name;
    probe.style.cssText = `position:absolute;left:${p.x - 1}px;top:${p.y - 1}px;width:2px;height:2px;pointer-events:none;`;
    document.querySelector('[data-content-root]')!.appendChild(probe);
  }, { name, p });
}

function removeProbes(frame: Frame): Promise<void> {
  return frame.evaluate(() => document.querySelectorAll('[data-e2e-probe]').forEach((el) => el.remove()));
}

async function probeAt(frame: Frame, name: string): Promise<Point> {
  const b = (await frame.locator(`[data-e2e-probe="${name}"]`).boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}

/** Samples the probe for `ms`; one screenshot about halfway through the animation. */
async function sampleProbe(page: Page, frame: Frame, name: string, ms: number, shot?: string): Promise<Array<Point & { t: number }>> {
  const samples: Array<Point & { t: number }> = [];
  const start = Date.now();
  let shotTaken = !shot;
  while (Date.now() - start < ms) {
    samples.push({ t: Date.now() - start, ...(await probeAt(frame, name)) });
    if (!shotTaken && Date.now() - start > 140) { shotTaken = true; await page.screenshot({ path: shot! }); }
  }
  return samples;
}

/** Samples several probes together for `ms`. */
async function sampleProbes(frame: Frame, names: string[], ms: number): Promise<Record<string, Point[]>> {
  const out: Record<string, Point[]> = Object.fromEntries(names.map((n) => [n, []]));
  const start = Date.now();
  while (Date.now() - start < ms) for (const n of names) out[n].push(await probeAt(frame, n));
  return out;
}

const interacting = (page: Page) => page.evaluate(() => (window as unknown as { __e2e: E2EHooks }).__e2e.interactingViewport());
const traceCount = (page: Page, pattern: string) => page.evaluate((p) => (window as unknown as { __e2e: E2EHooks }).__e2e.traceEntries(p).length, pattern);

const drift = (samples: Point[], from: Point) => Math.max(0, ...samples.map((p) => Math.hypot(p.x - from.x, p.y - from.y)));

/** The plane's pivot, read from the scene root, and the host header plane's. */
async function pivots(page: Page, frame: Frame): Promise<{ scene: Point; headers: Point | null }> {
  const parse = (v: string) => { const [x, y] = v.split(' ').map(parseFloat); return { x, y }; };
  const scene = parse(await frame.evaluate(() => document.querySelector<HTMLElement>('[data-content-root]')!.style.transformOrigin));
  const headers = await page.evaluate(() => document.querySelector<HTMLElement>('[data-viewport-header-plane]')?.style.transformOrigin ?? '');
  return { scene, headers: headers ? parse(headers) : null };
}

/** Clicks the 3D toggle and samples the probe while the view turns. */
async function enter3dWatching(page: Page, editor: Editor, frame: Frame, probe: string, shot?: string) {
  await page.getByTitle('Isometric view', { exact: true }).click();
  const samples = await sampleProbe(page, frame, probe, SAMPLE_MS, shot);
  await expect(contentRoot(editor)).toHaveAttribute('data-scene-inspection', 'isometric');
  await settleTransitions(editor);
  await page.waitForTimeout(REST_MS);
  return samples;
}

/** Presses Escape and samples the probe while the view flattens. */
async function exit3dWatching(page: Page, editor: Editor, frame: Frame, probe: string) {
  await page.keyboard.press('Escape');
  const samples = await sampleProbe(page, frame, probe, SAMPLE_MS);
  await expect(contentRoot(editor)).not.toHaveAttribute('data-scene-inspection');
  await editor.settled();
  return samples;
}

/** Defines the "3D continues the 2D view" checks for one disk site. */
export function defineSceneEntrySpecs(site: string, label: string): void {
  test.describe(`3D continues the 2D view on ${label}`, () => {
    let restore: () => void = () => {};
    test.beforeAll(() => { restore = preserveSiteState(site); });
    test.afterAll(() => restore());

    test(`ENTRY-001 ${label}: the point at the centre stays put through entry, orbit, zoom and exit`, { tag: ['@p1', '@scene'] }, async ({ page, editor }, info) => {
      const frame = await openSite(page, editor, site);
      const [first] = await sceneViewports(frame);
      // Look at part of the first breakpoint, zoomed in, away from its centre.
      const target = { x: first.x + Math.min(400, first.width * 0.3), y: first.y + Math.min(300, first.height * 0.2) };
      await page.evaluate(([vp]) => (window as unknown as { __e2e: E2EHooks }).__e2e.select([], vp), [first.id]);
      await panSceneTo(page, frame, target);
      await zoomAtCentre(page, 12);
      const centre = await canvasCentre(page);
      const looked = await sceneAtPage(frame, centre);
      await addProbe(frame, 'centre', looked);
      const before = await probeAt(frame, 'centre');
      const camera2d = await cameraTransform(frame);
      const scale2d = (await sceneMapping(frame)).s;
      await page.screenshot({ path: info.outputPath(`${site}-entry-0-before.png`) });

      // C1 + C2: entry keeps the camera and turns about the point being looked at.
      const entering = await enter3dWatching(page, editor, frame, 'centre', info.outputPath(`${site}-entry-1-mid.png`));
      await page.screenshot({ path: info.outputPath(`${site}-entry-2-settled.png`) });
      const camera3d = await cameraTransform(frame);
      const p3d = await pivots(page, frame);
      const grid = await frame.evaluate(() => {
        const g = document.querySelector<HTMLElement>('[data-content-root] > [data-scene-grid]')!;
        return { left: parseFloat(g.style.left), top: parseFloat(g.style.top) };
      });
      const shown = await shownViewport(frame);
      const shownBox = (await sceneViewports(frame)).find((v) => v.id === shown)!;

      // C3: an orbit, a 3D zoom and a selection change leave the pivot where it is.
      const orbit = await startOrbit(page, 12);
      const orbiting = await sampleProbe(page, frame, 'centre', 300);
      await orbit.release();
      await page.waitForTimeout(REST_MS);
      await zoomAtCentre(page, 10);
      const firstNode = await frame.evaluate((id) => document.querySelector(`[data-content-root] > [data-viewport="${id}"][data-node-id]`)!.getAttribute('data-id')!, first.id);
      await page.evaluate(([id]) => (window as unknown as { __e2e: E2EHooks }).__e2e.select([id]), [firstNode]);
      await page.waitForTimeout(REST_MS);
      const pAfter = await pivots(page, frame);
      const zoomed3d = await probeAt(frame, 'centre');
      await page.screenshot({ path: info.outputPath(`${site}-entry-3-orbited-zoomed.png`) });

      // C9: exit flattens in place and keeps the 3D zoom.
      const exiting = await exit3dWatching(page, editor, frame, 'centre');
      const scaleAfter = (await sceneMapping(frame)).s;
      const after = await probeAt(frame, 'centre');
      await page.screenshot({ path: info.outputPath(`${site}-entry-4-after-exit.png`) });
      await removeProbes(frame);

      const summary = {
        site, viewport: first.id, looked, centre, before, camera2d, camera3d, scale2d, scaleAfter,
        entryDrift: drift(entering, before), orbitDrift: drift(orbiting, before), exitDrift: drift(exiting, zoomed3d),
        pivotEntry: p3d, pivotAfterOrbitZoomSelect: pAfter, grid, shown,
        samples: { entering, orbiting, exiting },
      };
      fs.writeFileSync(info.outputPath(`${site}-entry-001.json`), JSON.stringify(summary, null, 2));
      await info.attach('entry-001', { body: JSON.stringify(summary, null, 2), contentType: 'application/json' });

      expect(Math.hypot(before.x - centre.x, before.y - centre.y), 'the probe starts at the canvas centre').toBeLessThan(DRIFT_PX);
      expect(camera3d, 'C1: entry keeps the 2D camera').toBe(camera2d);
      expect(shown, 'the breakpoint on screen is the one shown in 3D').toBe(first.id);
      expect(summary.entryDrift, 'C2: the point looked at stays put while the view turns').toBeLessThan(DRIFT_PX);
      expect(Math.abs(p3d.scene.x - looked.x) + Math.abs(p3d.scene.y - looked.y), 'C2: the pivot is the point looked at').toBeLessThan(1);
      expect(p3d.headers, 'C4: the header plane turns about the same pivot').toEqual(p3d.scene);
      expect(Math.abs(grid.left - (shownBox.x + shownBox.width / 2)) + Math.abs(grid.top - (shownBox.y + shownBox.height / 2)), 'C5: the grid stays centred on the breakpoint').toBeLessThan(1);
      expect(summary.orbitDrift, 'C3: the pivot holds through an orbit').toBeLessThan(DRIFT_PX);
      expect(pAfter.scene, 'C3: orbit, zoom and selection keep the entry pivot').toEqual(p3d.scene);
      expect(summary.exitDrift, 'C9: the point stays put while the view flattens').toBeLessThan(DRIFT_PX);
      expect(scaleAfter / scale2d, 'C9: exit keeps the zoom done in 3D').toBeGreaterThan(1.1);
      expect(Math.hypot(after.x - zoomed3d.x, after.y - zoomed3d.y), 'C9: no jump after exit').toBeLessThan(DRIFT_PX);
    });

    test(`ENTRY-002 ${label}: 3D shows the breakpoint on screen, and re-entry turns about the new centre`, { tag: ['@p1', '@scene'] }, async ({ page, editor }, info) => {
      const frame = await openSite(page, editor, site);
      const viewports = await sceneViewports(frame);
      test.skip(viewports.length < 2, 'needs two breakpoints');
      const results: Array<Record<string, unknown>> = [];
      // The click stays in the first breakpoint; the screen moves to the others.
      await page.evaluate(([vp]) => (window as unknown as { __e2e: E2EHooks }).__e2e.select([], vp), [viewports[0].id]);
      for (const vp of viewports.slice(1, 3)) {
        const target = { x: vp.x + vp.width / 2, y: vp.y + Math.min(300, vp.height / 2) };
        await panSceneTo(page, frame, target);
        const looked = await sceneAtPage(frame, await canvasCentre(page));
        await addProbe(frame, vp.id, looked);
        const before = await probeAt(frame, vp.id);
        const entering = await enter3dWatching(page, editor, frame, vp.id);
        const shown = await shownViewport(frame);
        await page.screenshot({ path: info.outputPath(`${site}-entry-002-${vp.id}.png`) });
        const editingIn3d = await interacting(page);
        await exit3d(page, editor);
        const editingAfter = await interacting(page);
        results.push({ viewport: vp.id, shown, looked, entryDrift: drift(entering, before), editingIn3d, editingAfter });
        await removeProbes(frame);
        expect(editingAfter, `C14: leaving 3D gives edits back to ${viewports[0].id}`).toBe(viewports[0].id);
        // C7 + C10: the breakpoint under the centre, turned about the new centre.
        expect(shown, `C7: 3D shows ${vp.id}, the breakpoint on screen`).toBe(vp.id);
        expect(drift(entering, before), `C10: re-entry turns about the new centre (${vp.id})`).toBeLessThan(DRIFT_PX);
      }
      fs.writeFileSync(info.outputPath(`${site}-entry-002.json`), JSON.stringify(results, null, 2));
    });

    test(`ENTRY-003 ${label}: off screen reframes, a centre between breakpoints clamps, a double click stays 2D, a breakpoint switch reframes`, { tag: ['@p1', '@scene'] }, async ({ page, editor }, info) => {
      const frame = await openSite(page, editor, site);
      const viewports = await sceneViewports(frame);
      const [first] = viewports;
      const area = async () => {
        const c = await canvasCentre(page);
        const host = (await page.locator('[data-canvas-root]').boundingBox())!;
        return { left: c.x - 200, right: c.x + 200, top: host.y, bottom: host.y + host.height };
      };
      const report: Record<string, unknown> = { site };

      // C6: nothing on screen -> 3D reframes to the breakpoint instead of an empty view.
      await page.evaluate(([vp]) => (window as unknown as { __e2e: E2EHooks }).__e2e.select([], vp), [first.id]);
      const host = (await page.locator('[data-canvas-root]').boundingBox())!;
      const m = await sceneMapping(frame);
      // 1.2 screens up and left of the breakpoint's corner: nothing of it is on screen.
      await panSceneTo(page, frame, { x: first.x - 1.2 * host.width / m.s, y: first.y - 1.2 * host.height / m.s });
      await enter3d(page, editor);
      const shown = await shownViewport(frame);
      const box = (await frame.locator(`[data-content-root] > [data-viewport="${shown}"][data-node-id]`).boundingBox())!;
      const a = await area();
      report.offscreen = { shown, box, area: a };
      await page.screenshot({ path: info.outputPath(`${site}-entry-003-offscreen.png`) });
      await exit3d(page, editor);
      expect(box.x < a.right && box.x + box.width > a.left && box.y < a.bottom && box.y + box.height > a.top, 'C6: the breakpoint is on screen after entry').toBe(true);

      // C8: the centre between two breakpoints -> the pivot is the nearest point of the chosen one.
      const right = viewports.find((v) => v.x > first.x + first.width);
      if (right) {
        const y = first.y + Math.min(300, first.height / 2, right.height / 2);
        await panSceneTo(page, frame, { x: (first.x + first.width + right.x) / 2, y });
        await addProbe(frame, 'left-edge', { x: first.x + first.width, y });
        await addProbe(frame, 'right-edge', { x: right.x, y });
        const edges = { [first.id]: await probeAt(frame, 'left-edge'), [right.id]: await probeAt(frame, 'right-edge') };
        await page.getByTitle('Isometric view', { exact: true }).click();
        const both = await sampleProbes(frame, ['left-edge', 'right-edge'], SAMPLE_MS);
        await settleTransitions(editor);
        const chosen = await shownViewport(frame);
        const pivot = (await pivots(page, frame)).scene;
        const leftSamples = both['left-edge'], rightSamples = both['right-edge'];
        await page.screenshot({ path: info.outputPath(`${site}-entry-003-gap.png`) });
        await exit3d(page, editor);
        await removeProbes(frame);
        const held = chosen === first.id ? drift(leftSamples, edges[first.id]) : drift(rightSamples, edges[right.id]);
        report.gap = { chosen, pivot, held };
        expect([first.id, right.id], 'C8: a breakpoint next to the centre is chosen').toContain(chosen);
        expect(pivot.x, 'C8: the pivot is that breakpoint\'s nearest edge').toBeCloseTo(chosen === first.id ? first.x + first.width : right.x, 0);
        expect(held, 'C8: the clamped point stays put').toBeLessThan(DRIFT_PX);
      }

      // C11: two clicks in one task (the second lands while the first entry is
      // still measuring) cancel it; so does Escape during that wait.
      const cancelledBefore = await traceCount(page, 'scene-composer:entry-cancelled');
      await page.evaluate(() => {
        const button = document.querySelector<HTMLElement>('[title="Isometric view"]')!;
        button.click(); button.click();
      });
      await page.waitForTimeout(SAMPLE_MS + REST_MS);
      const afterDouble = await contentRoot(editor).getAttribute('data-scene-inspection');
      await page.evaluate(() => {
        document.querySelector<HTMLElement>('[title="Isometric view"]')!.click();
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      await page.waitForTimeout(SAMPLE_MS + REST_MS);
      const afterEscape = await contentRoot(editor).getAttribute('data-scene-inspection');
      const cancelled = (await traceCount(page, 'scene-composer:entry-cancelled')) - cancelledBefore;
      report.cancel = { afterDouble, afterEscape, cancelled };
      expect(afterDouble, 'C11: a double click does not leave 3D on').toBeNull();
      expect(afterEscape, 'C11: Escape during the entry keeps 2D').toBeNull();
      expect(cancelled, 'C11: both went through the cancel path').toBe(2);

      // C12: switching breakpoint while in 3D reframes to it, pivot at its centre.
      const other = viewports.find((v) => v.id !== first.id);
      if (other) {
        await panSceneTo(page, frame, { x: first.x + first.width / 2, y: first.y + Math.min(300, first.height / 2) });
        await enter3d(page, editor);
        await page.evaluate(([vp]) => (window as unknown as { __e2e: E2EHooks }).__e2e.select([], vp), [other.id]);
        await expect.poll(() => shownViewport(frame)).toBe(other.id);
        await settleTransitions(editor);
        await page.waitForTimeout(REST_MS);
        const pivot = (await pivots(page, frame)).scene;
        // Measured now: a culled breakpoint's placeholder can be larger than its tile.
        const live = (await sceneViewports(frame)).find((v) => v.id === other.id)!;
        const otherBox = (await frame.locator(`[data-content-root] > [data-viewport="${other.id}"][data-node-id]`).boundingBox())!;
        const a2 = await area();
        await page.screenshot({ path: info.outputPath(`${site}-entry-003-switch.png`) });
        await exit3d(page, editor);
        report.switch = { other: other.id, pivot, otherBox };
        expect(Math.abs(pivot.x - (live.x + live.width / 2)) + Math.abs(pivot.y - (live.y + live.height / 2)), 'C12: pivot at the new breakpoint\'s centre').toBeLessThan(1);
        expect(otherBox.x < a2.right && otherBox.x + otherBox.width > a2.left, 'C12: the new breakpoint is framed').toBe(true);
      }
      // C15: Escape and an immediate re-entry, after a pan in 3D moved the camera.
      await enter3d(page, editor);
      const centre = await canvasCentre(page);
      await page.mouse.move(centre.x, centre.y);
      await page.mouse.wheel(240, 120);
      await page.waitForTimeout(REST_MS);
      await page.keyboard.press('Escape');
      await page.evaluate(() => document.querySelector<HTMLElement>('[title="Isometric view"]')!.click());
      await expect(contentRoot(editor)).toHaveAttribute('data-scene-inspection', 'isometric');
      await settleTransitions(editor);
      const order = await page.evaluate(() => (window as unknown as { __e2e: E2EHooks }).__e2e
        .traceEntries('scene-composer:(mode|entry)$').map((e) => e.category));
      report.reentry = { order: order.slice(-4) };
      await page.screenshot({ path: info.outputPath(`${site}-entry-003-reentry.png`) });
      await exit3d(page, editor);
      // An exit cut short by a new entry never logs its settle, so the last two
      // must be this exit settling, then the re-entry.
      expect(order.slice(-2), 'C15: the re-entry starts after the exit has flattened the plane').toEqual(['scene-composer:mode', 'scene-composer:entry']);

      fs.writeFileSync(info.outputPath(`${site}-entry-003.json`), JSON.stringify(report, null, 2));
    });
  });
}

// ─── Clipping in 3D (CLIP-*) ────────────────────────────────────────────
// Failure modes, written before the code (Websites
// research/2026-11-27-3d-clipping/FAILURE-MODES.md), and review 1's additions:
//   K1/K2   a leaf (photo, svg, ellipsis text) paints past its own box, or loses depth;
//   K3/K4   a leaf a container cropped in 2D spills in 3D, or the fix flattens;
//   K6/K7   nested crops intersect; a node wholly outside its crop is hidden;
//   K8/K9   an authored clip-path is kept; a turned or mirrored node is left alone;
//   K11     a real render in 3D keeps the cuts right; K12 exit leaves nothing;
//   K15     a breakpoint that crops in 2D cuts its leaves in 3D;
//   R1-R6   (review 1) svg leaves, zero-size crops, inline "clippers", signed insets
//           that keep outlines, escaping absolute boxes, one-axis crops.
// The fixture is a set of canvas nodes inserted into a breakpoint in 2D. No site
// source changes; it is removed at the end. A render rebuilds the DOM from the
// node map, which does not know the fixture, so K11 runs on real content (CLIP-003).

const SVG_PHOTO = 'data:image/svg+xml;utf8,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="300"><rect width="600" height="300" fill="#e33"/><rect x="250" width="100" height="300" fill="#3a3"/></svg>');

/** The fixture. Coordinates in comments are in the card's padding box (292x192 at the card's
 *  inner corner: a 300x200 border-box card with a 4px border). `p` prefixes every id. */
function clipFixture(p: string, edgeLeft: number): string {
  const n = (id: string, style: string, tag = 'div', inner = '') => {
    const attrs = `data-node-id="${p}-${id}" data-id="${p}-${id}" style="${style}"`;
    if (tag === 'img') return `<img ${attrs} src="${SVG_PHOTO}" alt="">`;
    if (tag === 'svg') return `<svg ${attrs} xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#08c"/></svg>`;
    return `<${tag} ${attrs}>${inner}</${tag}>`;
  };
  // Sites restyle bare elements (`img { max-width: 100% }` on Thayér and Real): pin what the cuts depend on.
  const abs = 'position:absolute;margin:0;padding:0;max-width:none;max-height:none;min-width:0;min-height:0;box-sizing:border-box;';
  return n('card', `${abs}left:40px;top:40px;width:300px;height:200px;box-sizing:border-box;border:4px solid #000;overflow:hidden;background:#fff;z-index:9999`, 'div', [
    n('wrap', 'position:static;width:50px;height:50px;overflow:hidden;background:#eee', 'div',
      n('escape', `${abs}left:100px;top:60px;width:80px;height:40px;background:#9c6`)), // R5: its block is the card, not the wrap
    n('photo', `${abs}left:-150px;top:-50px;width:592px;height:292px`, 'img'), // K3: 150 | 50 past each side
    n('cover', `${abs}left:10px;top:10px;width:100px;height:100px;object-fit:cover`, 'img'), // K1
    n('text', `${abs}left:200px;top:150px;width:300px;height:20px;font:14px/20px sans-serif`, 'p', 'text past the card edge'), // K3 + R4
    n('inner', `${abs}left:220px;top:20px;width:120px;height:120px;overflow:hidden;background:#ddd`, 'div', // past the card's right edge
      n('nested', `${abs}left:60px;top:60px;width:200px;height:200px;background:#33a`)), // K6: (280..480, 80..280)
    n('outside', `${abs}left:400px;top:0;width:50px;height:50px;background:#a3a`), // K7
    n('turned', `${abs}left:250px;top:150px;width:100px;height:100px;background:#aa3;transform:rotate(20deg)`), // K9
    n('mirrored', `${abs}left:250px;top:100px;width:100px;height:60px;background:#a63;transform:scaleX(-1)`), // K9
    n('authored', `${abs}left:-30px;top:120px;width:100px;height:100px;background:#3aa;clip-path:circle(40%)`), // K8
    n('ellipsis', `${abs}left:10px;top:120px;width:80px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font:14px/20px sans-serif`, 'p', 'a long line that the box cuts'), // K1
    n('svg', `${abs}left:240px;top:40px;width:120px;height:60px`, 'svg'), // R1: 68 past the right edge
    n('svg-out', `${abs}left:300px;top:0;width:40px;height:40px`, 'svg'), // R1 + K7
  ].join('')) +
    n('free', `${abs}left:140px;top:300px;width:100px;height:100px;overflow:visible;background:#eee`, 'div',
      n('free-child', `${abs}left:-50px;top:0;width:100px;height:50px;background:#333`)) + // no crop above it
    n('acc', `${abs}left:140px;top:420px;width:200px;height:0;overflow:hidden`, 'div', // R2: a closed accordion
      n('acc-row', 'width:200px;height:40px;background:#c33', 'div', n('acc-text', 'margin:0;font:14px/20px sans-serif', 'p', 'hidden in 2D'))) +
    n('line', `${abs}left:140px;top:470px;width:200px`, 'div', // R3: overflow does not apply to an inline box
      n('inline', 'overflow:hidden', 'span', n('inline-b', '', 'b', 'bold text'))) +
    n('axis', `${abs}left:140px;top:520px;width:100px;height:40px;overflow-x:clip;overflow-y:visible;background:#eee`, 'div', // R6
      n('axis-leaf', `${abs}left:-30px;top:-20px;width:160px;height:80px;background:#3c9`)) +
    n('edge', `${abs}left:${edgeLeft}px;top:300px;width:200px;height:50px;background:#f80`); // K15: 150 past the breakpoint
}

/** clip-path as computed: inset(t r b l) in whole px, or the raw value. */
function parseInset(v: string): number[] | string {
  const m = /^inset\(([^)]*)\)$/.exec(v.trim());
  if (!m) return v;
  const parts = m[1].split(/\s+/).map((x) => (x.endsWith('%') ? x : parseFloat(x)));
  if (parts.some((x) => typeof x === 'string')) return v;
  const [t, r = t, b = t, l = r] = parts as number[];
  return [t, r, b, l].map((x) => Math.round(x));
}

async function nodeState(frame: Frame, ids: string[]) {
  return frame.evaluate((ids) => Object.fromEntries(ids.map((id) => {
    const el = document.querySelector<HTMLElement>(`[data-content-root] [data-id="${id}"]`);
    if (!el) return [id, null];
    const cs = getComputedStyle(el);
    return [id, { overflow: cs.overflow, clipPath: cs.clipPath, mark: el.hasAttribute('data-scene-clip') }];
  })), ids);
}

/** Whether `id` still rises in 3D: dropping its lift must move it on screen. */
async function depthLive(frame: Frame, id: string): Promise<{ live: boolean; dx: number; dy: number }> {
  return frame.evaluate((id) => {
    const el = document.querySelector<HTMLElement>(`[data-content-root] [data-id="${id}"]`)!;
    // Nodes animate `translate` (320 ms): without this the read returns the old value.
    el.style.setProperty('transition', 'none', 'important');
    const lifted = el.getBoundingClientRect();
    el.style.setProperty('translate', 'none', 'important');
    const flat = el.getBoundingClientRect();
    el.style.removeProperty('translate');
    el.getBoundingClientRect();
    el.style.removeProperty('transition');
    const dx = lifted.x - flat.x, dy = lifted.y - flat.y;
    return { live: Math.abs(dx) + Math.abs(dy) > 1, dx, dy };
  }, id);
}

/** The 2D oracle, read with the 2D cascade (real overflow), independently of the 3D
 *  measurement: nodes whose painted box a cropping ancestor cuts. A leaf counts when
 *  the crop cuts it; a container when it lies wholly outside. Out-of-flow boxes escape
 *  the crops below their containing block; overflow does not apply to inline boxes;
 *  turned or mirrored boxes and spatial surfaces are left out (the code skips them). */
function croppedIn2d(frame: Frame, viewportId: string): Promise<string[]> {
  return frame.evaluate((vpId) => {
    const vp = [...document.querySelectorAll<HTMLElement>('[data-content-root] > [data-viewport][data-node-id]')].find((v) => v.dataset.viewport === vpId)!;
    const replaced = 'img, video, canvas, iframe, embed, object, svg';
    const isLeaf = (el: Element) => el.matches(replaced) || !el.querySelector('[data-node-id]');
    const inSvg = (el: Element) => el.tagName.toLowerCase() !== 'svg' && !!el.parentElement?.closest('svg');
    const cs = (el: Element) => getComputedStyle(el);
    const turned = (el: Element) => {
      const s = cs(el);
      if (s.rotate !== 'none' || (s.scale !== 'none' && s.scale.split(' ').some((v) => parseFloat(v) < 0))) return true;
      if (s.transform === 'none') return false;
      const m = new DOMMatrixReadOnly(s.transform);
      return !m.is2D || Math.abs(m.b) > 1e-6 || Math.abs(m.c) > 1e-6 || m.a < 0 || m.d < 0;
    };
    const crop = (el: Element) => {
      const s = cs(el);
      if (s.display === 'inline' || s.display === 'contents' || isLeaf(el)) return null;
      const x = s.overflowX !== 'visible', y = s.overflowY !== 'visible';
      if (!x && !y) return null;
      const r = el.getBoundingClientRect();
      const he = el as HTMLElement;
      // Client offsets are layout px; the rect is screen px at the camera's zoom.
      const sx = he.offsetWidth ? r.width / he.offsetWidth : 1, sy = he.offsetHeight ? r.height / he.offsetHeight : 1;
      const left = r.left + he.clientLeft * sx, top = r.top + he.clientTop * sy;
      return { x, y, left, top, right: left + he.clientWidth * sx, bottom: top + he.clientHeight * sy };
    };
    const contains = (s: CSSStyleDeclaration, fixed: boolean) => s.transform !== 'none' || s.perspective !== 'none' || s.filter !== 'none' || (!fixed && s.position !== 'static');
    const out: string[] = [];
    for (const el of [...vp.querySelectorAll<HTMLElement>('[data-node-id]')]) {
      if (inSvg(el) || el.closest('[data-revyme-spatial-surface]') || cs(el).clipPath !== 'none') continue;
      const leaf = isLeaf(el);
      if (!leaf && el.querySelector('[data-revyme-spatial-surface]')) continue;
      const r = el.getBoundingClientRect();
      let L = -Infinity, T = -Infinity, R = Infinity, B = Infinity, any = false, skip = turned(el);
      let escape: string | null = ['absolute', 'fixed'].includes(cs(el).position) ? cs(el).position : null;
      for (let a = el.parentElement; a && a.closest('[data-content-root]'); a = a.parentElement) {
        const s = cs(a);
        if (escape && !contains(s, escape === 'fixed')) continue; // between the box and its containing block
        if (a.hasAttribute('data-node-id')) {
          const c = crop(a);
          if (c) {
            if (skip) { any = false; break; }
            any = true;
            if (c.x) { L = Math.max(L, c.left); R = Math.min(R, c.right); }
            if (c.y) { T = Math.max(T, c.top); B = Math.min(B, c.bottom); }
          }
        }
        if (turned(a)) skip = true;
        escape = ['absolute', 'fixed'].includes(s.position) ? s.position : null;
      }
      if (!any || skip || !r.width || !r.height) continue; // nothing to paint
      // Compare in layout px (half a px), not screen px: at a far zoom a screen px is many layout px.
      const he = el as HTMLElement;
      const w = typeof he.offsetWidth === 'number' ? he.offsetWidth : parseFloat(cs(el).width);
      const h = typeof he.offsetHeight === 'number' ? he.offsetHeight : parseFloat(cs(el).height);
      const ex = 0.5 * (r.width / (w || 1)), ey = 0.5 * (r.height / (h || 1));
      const empty = R <= r.left || L >= r.right || B <= r.top || T >= r.bottom;
      const cut = r.left < L - ex || r.top < T - ey || r.right > R + ex || r.bottom > B + ey;
      if (empty || (leaf && cut)) out.push(el.getAttribute('data-node-id')!);
    }
    return out;
  }, viewportId);
}

/** Nodes of a breakpoint carrying a cut in 3D, by data-node-id, with their cut. */
function cutIn3d(frame: Frame, viewportId: string): Promise<Record<string, string>> {
  return frame.evaluate((vpId) => {
    const vp = [...document.querySelectorAll<HTMLElement>('[data-content-root] > [data-viewport][data-node-id]')].find((v) => v.dataset.viewport === vpId)!;
    return Object.fromEntries([...vp.querySelectorAll<HTMLElement>('[data-scene-clip]')].map((el) => [el.getAttribute('data-node-id')!, getComputedStyle(el).clipPath]));
  }, viewportId);
}

async function openPage(page: Page, editor: Editor, frame: Frame, file: string): Promise<void> {
  if (!file) return;
  await page.evaluate((f) => (window as unknown as { __e2e: { openFile(p: string): void } }).__e2e.openFile(f), file);
  await editor.settled();
  await frame.locator('[data-content-root] > [data-viewport][data-node-id]').first().waitFor({ state: 'attached' });
  await page.waitForTimeout(REST_MS);
}

/** Defines the "3D keeps the 2D crops" checks for one disk site. `pages` are extra page
 *  files (opened with the E2E hook) whose real content is checked too. */
export function defineSceneClipSpecs(site: string, label: string, pages: string[] = []): void {
  test.describe(`3D keeps the 2D crops on ${label}`, () => {
    let restore: () => void = () => {};
    test.beforeAll(() => { restore = preserveSiteState(site); });
    test.afterAll(() => restore());

    test(`CLIP-001 ${label}: the fixture's crops hold in 3D without flattening, at any zoom and breakpoint`, { tag: ['@p1', '@scene'] }, async ({ page, editor }, info) => {
      const frame = await openSite(page, editor, site);
      const vpId = await page.evaluate(() => (window as unknown as { __e2e: E2EHooks }).__e2e.interactingViewport());
      const all = await sceneViewports(frame);
      const vpBox = all.find((v) => v.id === vpId)!;
      const other = all.find((v) => v.id !== vpId);
      const vpCrops = await frame.evaluate((id) => getComputedStyle(document.querySelector<HTMLElement>(`[data-content-root] > [data-viewport="${id}"][data-node-id]`)!).overflow, vpId);
      const insert = (id: string, p: string, width: number) => frame.evaluate(({ id, html }) => {
        document.querySelector<HTMLElement>(`[data-content-root] > [data-viewport="${id}"][data-node-id]`)!.insertAdjacentHTML('beforeend', html);
      }, { id, html: clipFixture(p, width - 50) });
      await insert(vpId, 'e2e', vpBox.width);
      if (other) await insert(other.id, 'e2e2', other.width);
      const names = ['card', 'wrap', 'escape', 'photo', 'cover', 'text', 'inner', 'nested', 'outside', 'turned', 'mirrored', 'authored', 'ellipsis', 'svg', 'svg-out', 'free-child', 'acc-row', 'acc-text', 'inline-b', 'axis-leaf', 'edge'];
      const ids = names.map((x) => `e2e-${x}`);
      const before = await nodeState(frame, ids);
      await panSceneTo(page, frame, { x: vpBox.x + 190, y: vpBox.y + 240 });
      await page.screenshot({ path: info.outputPath(`${site}-clip-2d.png`) });

      await enter3d(page, editor);
      const in3d = await nodeState(frame, ids);
      const depth = Object.fromEntries(await Promise.all(['card', 'photo', 'cover', 'nested', 'svg', 'text'].map(async (x) => [x, await depthLive(frame, `e2e-${x}`)])));
      await page.screenshot({ path: info.outputPath(`${site}-clip-3d.png`) });

      // A render may strip the marks; the next update writes them back without measuring.
      await frame.evaluate(() => document.querySelectorAll('[data-id^="e2e-"][data-scene-clip]').forEach((el) => { el.removeAttribute('data-scene-clip'); (el as HTMLElement).style.removeProperty('--scene-clip'); }));
      await page.evaluate(() => (window as unknown as { __e2e: E2EHooks }).__e2e.select(['e2e-card']));
      await expect.poll(async () => (await nodeState(frame, ['e2e-photo']))['e2e-photo']?.clipPath).toBe(in3d['e2e-photo']!.clipPath);

      // Breakpoint switch in 3D: the other breakpoint was measured at entry.
      let switched: Record<string, unknown> | null = null;
      if (other) {
        await page.evaluate((vp) => (window as unknown as { __e2e: E2EHooks }).__e2e.select([], vp), other.id);
        await expect.poll(() => shownViewport(frame)).toBe(other.id);
        switched = await nodeState(frame, ['e2e2-photo', 'e2e2-svg', 'e2e2-acc-row']);
        await page.evaluate((vp) => (window as unknown as { __e2e: E2EHooks }).__e2e.select([], vp), vpId);
      }
      await exit3d(page, editor);
      const after = await nodeState(frame, ids);
      const leftovers = await frame.evaluate(() => ({
        marks: document.querySelectorAll('[data-scene-clip]').length,
        vars: [...document.querySelectorAll<HTMLElement>('[data-content-root] [data-node-id]')].filter((el) => el.style.getPropertyValue('--scene-clip')).length,
      }));

      // Zoom: the cuts are in the leaf's own px, so another zoom gives the same cuts.
      await zoomAtCentre(page, 10);
      await enter3d(page, editor);
      const zoomed = await nodeState(frame, ['e2e-photo', 'e2e-text', 'e2e-nested', 'e2e-svg']);
      await exit3d(page, editor);
      await frame.evaluate(() => document.querySelectorAll('[data-id="e2e-card"], [data-id="e2e2-card"], [data-id^="e2e-"], [data-id^="e2e2-"]').forEach((el) => { if (!el.parentElement?.closest('[data-id^="e2e"]')) el.remove(); }));

      const summary = { site, viewport: vpId, viewportOverflow: vpCrops, before, in3d, depth, switched, after, leftovers, zoomed };
      fs.writeFileSync(info.outputPath(`${site}-clip-001.json`), JSON.stringify(summary, null, 2));
      const inset = (state: Record<string, { clipPath: string } | null>, id: string) => parseInset(state[id]!.clipPath);

      expect(in3d['e2e-cover']!.overflow, 'K1: a photo keeps its own crop').toBe('clip');
      expect(in3d['e2e-ellipsis']!.overflow, 'K1: a text leaf keeps its own crop').toBe('hidden');
      expect(in3d['e2e-svg']!.overflow, 'K1: an svg keeps its own crop').toBe('hidden');
      for (const [x, d] of Object.entries(depth)) expect((d as { live: boolean }).live, `K2/K4: ${x} still rises`).toBe(true);
      expect(in3d['e2e-card']!.overflow, 'K4: the container stays visible, so its children keep depth').toBe('visible');
      expect(inset(in3d, 'e2e-photo'), 'K3: the photo is cut to the card').toEqual([50, 150, 50, 150]);
      expect(inset(in3d, 'e2e-text'), 'K3/R4: the text is cut at the card edge, other sides open to the card').toEqual([-150, 208, -22, -200]);
      expect(inset(in3d, 'e2e-nested'), 'K6: nested crops intersect (the card cuts more than the inner box)').toEqual([-60, 188, 140, -60]);
      expect(in3d['e2e-outside']!.clipPath, 'K7: a leaf outside its card is hidden').toMatch(/^inset\(50%/);
      expect(in3d['e2e-turned']!.mark, 'K9: a turned leaf is left alone').toBe(false);
      expect(in3d['e2e-mirrored']!.mark, 'K9: a mirrored leaf is left alone').toBe(false);
      expect(in3d['e2e-authored']!.clipPath, 'K8: an authored clip-path is kept').toBe(before['e2e-authored']!.clipPath);
      expect(inset(in3d, 'e2e-svg'), 'R1: an svg leaf is cut').toEqual([-40, 68, -92, -240]);
      expect(in3d['e2e-svg-out']!.clipPath, 'R1/K7: an svg outside its card is hidden').toMatch(/^inset\(50%/);
      expect(in3d['e2e-escape']!.mark, 'R5: an absolute box escapes the static wrapper\'s crop').toBe(false);
      expect(in3d['e2e-acc-row']!.clipPath, 'R2: a container inside a zero-height crop is hidden').toMatch(/^inset\(50%/);
      expect(in3d['e2e-acc-text']!.clipPath, 'R2: a leaf inside a zero-height crop is hidden').toMatch(/^inset\(50%/);
      expect(in3d['e2e-inline-b']!.mark, 'R3: an inline box crops nothing').toBe(false);
      const axis = inset(in3d, 'e2e-axis-leaf') as number[];
      expect([axis[1], axis[3]], 'R6: overflow-x crops left and right').toEqual([30, 30]);
      expect(axis[0] < 0 && axis[2] < 0, 'R6: ... and does not cut top or bottom (only a cropping breakpoint could)').toBe(true);
      expect(in3d['e2e-free-child']!.mark, 'a leaf nothing crops is not cut').toBe(false);
      if (vpCrops !== 'visible') expect((inset(in3d, 'e2e-edge') as number[])[1], 'K15: a cropping breakpoint cuts its leaves').toBe(150);
      else expect(in3d['e2e-edge']!.mark, 'K15: a breakpoint that does not crop cuts nothing').toBe(false);
      if (switched) {
        expect((switched as Record<string, { clipPath: string }>)['e2e2-photo'].clipPath, 'switch: the other breakpoint\'s photo is cut').toBe(in3d['e2e-photo']!.clipPath);
        expect((switched as Record<string, { clipPath: string }>)['e2e2-acc-row'].clipPath, 'switch: ...and its accordion hidden').toMatch(/^inset\(50%/);
      }
      expect(after['e2e-photo']!.clipPath, 'K12: no cut survives exit').toBe('none');
      expect(after['e2e-card']!.overflow, 'K12: the card crops again in 2D').toBe('hidden');
      expect(leftovers, 'K12: no mark or custom property survives exit').toEqual({ marks: 0, vars: 0 });
      for (const id of ['e2e-photo', 'e2e-text', 'e2e-nested', 'e2e-svg']) expect(zoomed[id]!.clipPath, `zoom: ${id} gets the same cut at another zoom`).toBe(in3d[id]!.clipPath);
    });

    for (const file of ['', ...pages]) {
      const pageLabel = file || 'the home page';
      const slug = (file || 'home').replace(/[^\w]+/g, '-');
      test(`CLIP-002 ${label}, ${pageLabel}: exactly the nodes cropped in 2D are cut in 3D, and every replaced node keeps its own crop`, { tag: ['@p1', '@scene'] }, async ({ page, editor }, info) => {
        const frame = await openSite(page, editor, site);
        await openPage(page, editor, frame, file);
        const vpId = await page.evaluate(() => (window as unknown as { __e2e: E2EHooks }).__e2e.interactingViewport());
        const cropped = await croppedIn2d(frame, vpId);
        const own = (id: string) => frame.evaluate((vp) => [...document.querySelectorAll<HTMLElement>(`[data-content-root] > [data-viewport="${vp}"] :is(img, video, canvas, svg)[data-node-id]`)]
          .map((el) => getComputedStyle(el).overflow), id);
        const own2d = await own(vpId);
        test.skip(cropped.length === 0 && own2d.length === 0, 'nothing cropped and no replaced node on this page: nothing to check');
        await enter3d(page, editor);
        const cut = await cutIn3d(frame, vpId);
        const own3d = await own(vpId);
        await page.screenshot({ path: info.outputPath(`${site}-clip-002-${slug}.png`) });
        await exit3d(page, editor);
        const marked = Object.keys(cut);
        const report = { site, file: file || 'home', viewport: vpId, cropped: cropped.length, cut: marked.length, missing: cropped.filter((id) => !marked.includes(id)), extra: marked.filter((id) => !cropped.includes(id)), replaced: own3d.length };
        fs.writeFileSync(info.outputPath(`${site}-clip-002-${slug}.json`), JSON.stringify(report, null, 2));
        expect(report.missing, 'K3: every node cropped in 2D is cut in 3D').toEqual([]);
        expect(report.extra, 'no node is cut in 3D that 2D did not crop').toEqual([]);
        expect(own3d, 'K1: every replaced node keeps its 2D overflow in 3D').toEqual(own2d);
      });
    }

    for (const file of ['', ...pages]) {
      const slug = (file || 'home').replace(/[^\w]+/g, '-');
      test(`CLIP-003 ${label}, ${file || 'the home page'}: a real render in 3D keeps every cut`, { tag: ['@p1', '@scene'] }, async ({ page, editor }, info) => {
        const frame = await openSite(page, editor, site);
        await openPage(page, editor, frame, file);
        const vpId = await page.evaluate(() => (window as unknown as { __e2e: E2EHooks }).__e2e.interactingViewport());
        await enter3d(page, editor);
        const before = await cutIn3d(frame, vpId);
        test.skip(Object.keys(before).length === 0, 'no cut on this page: nothing a render could break');
        const renders = await page.evaluate(() => (window as unknown as { __e2e: E2EHooks }).__e2e.traceEntries('canvas:render|render-done').length);
        await page.evaluate(() => (window as unknown as { __e2e: { forceRender(): void } }).__e2e.forceRender());
        await page.waitForTimeout(REST_MS);
        const after = await cutIn3d(frame, vpId);
        await page.screenshot({ path: info.outputPath(`${site}-clip-003-${slug}.png`) });
        await exit3d(page, editor);
        fs.writeFileSync(info.outputPath(`${site}-clip-003-${slug}.json`), JSON.stringify({ site, file: file || 'home', renders, before, after }, null, 2));
        expect(after, 'K11: after a real render in 3D the same nodes carry the same cuts').toEqual(before);
      });
    }
  });
}

// ─── Leaving 3D plays the entry backwards (EXIT-*) ──────────────────────
// Failure modes, written before the code (Websites
// research/2026-11-29-3d-exit-reverse/FAILURE-MODES.md): the exit reuses the
// entry's ease-out instead of its mirror (X1); the layers' fall is not mirrored
// or not in step (X2); an exit after a long orbit spins the long way, or the
// re-base to the short way jumps (X3); perspective is dropped mid-exit by a matrix
// interpolation (X4); the header plane moves on another curve (X5); reduced motion
// still animates (X7); the 2D state after exit differs from before entry (X8).

const TURN_MS = 320;

/** Records every animation frame in the canvas iframe for `ms`: the plane's rotation angle
 *  (axis-angle, from its computed matrix; perspective leaves the 3x3 part alone) and a deep
 *  node's lift. Started before the action, read with `readTurn`. */
function recordTurn(frame: Frame, ms = 900): Promise<void> {
  return frame.evaluate((ms) => {
    const root = document.querySelector<HTMLElement>('[data-content-root]')!;
    const vp = [...root.querySelectorAll<HTMLElement>(':scope > [data-viewport][data-node-id]')].find((v) => getComputedStyle(v).visibility !== 'hidden')!;
    const lifted = vp.querySelector<HTMLElement>('[data-node-id] [data-node-id] [data-node-id]') ?? vp.querySelector<HTMLElement>('[data-node-id]');
    const angle = (t: string) => {
      if (!t || t === 'none') return 0;
      const v = t.replace(/^matrix(3d)?\(|\)$/g, '').split(',').map(Number);
      if (v.length === 6) return Math.abs(Math.atan2(v[1], v[0]) * 180 / Math.PI);
      const c = Math.max(-1, Math.min(1, (v[0] + v[5] + v[10] - 1) / 2));
      return Math.acos(c) * 180 / Math.PI;
    };
    // rotateX(a) rotateY(b) is the matrix Rx·Ry: in matrix3d's column-major values,
    // a = atan2(v6, v5) and b = atan2(v8, v0). CSS eases each angle on its own, so these
    // follow the curve exactly (the axis-angle of the whole turn does not).
    const pitchYaw = (t: string) => {
      if (!t || t === 'none') return [0, 0];
      const v = t.replace(/^matrix(3d)?\(|\)$/g, '').split(',').map(Number);
      if (v.length !== 16) return [0, 0];
      return [Math.atan2(v[6], v[5]) * 180 / Math.PI, Math.atan2(v[8], v[0]) * 180 / Math.PI];
    };
    const out: Array<{ t: number; angle: number; lift: number; pitch?: number; yaw?: number; node?: number[]; probe?: number[]; set?: string }> = [];
    const probe = document.querySelector<HTMLElement>('[data-e2e-probe]');
    const box = (el: Element | null) => { if (!el) return undefined; const r = el.getBoundingClientRect(); return [r.x, r.y]; };
    (window as unknown as { __turn: typeof out }).__turn = out;
    const t0 = performance.now();
    // The transition starts when the plane's transform is written (the projection
    // flushes styles right then); frames alone cannot show the start of a slow ease-in.
    let last = root.style.transform;
    const watch = new MutationObserver(() => {
      if (root.style.transform !== last) { last = root.style.transform; out.push({ t: performance.now() - t0, angle: NaN, lift: NaN, set: last }); }
    });
    watch.observe(root, { attributes: true, attributeFilter: ['style'] });
    setTimeout(() => watch.disconnect(), ms + 50);
    // Chrome starts a CSS transition at a later frame than the style change: its startTime
    // (same clock as performance.now) is where the curve really begins.
    const started = new WeakSet<Animation>();
    const step = () => {
      // The frame's time: computed styles in a frame are sampled at the timeline's time,
      // which trails performance.now() by however late the callback runs (45 ms here).
      const t = Number(document.timeline.currentTime) - t0;
      for (const a of root.getAnimations()) {
        if ((a as CSSTransition).transitionProperty === 'transform' && a.startTime !== null && !started.has(a)) {
          started.add(a);
          out.push({ t: Number(a.startTime) - t0, angle: NaN, lift: NaN, set: 'start' });
        }
      }
      const tr = lifted ? getComputedStyle(lifted).translate.split(' ') : [];
      const m = getComputedStyle(root).transform;
      const [pitch, yaw] = pitchYaw(m);
      out.push({ t, angle: angle(m), pitch, yaw, lift: tr.length === 3 ? parseFloat(tr[2]) : 0, node: box(lifted), probe: box(probe) });
      if (performance.now() - t0 < ms) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }, ms);
}
type TurnSample = { t: number; angle: number; lift: number; pitch?: number; yaw?: number; node?: number[]; probe?: number[]; set?: string };
/** The frames on either side of the first style write in a record (a re-base or the exit target). */
function aroundFirstWrite(rec: TurnSample[]) {
  const w = rec.find((s) => s.set !== undefined && s.set !== 'start');
  const frames = rec.filter((s) => s.set === undefined);
  if (!w) return null;
  const before = [...frames].reverse().find((s) => s.t < w.t);
  const after = frames.find((s) => s.t >= w.t);
  return before && after ? { before, after } : null;
}
const step = (a?: number[], b?: number[]) => (a && b ? Math.hypot(a[0] - b[0], a[1] - b[1]) : NaN);
const readTurn = (frame: Frame) => frame.evaluate(() => (window as unknown as { __turn: TurnSample[] }).__turn);

/** CSS cubic-bezier(x1, y1, x2, y2) as a function of time (0..1), solved by bisection. */
function cubicBezier(x1: number, y1: number, x2: number, y2: number) {
  const at = (a: number, b: number, s: number) => 3 * a * s * (1 - s) ** 2 + 3 * b * s ** 2 * (1 - s) + s ** 3;
  return (x: number) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let lo = 0, hi = 1;
    for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (at(x1, x2, mid) < x) lo = mid; else hi = mid; }
    return at(y1, y2, (lo + hi) / 2);
  };
}
/** The entry's curve (SCENE_EASING), and the same curve played backwards. */
const easeEntry = cubicBezier(0.22, 1, 0.36, 1);
const easeExit = (x: number) => 1 - easeEntry(1 - x);

/** Worst gap between measured progress and the expected curve, over the frames of one turn.
 *  `t0` is when the target was written; frames are compared at their own times. */
function curveGap(samples: TurnSample[], key: 'yaw' | 'pitch' | 'lift', from: number, to: number, t0: number, curve: (x: number) => number) {
  let worst = 0, n = 0;
  for (const s of samples) {
    const value = s[key];
    if (s.set !== undefined || value === undefined || Number.isNaN(value)) continue;
    const x = (s.t - t0) / TURN_MS;
    if (x <= 0.02 || x >= 0.98) continue;
    const progress = (value - from) / (to - from);
    worst = Math.max(worst, Math.abs(progress - curve(x)));
    n++;
  }
  return { worst, n };
}

async function pressEscapeAndRecord(page: Page, frame: Frame, ms = 900) {
  await recordTurn(frame, ms);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(ms + 100);
  return readTurn(frame);
}

async function clickIsometricAndRecord(page: Page, frame: Frame, ms = 900) {
  await recordTurn(frame, ms);
  await page.getByTitle('Isometric view', { exact: true }).click();
  await page.waitForTimeout(ms + 100);
  return readTurn(frame);
}

/** Records every inline `transition` the canvas plane and the host's header plane take. */
async function watchTransitions(page: Page, frame: Frame): Promise<() => Promise<{ scene: string[]; headers: string[] }>> {
  const install = (el: HTMLElement | null) => {
    const seen: string[] = [];
    if (el) new MutationObserver(() => { const t = el.style.transition; if (t && seen[seen.length - 1] !== t) seen.push(t); }).observe(el, { attributes: true, attributeFilter: ['style'] });
    return seen;
  };
  await frame.evaluate(`window.__seen = (${install.toString()})(document.querySelector('[data-content-root]'))`);
  await page.evaluate(`window.__seen = (${install.toString()})(document.querySelector('[data-viewport-header-plane]'))`);
  return async () => ({ scene: await frame.evaluate('window.__seen') as string[], headers: await page.evaluate('window.__seen') as string[] });
}

/** The plane's and header plane's inline styles: they must be the same before entry and after exit. */
async function planeStyles(page: Page, frame: Frame) {
  const scene = await frame.evaluate(() => { const r = document.querySelector<HTMLElement>('[data-content-root]')!; return { transform: r.style.transform, transition: r.style.transition, origin: r.style.transformOrigin }; });
  const headers = await page.evaluate(() => { const p = document.querySelector<HTMLElement>('[data-viewport-header-plane]'); return p ? { transform: p.style.transform, transition: p.style.transition, origin: p.style.transformOrigin } : null; });
  return { scene, headers };
}

/** Defines the "leaving 3D retraces entering" checks for one disk site. */
export function defineSceneExitSpecs(site: string, label: string): void {
  test.describe(`Leaving 3D plays the entry backwards on ${label}`, () => {
    let restore: () => void = () => {};
    test.beforeAll(() => { restore = preserveSiteState(site); });
    test.afterAll(() => restore());

    test(`EXIT-001 ${label}: the turn and the layers' fall mirror the entry in time, and 2D is as before`, { tag: ['@p1', '@scene'] }, async ({ page, editor }, info) => {
      const frame = await openSite(page, editor, site);
      const before = await planeStyles(page, frame);
      const entry = await clickIsometricAndRecord(page, frame);
      await expect(contentRoot(editor)).toHaveAttribute('data-scene-inspection', 'isometric');
      const turned = entry[entry.length - 1].angle, lifted = entry[entry.length - 1].lift;
      const transitions = await watchTransitions(page, frame);
      const exit = await pressEscapeAndRecord(page, frame);
      const seen = await transitions();
      await expect(contentRoot(editor)).not.toHaveAttribute('data-scene-inspection');
      await editor.settled();
      const after = await planeStyles(page, frame);
      // Where each turn starts: the transition's own start time, after its target was written.
      const frames = (rec: TurnSample[]) => rec.filter((s) => s.set === undefined);
      const startAfter = (rec: TurnSample[], written: RegExp) => {
        const w = rec.find((s) => s.set && written.test(s.set));
        return rec.find((s) => s.set === 'start' && w && s.t >= w.t - 20 && s.t <= w.t + 300)?.t ?? NaN;
      };
      const entryStart = startAfter(entry, /rotateX\((?!0deg)/);
      const exitStart = startAfter(exit, /rotateX\(0deg\)/);
      const yaw3d = frames(entry)[frames(entry).length - 1].yaw ?? 0;
      const g = {
        entryTurn: curveGap(entry, 'yaw', 0, yaw3d, entryStart, easeEntry),
        exitTurn: curveGap(exit, 'yaw', yaw3d, 0, exitStart, easeExit),
        exitTurnOnEntryCurve: curveGap(exit, 'yaw', yaw3d, 0, exitStart, easeEntry),
        exitPitch: curveGap(exit, 'pitch', frames(entry)[frames(entry).length - 1].pitch ?? 0, 0, exitStart, easeExit),
        entryLift: curveGap(entry, 'lift', 0, lifted, entryStart, easeEntry),
        exitLift: curveGap(exit, 'lift', lifted, 0, exitStart, easeExit),
      };
      fs.writeFileSync(info.outputPath(`${site}-exit-001.json`), JSON.stringify({ site, turned, lifted, entryStart, exitStart, gaps: g, seen, before, after, entry, exit }, null, 2));
      // X5: the header plane goes back on the same curve as the canvas plane.
      const reversed = (list: string[]) => list.find((t) => /0\.64,\s*0,\s*0\.78,\s*0/.test(t));
      expect(reversed(seen.scene), 'X1: the canvas plane goes back on the reversed curve').toBeTruthy();
      expect(reversed(seen.headers), 'X5: the header plane goes back on the same curve').toBe(reversed(seen.scene));
      // X1/X6: every frame of the exit sits on the entry's curve played backwards, and every
      // frame of the entry on its own curve. The exit's frames would miss the backwards curve
      // badly if the exit used the entry's ease-out.
      const tol = 0.12;
      expect(g.exitTurn.n, 'enough exit frames to judge the curve').toBeGreaterThanOrEqual(3);
      expect(g.exitTurn.worst, 'X1: the exit turn follows the entry curve backwards').toBeLessThan(tol);
      expect(g.exitPitch.worst, 'X1: ...on both axes').toBeLessThan(tol);
      expect(g.entryTurn.worst, 'X6: the entry turn still follows its ease-out').toBeLessThan(tol);
      expect(g.exitTurnOnEntryCurve.worst, 'X1: ...and is not the entry curve itself').toBeGreaterThan(0.3);
      // The 2D restore comes when the transition ends, not on a timer from the call (which
      // cut the reversed curve's fast end).
      const restoredAt = exit.find((s) => s.set !== undefined && s.set !== 'start' && !/rotateX\(/.test(s.set))?.t ?? NaN;
      expect(restoredAt - exitStart, 'the plane is restored only once its turn has ended').toBeGreaterThanOrEqual(TURN_MS - 10);
      // X2: the layers fall on the same backwards curve.
      expect(g.exitLift.worst, 'X2: the layers fall on the entry curve backwards').toBeLessThan(tol);
      expect(g.entryLift.worst, 'X6: the layers still rise on the ease-out').toBeLessThan(tol);
      // X8: 2D is as it was.
      expect(after, 'X8: the plane and header plane styles are back to their pre-entry values').toEqual(before);
    });

    test(`EXIT-002 ${label}: after a long orbit the way back is the short way, with no jump`, { tag: ['@p1', '@scene'] }, async ({ page, editor }, info) => {
      const frame = await openSite(page, editor, site);
      await enter3d(page, editor);
      // About 100 x 8 px of drag: some 320 degrees of yaw, past 180 either way.
      const orbit = await startOrbit(page, 100);
      await orbit.release();
      await settleTransitions(editor);
      await page.waitForTimeout(REST_MS);
      const inline = await frame.evaluate(() => document.querySelector<HTMLElement>('[data-content-root]')!.style.transform);
      await addProbe(frame, 'rebase', (await pivots(page, frame)).scene);
      const exit = await pressEscapeAndRecord(page, frame);
      await removeProbes(frame);
      // X3: the re-base to the short way is the same picture. Around the first write the
      // reversed curve has barely moved, so any jump there is the re-base's.
      const around = aroundFirstWrite(exit);
      await page.screenshot({ path: info.outputPath(`${site}-exit-002-after.png`) });
      // Frames only: the style markers in the record carry no angle (NaN compares false).
      const frames = exit.filter((s) => s.set === undefined);
      const start = frames[0].angle;
      // Axis-angle never exceeds 180; on the long way it would climb before falling.
      const rises = frames.slice(1).filter((s, i) => s.angle > frames[i].angle + 1).map((s) => s.t);
      const jump = around ? { node: step(around.before.node, around.after.node), probe: step(around.before.probe, around.after.probe) } : null;
      fs.writeFileSync(info.outputPath(`${site}-exit-002.json`), JSON.stringify({ site, inline, start, rises, jump, exit }, null, 2));
      expect(jump, 'frames on both sides of the re-base').not.toBeNull();
      expect(jump!.node, 'X3: no jump at the re-base (a deep node)').toBeLessThan(3);
      expect(jump!.probe, 'X3: no jump at the re-base (the pivot)').toBeLessThan(3);
      expect(/rotateY\((-?\d+(\.\d+)?)deg\)/.exec(inline) && Math.abs(parseFloat(/rotateY\((-?[\d.]+)deg\)/.exec(inline)![1])) > 180, 'the orbit went past 180 degrees').toBe(true);
      expect(rises, 'X3: the angle only falls on the way back (short way)').toEqual([]);
      expect(frames[frames.length - 1].angle, 'X3: flat at the end').toBeLessThan(0.5);
    });

    test(`EXIT-003 ${label}: with perspective on, the exit keeps its functions and its pivot, and leaves no perspective behind`, { tag: ['@p1', '@scene'] }, async ({ page, editor }, info) => {
      const frame = await openSite(page, editor, site);
      const before = await planeStyles(page, frame);
      await enter3d(page, editor);
      await page.locator('select').filter({ has: page.locator('option[value="perspective"]') }).selectOption('perspective');
      await expect.poll(() => frame.evaluate(() => document.querySelector<HTMLElement>('[data-content-root]')!.style.transform)).toContain('perspective(');
      await settleTransitions(editor);
      await page.waitForTimeout(REST_MS);
      // Past 180 degrees too, so the exit re-bases with perspective on.
      const orbit = await startOrbit(page, 100);
      await orbit.release();
      await settleTransitions(editor);
      await page.waitForTimeout(REST_MS);
      const turnedInline = await frame.evaluate(() => document.querySelector<HTMLElement>('[data-content-root]')!.style.transform);
      const centre = await canvasCentre(page);
      const pivot = (await pivots(page, frame)).scene;
      await addProbe(frame, 'exit-pivot', pivot);
      const at3d = await probeAt(frame, 'exit-pivot');
      await recordTurn(frame);
      await page.keyboard.press('Escape');
      await expect.poll(() => frame.evaluate(() => document.querySelector<HTMLElement>('[data-content-root]')!.style.transform)).toContain('rotateX(0deg)');
      const target = await frame.evaluate(() => document.querySelector<HTMLElement>('[data-content-root]')!.style.transform);
      const path = await sampleProbe(page, frame, 'exit-pivot', 500);
      await page.waitForTimeout(500);
      const exit = await readTurn(frame);
      await removeProbes(frame);
      await editor.settled();
      const after = await planeStyles(page, frame);
      const writes = exit.filter((s) => s.set !== undefined && s.set !== 'start').map((s) => s.set!);
      fs.writeFileSync(info.outputPath(`${site}-exit-003.json`), JSON.stringify({ site, centre, pivot, turnedInline, target, writes, drift: drift(path, at3d), before, after, exit }, null, 2));
      expect(Math.abs(parseFloat(/rotateY\((-?[\d.]+)deg\)/.exec(turnedInline)?.[1] ?? '0')), 'the orbit went past 180 degrees with perspective on').toBeGreaterThan(180);
      expect(writes.slice(0, -1).every((w) => w.startsWith('perspective(')), 'X4: every write until the final restore keeps the perspective').toBe(true);
      expect(target, 'X4: the exit target keeps the perspective function, so each rotation interpolates').toMatch(/^perspective\(\d+(\.\d+)?px\) rotateX\(0deg\) rotateY\(0deg\)/);
      expect(drift(path, at3d), 'X4/X5: the pivot stays put through the exit').toBeLessThan(DRIFT_PX);
      expect(after.scene.transform, 'X4/X8: no perspective is left after the exit').toBe(before.scene.transform);
    });

    test(`EXIT-005 ${label}: leaving from the Front view restores 2D, orthographic and with perspective`, { tag: ['@p1', '@scene'] }, async ({ page, editor }, info) => {
      const frame = await openSite(page, editor, site);
      const before = await planeStyles(page, frame);
      const results: Record<string, unknown> = {};
      for (const perspective of [false, true]) {
        await enter3d(page, editor);
        await page.locator('[data-scene-axis-view="front"]').click();
        await settleTransitions(editor);
        if (perspective) {
          await page.getByRole('button', { name: 'Toggle perspective' }).click();
          await expect.poll(() => frame.evaluate(() => document.querySelector<HTMLElement>('[data-content-root]')!.style.transform)).toContain('perspective(');
          await settleTransitions(editor);
        }
        await page.waitForTimeout(REST_MS);
        await exit3d(page, editor);
        await page.waitForTimeout(REST_MS);
        const after = await planeStyles(page, frame);
        results[perspective ? 'perspective' : 'orthographic'] = after;
        expect(after, `the plane and header plane are back to 2D after leaving Front (${perspective ? 'perspective' : 'orthographic'})`).toEqual(before);
      }
      fs.writeFileSync(info.outputPath(`${site}-exit-005.json`), JSON.stringify({ site, before, results }, null, 2));
    });

    test(`EXIT-004 ${label}: with reduced motion both ways are instant`, { tag: ['@p1', '@scene'] }, async ({ page, editor }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      const frame = await openSite(page, editor, site);
      const entry = await clickIsometricAndRecord(page, frame, 600);
      await expect(contentRoot(editor)).toHaveAttribute('data-scene-inspection', 'isometric');
      const exit = await pressEscapeAndRecord(page, frame, 600);
      await expect(contentRoot(editor)).not.toHaveAttribute('data-scene-inspection');
      // Frames only (style markers carry no angle). Instant means no frame ever shows a
      // turn in between: every frame is flat or fully turned. (The exit can land before
      // the first recorded frame, so the number of steps is not the measure.)
      const frames = (rec: TurnSample[]) => rec.filter((s) => s.set === undefined);
      const turned = frames(entry)[frames(entry).length - 1].angle;
      const between = (rec: TurnSample[]) => frames(rec).filter((s) => s.angle > 0.5 && s.angle < turned - 0.5).map((s) => Math.round(s.angle));
      expect(turned, 'the entry did turn').toBeGreaterThan(30);
      expect(frames(exit)[frames(exit).length - 1].angle, 'the exit did flatten').toBeLessThan(0.5);
      expect(between(entry), 'X7: no entry frame is half-turned').toEqual([]);
      expect(between(exit), 'X7: no exit frame is half-turned').toEqual([]);
    });
  });
}
