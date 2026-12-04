import { MATERIAL_DEFAULTS, MATERIAL_PRESETS, MATERIAL_RANGES } from '../../../../packages/revyme-runtime-scene/src/material-config';

const labels = {
  intensity: 'Intensity', colorize: 'Colorize', scanlines: 'Scanlines', lineDensity: 'Line density',
  dispersion: 'Color dispersion', distortion: 'Distortion', grain: 'Grain', iridescence: 'Iridescence', speed: 'Speed',
};
const controls = {
  image: { type: 'upload', label: 'Image', accept: 'image/*', default: '' },
  alt: { type: 'text', label: 'Alternative text', default: '' },
  imageFit: { type: 'select', label: 'Fit', default: 'cover', options: [{ value: 'cover', label: 'Cover' }, { value: 'contain', label: 'Contain' }, { value: 'fill', label: 'Stretch' }] },
  preset: { type: 'select', label: 'Preset', default: MATERIAL_DEFAULTS.preset, options: Object.entries(MATERIAL_PRESETS).map(([value, preset]) => ({ value, label: preset.label })) },
  tint: { type: 'color', label: 'Tint', default: MATERIAL_DEFAULTS.tint },
  ...Object.fromEntries(Object.entries(MATERIAL_RANGES).map(([key, [min, max]]) => [key, {
    type: 'number', label: labels[key as keyof typeof labels], default: MATERIAL_DEFAULTS[key as keyof typeof MATERIAL_RANGES], min, max, step: key === 'lineDensity' ? 1 : .01,
  }])),
  interactive: { type: 'toggle', label: 'Follow pointer', default: true },
  playing: { type: 'toggle', label: 'Animate material', default: true },
};

export const MATERIAL_COMPONENT = `'use client';
/** @label "Material" */
/** @defaultWidth 400 */
/** @defaultHeight 400 */
/** @canvasStyleOwner component */
/** @controls ${JSON.stringify(controls, null, 2)} */
import { RevymeMaterial, withResponsiveProps, useStaticCanvas } from '@revyme/runtime';
type MaterialProps = import('@revyme/runtime').MaterialProps;
function Material(props: MaterialProps) {
  const isStatic = useStaticCanvas();
  return <RevymeMaterial {...props} static={isStatic} />;
}
export default withResponsiveProps(Material);
`;
