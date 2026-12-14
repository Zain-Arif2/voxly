export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WorkArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function clampWindowBounds(
  bounds: WindowBounds,
  workArea: WorkArea,
  minWidth: number,
  minHeight: number,
): WindowBounds {
  if (
    ![bounds.x, bounds.y, bounds.width, bounds.height, workArea.x, workArea.y, workArea.width, workArea.height]
      .every(Number.isFinite) ||
    bounds.width <= 0 ||
    bounds.height <= 0 ||
    workArea.width <= 0 ||
    workArea.height <= 0
  ) {
    throw new Error("Window bounds and display work area must have positive finite dimensions.");
  }

  const width = Math.min(workArea.width, Math.max(Math.min(minWidth, workArea.width), bounds.width));
  const height = Math.min(workArea.height, Math.max(Math.min(minHeight, workArea.height), bounds.height));
  return {
    x: Math.min(Math.max(bounds.x, workArea.x), workArea.x + workArea.width - width),
    y: Math.min(Math.max(bounds.y, workArea.y), workArea.y + workArea.height - height),
    width,
    height,
  };
}
