/** One upright projection shared by the live canvas and its viewport headers.
 * Y has no screen-X component: page edges remain vertical. Camera pan/zoom
 * stays on the existing parent, outside this projection. */
import { trace } from '@/shared/debug-trace';

export const SCENE_PITCH = -35.264389682754654;
export const SCENE_YAW = -45;
export const SCENE_TRANSITION_MS = 320;
export const SCENE_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)';
/** The entry's curve played backwards, so leaving 3D retraces entering: slow out of
 *  3D, fast into the flat page. A cubic-bezier reversed in time is
 *  cubic-bezier(1 - x2, 1 - y2, 1 - x1, 1 - y1). */
export const SCENE_EASING_REVERSE = 'cubic-bezier(0.64, 0, 0.78, 0)';
export interface SceneOrigin { x: number; y: number }
export interface SceneOrientation { pitch: number; yaw: number; roll?: number }
export interface SceneViewportBounds { x: number; y: number; width: number; height: number }
export interface SceneProjectionOptions { enabled: boolean; origin?: SceneOrigin; instant?: boolean; orientation?: SceneOrientation; perspective?: boolean; distance?: number }

const properties = ['transform', 'transform-origin', 'transform-style', 'transition', 'backface-visibility'] as const;
interface PlaneState {
  original: Array<[string, string, string]>;
  timer?: number;
  resolve?: () => void;
  enabled: boolean;
  origin: SceneOrigin;
  signature?: string;
  settled: Promise<void>;
  /** The last turned projection: leaving 3D goes back from it the way it came. */
  turned?: { orientation: SceneOrientation; perspective: boolean; distance?: number };
}
const planes = new WeakMap<HTMLElement, PlaneState>();

export function projectScenePoint(x: number, y: number, z = 0, orientation: SceneOrientation = { pitch: SCENE_PITCH, yaw: SCENE_YAW }) {
  const pitch = orientation.pitch * Math.PI / 180, yaw = orientation.yaw * Math.PI / 180, roll = (orientation.roll ?? 0) * Math.PI / 180;
  const px = Math.cos(roll) * x - Math.sin(roll) * y;
  const py = Math.sin(roll) * x + Math.cos(roll) * y;
  const rx = Math.cos(yaw) * px + Math.sin(yaw) * z;
  const rz = -Math.sin(yaw) * px + Math.cos(yaw) * z;
  return { x: rx, y: Math.cos(pitch) * py - Math.sin(pitch) * rz, z: Math.sin(pitch) * py + Math.cos(pitch) * rz };
}

export function sceneTransform(options: SceneProjectionOptions): string {
  if (!options.enabled) return 'rotateX(0deg) rotateY(0deg)';
  const o = options.orientation ?? { pitch: SCENE_PITCH, yaw: SCENE_YAW };
  return `${options.perspective ? `perspective(${Math.max(600, options.distance ?? 1600)}px) ` : ''}rotateX(${o.pitch}deg) rotateY(${o.yaw}deg)${o.roll ? ` rotateZ(${o.roll}deg)` : ''}`;
}

/** An angle's equivalent in (-180, 180]. An angle already there is returned as is:
 *  the modulo arithmetic would move it by an ulp and look like a change. */
export function wrapSceneAngle(a: number): number {
  if (a > -180 && a <= 180) return a;
  const w = (((a + 180) % 360) + 360) % 360 - 180;
  return w === -180 ? 180 : w;
}

/** Flat, with the same transform functions as the turned projection, so each rotation
 *  interpolates back to 0 (not a matrix) and the perspective goes only once the plane
 *  is flat, when it no longer shows. */
function flatLike(turned: NonNullable<PlaneState['turned']>): string {
  return `${turned.perspective ? `perspective(${Math.max(600, turned.distance ?? 1600)}px) ` : ''}rotateX(0deg) rotateY(0deg)${turned.orientation.roll ? ' rotateZ(0deg)' : ''}`;
}

/** Animate an existing plane, preserving and restoring all its inline styles.
 *  Turning it flat again (leaving 3D) plays the entry backwards: the reversed curve,
 *  the same transform functions, and the shortest way back from any orbit. */
export function applySceneProjection(plane: HTMLElement, options: SceneProjectionOptions): Promise<void> {
  const win = plane.ownerDocument.defaultView!;
  let state = planes.get(plane);
  if (!state && !options.enabled) return Promise.resolve();
  const origin = options.origin ?? state?.origin ?? { x: 0, y: 0 };
  const leaving = !options.enabled && !!state?.enabled && !!state.turned;
  const target = leaving ? flatLike(state!.turned!) : sceneTransform(options);
  const signature = `${target}:${origin.x}:${origin.y}`;
  // The same target in the same direction is already on its way. Leaving from a turn
  // whose transform equals the flat one (Front view) is a different request: it must
  // still restore the plane.
  if (state?.signature === signature && state.enabled === options.enabled) return state.settled;
  if (!state) {
    state = { original: properties.map(key => [key, plane.style.getPropertyValue(key), plane.style.getPropertyPriority(key)]), enabled: false, origin, settled: Promise.resolve() };
    planes.set(plane, state);
    plane.style.transform = 'rotateX(0deg) rotateY(0deg)';
    plane.style.transformStyle = 'preserve-3d';
    plane.style.backfaceVisibility = 'visible';
    // Establish the 2D starting frame before changing the target rotation.
    plane.getBoundingClientRect();
  }
  if (state.timer !== undefined) win.clearTimeout(state.timer);
  state.resolve?.();
  if (leaving) {
    // An orbit can leave the plane at, say, yaw 300deg: CSS would spin 300deg back.
    // Re-base to the same picture within (-180, 180] without animating, then go back.
    const turned = state.turned!, o = turned.orientation;
    const wrapped: SceneOrientation = { pitch: wrapSceneAngle(o.pitch), yaw: wrapSceneAngle(o.yaw), ...(o.roll ? { roll: wrapSceneAngle(o.roll) } : {}) };
    if (wrapped.pitch !== o.pitch || wrapped.yaw !== o.yaw || (wrapped.roll ?? 0) !== (o.roll ?? 0)) {
      // Mid-flight (an axis view or a perspective toggle still turning), the turned pose
      // is not what shows: hold the plane where it is instead, as a matrix.
      const inFlight = typeof plane.getAnimations === 'function'
        && plane.getAnimations().some(a => (a as CSSTransition).transitionProperty === 'transform' && a.playState === 'running');
      const now = inFlight ? win.getComputedStyle(plane).transform : '';
      plane.style.transition = 'none';
      plane.style.transform = inFlight && now && now !== 'none'
        ? now
        : sceneTransform({ enabled: true, orientation: wrapped, perspective: turned.perspective, distance: turned.distance });
      plane.getBoundingClientRect();
      trace.action('scene-projection:rebased', { from: o, to: wrapped, inFlight });
    }
  } else if (options.enabled) {
    state.turned = { orientation: options.orientation ?? { pitch: SCENE_PITCH, yaw: SCENE_YAW }, perspective: !!options.perspective, distance: options.distance };
  }
  state.origin = origin;
  state.enabled = options.enabled;
  state.signature = signature;
  const ms = options.instant || win.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 0 : SCENE_TRANSITION_MS;
  const easing = leaving ? SCENE_EASING_REVERSE : SCENE_EASING;
  plane.style.transformOrigin = `${origin.x}px ${origin.y}px`;
  plane.style.transition = `transform ${ms}ms ${easing}`;
  plane.style.transform = target;
  // Start the transition now, and settle when it really ends. A fixed timer from
  // the call fired while a late-starting turn was still running: the 2D restore
  // then cut its end, which the reversed curve makes the fastest, visible part.
  void win.getComputedStyle(plane).transform;
  const running = ms && typeof plane.getAnimations === 'function'
    ? plane.getAnimations().filter(a => (a as CSSTransition).transitionProperty === 'transform')
    : [];
  trace.action('scene-projection:transition', { enabled: options.enabled, origin, duration: ms, easing, running: running.length });
  const current = state;
  current.settled = new Promise(resolve => {
    current.resolve = resolve;
    let done = false;
    const finish = () => {
      if (done || current.resolve !== resolve) return;
      done = true;
      if (current.timer !== undefined) win.clearTimeout(current.timer);
      current.timer = undefined;
      current.resolve = undefined;
      if (!current.enabled) {
        for (const [key, value, priority] of current.original) {
          if (value) plane.style.setProperty(key, value, priority); else plane.style.removeProperty(key);
        }
        planes.delete(plane);
      }
      resolve();
    };
    if (!ms) { finish(); return; }
    // The animation's end; the timer is only a net for a transition that never ran.
    current.timer = win.setTimeout(finish, ms + 500);
    if (running.length) Promise.all(running.map(a => a.finished)).then(finish, () => {});
    else current.timer = win.setTimeout(finish, ms);
  });
  return current.settled;
}
