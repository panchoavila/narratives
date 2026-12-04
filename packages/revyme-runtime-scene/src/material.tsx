'use client';
import { useEffect, useMemo, useRef, type HTMLAttributes } from 'react';
import { normalizeMaterial, type MaterialSettings } from './material-config';
import { createMaterialRenderer } from './material-renderer';

export interface MaterialProps extends HTMLAttributes<HTMLDivElement>, Partial<MaterialSettings> {
  image?: string;
  alt?: string;
  imageFit?: 'cover' | 'contain' | 'fill';
  playing?: boolean;
  static?: boolean;
}

/** The semantic photo survives unavailable GPU, CORS failure and context loss. */
export function RevymeMaterial({
  image = '', alt = '', imageFit = 'cover', playing = true, static: isStatic = false,
  preset, intensity, tint, colorize, scanlines, lineDensity, dispersion, distortion, grain,
  iridescence, speed, interactive, style, ...props
}: MaterialProps) {
  const root = useRef<HTMLDivElement>(null), photo = useRef<HTMLImageElement>(null), canvas = useRef<HTMLCanvasElement>(null);
  const settings = useMemo(() => normalizeMaterial({ preset, intensity, tint, colorize, scanlines, lineDensity, dispersion, distortion, grain, iridescence, speed, interactive }),
    [preset, intensity, tint, colorize, scanlines, lineDensity, dispersion, distortion, grain, iridescence, speed, interactive]);
  const options = useRef({ settings, imageFit, playing, isStatic });
  const refresh = useRef<(() => void) | null>(null);
  useEffect(() => { options.current = { settings, imageFit, playing, isStatic }; refresh.current?.(); }, [settings, imageFit, playing, isStatic]);

  useEffect(() => {
    const host = root.current, original = photo.current, target = canvas.current;
    if (!host || !original || !target) return;
    const doc = host.ownerDocument, win = doc.defaultView;
    if (!win) return;
    let renderer: ReturnType<typeof createMaterialRenderer> | null = null;
    let disposed = false, loaded = false, frame = 0, previous = 0, elapsed = 0;
    let visible = typeof IntersectionObserver === 'undefined';
    let width = host.clientWidth, height = host.clientHeight;
    let pointer: [number, number] = [0, 0];
    const motion = win.matchMedia('(prefers-reduced-motion: reduce)');
    const source = new win.Image();
    const stop = () => { win.cancelAnimationFrame(frame); frame = 0; previous = 0; };
    const state = (value: string, enhanced = false) => {
      target.style.opacity = enhanced ? '1' : '0'; original.style.opacity = enhanced ? '0' : '1';
      if (host.dataset.materialState !== value) {
        host.dataset.materialState = value;
        host.dispatchEvent(new win.CustomEvent('narratives:material', { bubbles: true, detail: { state: value } }));
      }
    };
    const fail = () => { stop(); renderer?.dispose(); renderer = null; state('fallback'); };
    function draw(now: number) {
      frame = 0;
      if (disposed || !renderer || !loaded || !visible || doc.hidden || width <= 0 || height <= 0) return;
      const o = options.current, frozen = o.isStatic || motion.matches;
      if (o.settings.intensity === 0) { stop(); state('original'); return; }
      const animate = !frozen && o.playing && o.settings.speed > 0;
      if (animate && previous) elapsed += Math.min((now - previous) / 1000, .1) * o.settings.speed;
      previous = animate ? now : 0;
      try {
        renderer.render(width, height, win!.devicePixelRatio, o.settings, o.imageFit, frozen ? 0 : elapsed,
          frozen || !o.settings.interactive ? [0, 0] : pointer);
        state(frozen || !animate ? 'static' : 'playing', true);
        if (animate) frame = win!.requestAnimationFrame(draw);
      } catch { fail(); }
    }
    function schedule() {
      stop();
      if (!disposed && visible && !doc.hidden) frame = win!.requestAnimationFrame(draw);
    }
    function initialize() {
      if (disposed || !loaded) return;
      renderer?.dispose(); renderer = null;
      try { renderer = createMaterialRenderer(target!); renderer.upload(source); update(); }
      catch { fail(); }
    }
    function update() {
      if (renderer) {
        // Resolve the same CSS colors/tokens as the editor's shared color control, once per edit.
        const probe = doc.createElement('span'); probe.style.color = options.current.settings.tint;
        probe.style.display = 'none'; host!.appendChild(probe);
        renderer.setTint(probe.style.color ? win!.getComputedStyle(probe).color : '#67e8f9'); probe.remove();
      }
      schedule();
    }
    const lost = (event: Event) => { event.preventDefault(); fail(); };
    const restored = () => initialize();
    const onPointer = (event: PointerEvent) => {
      const o = options.current;
      if (!o.settings.interactive || o.isStatic || motion.matches) return;
      const rect = host.getBoundingClientRect();
      pointer = [Math.max(-1, Math.min(1, (event.clientX - rect.left) / rect.width * 2 - 1)), Math.max(-1, Math.min(1, (event.clientY - rect.top) / rect.height * 2 - 1))];
      // An active loop already sees the pointer; avoid resetting its clock at every event.
      if (!frame) schedule();
    };
    const leave = () => { pointer = [0, 0]; if (!frame) schedule(); };
    const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
      width = host.clientWidth; height = host.clientHeight; schedule();
    }) : null;
    const observer = typeof IntersectionObserver === 'function' ? new IntersectionObserver(entries => {
      visible = entries[0]?.isIntersecting ?? false; schedule();
    }) : null;
    refresh.current = update;
    state(image ? 'loading' : 'empty');
    target.addEventListener('webglcontextlost', lost); target.addEventListener('webglcontextrestored', restored);
    host.addEventListener('pointermove', onPointer); host.addEventListener('pointerleave', leave);
    motion.addEventListener('change', schedule); doc.addEventListener('visibilitychange', schedule);
    resize?.observe(host); observer?.observe(host);
    source.onload = () => { loaded = true; initialize(); };
    source.onerror = fail;
    source.crossOrigin = 'anonymous';
    if (image) source.src = image;
    return () => {
      disposed = true; stop(); refresh.current = null;
      source.onload = null; source.onerror = null;
      resize?.disconnect(); observer?.disconnect();
      motion.removeEventListener('change', schedule); doc.removeEventListener('visibilitychange', schedule);
      host.removeEventListener('pointermove', onPointer); host.removeEventListener('pointerleave', leave);
      target.removeEventListener('webglcontextlost', lost); target.removeEventListener('webglcontextrestored', restored);
      renderer?.dispose(); state('disposed');
    };
  }, [image]);

  return <div {...props} ref={root} data-revyme-material={settings.preset} style={{ position: 'relative', overflow: 'hidden', ...style }}>
    <img ref={photo} src={image || undefined} alt={alt} style={{ display: 'block', width: '100%', height: '100%', objectFit: imageFit }} />
    <canvas ref={canvas} aria-hidden="true" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', opacity: 0, pointerEvents: 'none' }} />
  </div>;
}
