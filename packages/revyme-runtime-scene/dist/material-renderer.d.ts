import type { MaterialSettings } from './material-config';
/** An image surface, not a scene/mesh material: no DOM capture or private editor dependency. */
export declare function createMaterialRenderer(canvas: HTMLCanvasElement): {
    setTint(color: string): void;
    upload(image: HTMLImageElement): void;
    render(width: number, height: number, dpr: number, config: MaterialSettings, fit: string, time: number, pointer: readonly [number, number]): void;
    dispose: () => void;
};
