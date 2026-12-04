/** Material recipes are data. New presets share the same editable surface controls. */
export declare const MATERIAL_PRESETS: {
    readonly hologram: {
        readonly label: "Hologram";
    };
};
export type MaterialPreset = keyof typeof MATERIAL_PRESETS;
export declare const MATERIAL_DEFAULTS: {
    preset: MaterialPreset;
    intensity: number;
    tint: string;
    colorize: number;
    scanlines: number;
    lineDensity: number;
    dispersion: number;
    distortion: number;
    grain: number;
    iridescence: number;
    speed: number;
    interactive: boolean;
};
export declare const MATERIAL_RANGES: {
    readonly intensity: readonly [0, 1];
    readonly colorize: readonly [0, 1];
    readonly scanlines: readonly [0, 1];
    readonly lineDensity: readonly [10, 300];
    readonly dispersion: readonly [0, 1];
    readonly distortion: readonly [0, 1];
    readonly grain: readonly [0, 1];
    readonly iridescence: readonly [0, 1];
    readonly speed: readonly [0, 3];
};
export type MaterialSettings = typeof MATERIAL_DEFAULTS;
export declare function normalizeMaterial(input?: Partial<MaterialSettings>): MaterialSettings;
