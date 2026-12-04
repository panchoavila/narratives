# Material

Insert **Effects → Material**, choose a photo, then adjust its material in the component controls.
The first preset is **Hologram**. Its scanlines, chromatic dispersion, grain, tint and iridescence
are individually editable. Intensity blends the treatment with the original photo; zero shows
the original. These settings stay in JSX and use the existing component prop, responsive,
variant and undo/redo pipelines.

```tsx
import Material from '@/components/Material';

<Material
  data-id="portrait"
  image="/images/portrait.jpg"
  alt="Portrait of the author"
  preset="hologram"
  intensity={1}
  tint="#67e8f9"
  scanlines={0.35}
  dispersion={0.5}
  iridescence={0.3}
  playing={true}
  style={{ width: '400px', height: '400px' }}
/>
```

The built-in wrapper installs on insertion and delegates to `RevymeMaterial` in
`@revyme/runtime`. Export includes the workspace runtime automatically.

| Control | Meaning |
| --- | --- |
| Fit | Cover, contain or stretch the image within the component |
| Intensity | Blend from the original photo to the material (0–1) |
| Tint / Colorize | Color and strength of the luminance tint; accepts the shared color picker's CSS colors |
| Scanlines / Line density | Contrast and number of horizontal scanning lines |
| Color dispersion | Offset of red/blue samples, with optional pointer response |
| Distortion | Horizontal displacement of the image samples |
| Grain | Fine luminance noise |
| Iridescence | Spectral color variation across the image |
| Animate material / Speed | Playback and speed of the material's internal clock; independent of element Motion animations |
| Follow pointer | Pointer-driven color dispersion and spectral shift; no layout or transform changes |

The editor paints a deterministic still of the material. Preview and exported sites animate
when visible. Reduced motion also paints a still and disables pointer response; pause and
speed zero stop the clock while preserving the material. The renderer does not continuously
draw when static, hidden, offscreen or at intensity zero. Drawing buffers and image textures
are capped at four million pixels and the device's limits. Prop changes reuse the renderer;
the image is uploaded only when it changes or the context is restored.

This first version is an **image surface material**, rendered with WebGL2. It is not a material
slot for arbitrary Three.js meshes, a volumetric hologram, or a DOM-to-texture capture. Those
are separate extensions. The preset registry and shared configuration are in
`packages/revyme-runtime-scene/src/material-config.ts`; material behavior lives in the runtime,
not in a site's opaque code component.

The original semantic image remains in the document. A cross-origin photo must allow CORS for
texture upload; when it does not, the ordinary image remains visible. GPU initialization failure
and context loss also restore the photo. Context restoration recreates the GPU resources.
With JavaScript disabled, the initial HTML is the original image.

Diagnostics: the root carries `data-material-state` (`empty`, `loading`, `static`, `playing`,
`original`, `fallback`, `disposed`) and emits `narratives:material` on state changes. No diagnostic
events are emitted per frame. The oracle checks known literal presets, numeric ranges, boolean
controls and responsive overrides without rejecting CMS image expressions.

Verification is covered by `src/code/project/material.test.tsx`, `src/code/oracle/material.test.ts`
and `e2e/specs/08-components/material.spec.ts`: real editor controls, one-step undo/redo, reopen,
preview, runtime export, mobile sizing, reduced motion, GPU failure and context loss/restoration.
