import { resolve } from "node:path";

export function resolveAppIconPath(appPath: string): string {
  return resolve(appPath, "build", "icon.ico");
}

interface ResizableTrayImage {
  resize(size: { width: number; height: number }): { toPNG(): Buffer };
}

interface TrayImageTarget {
  addRepresentation(representation: { width: number; height: number; buffer: Buffer }): void;
  isEmpty(): boolean;
}

export function addTrayIconRepresentations(source: ResizableTrayImage, target: TrayImageTarget): void {
  for (const size of [16, 20, 24, 32]) {
    target.addRepresentation({
      width: size,
      height: size,
      buffer: source.resize({ width: size, height: size }).toPNG(),
    });
  }
  if (target.isEmpty()) throw new Error("The Voxly tray icon could not be loaded.");
}
