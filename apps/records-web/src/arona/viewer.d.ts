export type Generation = 1 | 2 | 3;
export type Motion = { readonly id: string; readonly name: string; readonly focus: number };
export type View =
  | ""
  | "full"
  | "waist"
  | "head"
  | "inspect"
  | "rear"
  | "temple"
  | "skirt"
  | "knees"
  | "shoes"
  | `${"L" | "R"}-${"palm" | "back" | "tips"}`
  | "whole"
  | "hold"
  | "stock"
  | "canopy"
  | "tip"
  | "whale";
export interface Settings {
  readonly playing: boolean;
  readonly speed: number;
  readonly motion: string;
  readonly background: number;
  readonly auto: boolean;
  readonly view: View;
  readonly expression: string;
  readonly halo: string;
  readonly quality: "auto" | "fine" | "low";
  readonly finish: "cel" | "studio";
  readonly weave: number;
}

type Label = { readonly id: string; readonly name: string };
export const expressions: readonly (Label & { readonly halo: string })[];
export const haloStyles: readonly Label[];
export const reactions: readonly (Label & { readonly halo: string })[];

export interface Viewer {
  open(generation: Generation, detailed: boolean, signal: AbortSignal): Promise<readonly Motion[]>;
  configure(settings: Settings): void;
  seek(fraction: number): void;
  zoom(factor: number): void;
  frame(view: View): void;
  reset(): void;
  angle(yaw: number): void;
  snapshot(): Promise<Blob>;
  dispose(): void;
}

export function createViewer(
  canvas: HTMLCanvasElement,
  events: {
    download(fraction: number): void;
    progress(time: number, duration: number): void;
    manual(): void;
    freeView(): void;
    failed(): void;
    textureFailed(): void;
  },
): Viewer;
