/** Material recipes are data. New presets share the same editable surface controls. */
export const MATERIAL_PRESETS = { hologram: { label: 'Hologram' } } as const;
export type MaterialPreset = keyof typeof MATERIAL_PRESETS;

export const MATERIAL_DEFAULTS = {
  preset: 'hologram' as MaterialPreset,
  intensity: 1, tint: '#67e8f9', colorize: 0.8, scanlines: 0.35, lineDensity: 130,
  dispersion: 0.5, distortion: 0.2, grain: 0.15, iridescence: 0.3,
  speed: 1, interactive: true,
};
export const MATERIAL_RANGES = {
  intensity: [0, 1], colorize: [0, 1], scanlines: [0, 1], lineDensity: [10, 300],
  dispersion: [0, 1], distortion: [0, 1], grain: [0, 1], iridescence: [0, 1], speed: [0, 3],
} as const;
export type MaterialSettings = typeof MATERIAL_DEFAULTS;

export function normalizeMaterial(input: Partial<MaterialSettings> = {}): MaterialSettings {
  const result = { ...MATERIAL_DEFAULTS, ...input };
  for (const key of Object.keys(MATERIAL_RANGES) as (keyof typeof MATERIAL_RANGES)[]) {
    const value = input[key], [min, max] = MATERIAL_RANGES[key];
    result[key] = typeof value === 'number' && Number.isFinite(value)
      ? Math.max(min, Math.min(max, value)) : MATERIAL_DEFAULTS[key];
  }
  result.preset = Object.prototype.hasOwnProperty.call(MATERIAL_PRESETS, input.preset ?? '') ? input.preset! : 'hologram';
  result.tint = typeof input.tint === 'string' && input.tint.trim() ? input.tint : MATERIAL_DEFAULTS.tint;
  result.interactive = typeof input.interactive === 'boolean' ? input.interactive : MATERIAL_DEFAULTS.interactive;
  return result;
}
