export interface Stage {
  draw(
    time: number,
    options: { view: string; original: boolean; playing: boolean; effects: boolean },
  ): void;
  rotate(x: number, y: number): void;
  zoom(factor: number): void;
  reset(): void;
  dispose(): void;
}
export function createStage(
  canvas: HTMLCanvasElement,
  signal: AbortSignal,
  events: { redraw(): void; progress(fraction: number): void; failed(): void },
): Promise<Stage>;
