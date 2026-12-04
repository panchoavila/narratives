import * as t from '@babel/types';
import { traverse, jsxTagName } from './shared';
import type { OracleViolation } from './shared';
import { MATERIAL_PRESETS, MATERIAL_RANGES } from '../../../../packages/revyme-runtime-scene/src/material-config';

/** Validate known literals; CMS bindings and responsive expressions retain the existing dialect. */
export function checkMaterials(ast: t.File, violations: OracleViolation[]) {
  const names = new Set<string>();
  for (const node of ast.program.body) {
    if (!t.isImportDeclaration(node)) continue;
    for (const spec of node.specifiers) {
      if ((node.source.value === '@/components/Material' && t.isImportDefaultSpecifier(spec)) ||
        (node.source.value === '@revyme/runtime' && t.isImportSpecifier(spec) && t.isIdentifier(spec.imported, { name: 'RevymeMaterial' }))) names.add(spec.local.name);
    }
  }
  const validate = (key: string, value: t.Node | null, line?: number) => {
    let literal: unknown;
    if (t.isStringLiteral(value) || t.isNumericLiteral(value) || t.isBooleanLiteral(value)) literal = value.value;
    else if (t.isUnaryExpression(value, { operator: '-' }) && t.isNumericLiteral(value.argument)) literal = -value.argument.value;
    else return;
    const range = MATERIAL_RANGES[key as keyof typeof MATERIAL_RANGES];
    let valid = true;
    if (range) valid = typeof literal === 'number' && Number.isFinite(literal) && literal >= range[0] && literal <= range[1];
    else if (key === 'preset') valid = typeof literal === 'string' && Object.prototype.hasOwnProperty.call(MATERIAL_PRESETS, literal);
    else if (key === 'imageFit') valid = ['cover', 'contain', 'fill'].includes(literal as string);
    else if (key === 'playing' || key === 'interactive') valid = typeof literal === 'boolean';
    else if (key === 'tint') valid = typeof literal === 'string';
    if (!valid) violations.push({ code: 'MATERIAL_CONFIG_INVALID', tier: 2, line,
      message: `Material ${key}=${JSON.stringify(literal)} cannot round-trip: ${range ? `use a number from ${range[0]} to ${range[1]}` : key === 'preset' ? `choose ${Object.keys(MATERIAL_PRESETS).join(', ')}` : key === 'tint' ? 'use a CSS color string' : `use a supported ${key} value`}.` });
  };
  traverse(ast, {
    JSXOpeningElement(path) {
      if (!names.has(jsxTagName(path.node.name))) return;
      for (const attr of path.node.attributes) {
        if (!t.isJSXAttribute(attr) || !t.isJSXIdentifier(attr.name)) continue;
        const value = t.isJSXExpressionContainer(attr.value) ? attr.value.expression : attr.value ?? t.booleanLiteral(true);
        validate(attr.name.name, value, attr.loc?.start.line);
        if (attr.name.name === 'responsive' && t.isArrayExpression(value)) {
          for (const entry of value.elements) if (t.isObjectExpression(entry)) {
            for (const prop of entry.properties) if (t.isObjectProperty(prop) && !prop.computed) {
              const key = t.isIdentifier(prop.key) ? prop.key.name : t.isStringLiteral(prop.key) ? prop.key.value : '';
              validate(key, prop.value, prop.loc?.start.line);
            }
          }
        }
      }
    },
  });
}
