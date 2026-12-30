export type ModelId = 1 | 2 | 3 | "plana" | "abe";
export type Motion = { readonly id: string; readonly name: string; readonly focus: number };
export type View =
  | ""
  | "full"
  | "waist"
  | "head"
  | "collar"
  | "hem"
  | "oxfords"
  | "inspect"
  | "rear"
  | "temple"
  | "eyes"
  | "band"
  | "skirt"
  | "knees"
  | "shoes"
  | `${"L" | "R"}-${"palm" | "back" | "tips"}`
  | "whole"
  | "hold"
  | "stock"
  | "canopy"
  | "tip"
  | "whale"
  | "mark";
export interface Settings {
  readonly playing: boolean;
  readonly speed: number;
  readonly motion: string;
  readonly background: number;
  readonly auto: boolean;
  readonly view: View;
  readonly expression: string;
  readonly halo: string;
  readonly tie: number;
  readonly pins: boolean;
  readonly lighting: "studio" | "light" | "rim";
  readonly face: Readonly<Record<string, number>>;
  readonly quality: "auto" | "fine" | "low";
  readonly finish: "cel" | "studio";
  readonly weave: number;
}

type Label = { readonly id: string; readonly name: string };
export interface Repertoire {
  readonly motions: readonly Motion[];
  readonly expressions: readonly Label[];
  readonly halos: readonly Label[];
  readonly shapes?: readonly Label[];
  readonly presets?: Readonly<Record<string, Readonly<Record<string, number>>>>;
}

export interface Viewer {
  open(model: ModelId, detailed: boolean, signal: AbortSignal): Promise<Repertoire>;
  configure(settings: Settings): void;
  suspend(value: boolean): void;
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
