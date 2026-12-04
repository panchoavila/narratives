import { describe, expect, it } from 'vitest';
import { parse } from '@babel/parser';
import { checkMaterials } from './checks/material';
import type { OracleViolation } from './checks/shared';

function check(props: string) {
  const ast = parse(`import Surface from '@/components/Material'; const x=<Surface ${props}/>;`, { sourceType: 'module', plugins: ['jsx'] });
  const errors: OracleViolation[] = []; checkMaterials(ast, errors); return errors;
}
describe('Material oracle', () => {
  it('rejects uneditable preset names, out of range settings, string booleans and invalid colors', () => {
    for (const value of ['preset="unknown"', 'scanlines={2}', 'speed={-1}', 'playing="false"', 'imageFit="stretch"', 'tint={34}']) expect(check(value)).toHaveLength(1);
  });
  it('checks responsive overrides too', () => {
    expect(check('responsive={[{scope:{query:"(max-width: 600px)"},intensity:2}]}')).toHaveLength(1);
  });
  it('accepts literal settings and CMS-bound photos', () => {
    expect(check('preset="hologram" intensity={0.7} tint="#67e8f9" image={item.photo} playing={false}')).toEqual([]);
  });
});
