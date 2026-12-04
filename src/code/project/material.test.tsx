import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MATERIAL_COMPONENT } from './default-code-components/Material';
import { parseComponentControlsMeta } from '../components/controls-parser';
import { compileCodeComponent } from '@/canvas/code-component-runtime';
import { checkFile } from '../oracle/check-file';
import { normalizeMaterial, MATERIAL_DEFAULTS } from '../../../packages/revyme-runtime-scene/src/material-config';
import { RevymeMaterial } from '../../../packages/revyme-runtime-scene/src/material';
import { needsWorkspaceRuntime } from '@/shared/workspace-runtime';
import { buildAutoImports } from '@/shared/import-detection.mjs';

describe('Material authoring and export contract', () => {
  it('exposes editable settings and compiles in the real component runtime', () => {
    const controls = parseComponentControlsMeta(MATERIAL_COMPONENT)!;
    expect(controls.label).toBe('Material');
    for (const [key, value] of Object.entries(MATERIAL_DEFAULTS)) expect(controls.controls[key].default).toEqual(value);
    expect(compileCodeComponent(MATERIAL_COMPONENT, 'Material')).not.toBeNull();
    expect(checkFile(MATERIAL_COMPONENT, { kind: 'code-component' })).toEqual([]);
  });
  it('keeps the source photo accessible before hydration and consumes all shader props', () => {
    const html = renderToStaticMarkup(<RevymeMaterial data-id="photo" image="/photo.jpg" alt="A mountain" {...MATERIAL_DEFAULTS} static playing={false} />);
    expect(html).toContain('alt="A mountain"');
    expect(html).toContain('data-id="photo"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toMatch(/\s(?:static|playing|scanlines|intensity|preset)=/);
  });
  it('clamps hostile runtime input and restores defaults for missing settings', () => {
    expect(normalizeMaterial({ intensity: NaN, grain: -1, speed: Infinity, dispersion: 500, tint: '' })).toMatchObject({ intensity: 1, grain: 0, speed: 1, dispersion: 1, tint: '#67e8f9' });
    expect(normalizeMaterial({ tint: 'rgba(255, 0, 0, 0.5)' }).tint).toBe('rgba(255, 0, 0, 0.5)');
    expect(normalizeMaterial({ intensity: undefined })).toEqual(MATERIAL_DEFAULTS);
    expect(normalizeMaterial({ intensity: 0 }).intensity).toBe(0);
  });
  it('keeps its import on edits and selects the exportable workspace runtime', () => {
    expect(buildAutoImports('return <RevymeMaterial />;').join('\n')).toContain('RevymeMaterial');
    expect(needsWorkspaceRuntime(MATERIAL_COMPONENT)).toBe(true);
  });
});
