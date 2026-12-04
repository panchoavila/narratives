import { type HTMLAttributes } from 'react';
import { type MaterialSettings } from './material-config';
export interface MaterialProps extends HTMLAttributes<HTMLDivElement>, Partial<MaterialSettings> {
    image?: string;
    alt?: string;
    imageFit?: 'cover' | 'contain' | 'fill';
    playing?: boolean;
    static?: boolean;
}
/** The semantic photo survives unavailable GPU, CORS failure and context loss. */
export declare function RevymeMaterial({ image, alt, imageFit, playing, static: isStatic, preset, intensity, tint, colorize, scanlines, lineDensity, dispersion, distortion, grain, iridescence, speed, interactive, style, ...props }: MaterialProps): import("react/jsx-runtime").JSX.Element;
