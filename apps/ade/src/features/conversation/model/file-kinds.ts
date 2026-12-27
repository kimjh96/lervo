// What a file is, as a card takes it and its chip says it: an image or a path, and its size. Only
// parts that load after the first screen need this.
import { baseName } from "./files";

/** Extensions of files attached as images: formats the webview draws and so can prepare. */
const IMAGE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "heic",
  "heif",
  "bmp",
  "tif",
  "tiff",
]);

/** A file name's extension in lowercase, without the dot; empty when it has none. */
export function extension(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot <= 0 || dot === name.length - 1 ? "" : name.slice(dot + 1).toLowerCase();
}

/** Whether a path names an image the card prepares and sends as an image, not as a path. */
export function isImagePath(path: string): boolean {
  return IMAGE_EXTENSIONS.has(extension(baseName(path)));
}

/** Whether a path can travel in a message's list: absolute, on one line. */
export function isAttachablePath(path: string): boolean {
  return path.startsWith("/") && !/[\r\n]/.test(path);
}

/** The units a file's size shows in, smallest first. */
export type SizeUnit = "B" | "KB" | "MB" | "GB" | "TB";

/**
 * A file's size as the chip shows it: the value in the largest unit under 1000, with one decimal
 * below 10, such as 84 KB or 1.2 MB. The view formats the number for the locale.
 */
export function fileSize(bytes: number): { value: number; unit: SizeUnit; decimals: number } {
  if (bytes < 1000) return { value: bytes, unit: "B", decimals: 0 };
  const units: SizeUnit[] = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1000;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return { value, unit: units[unit] ?? "TB", decimals: value < 10 ? 1 : 0 };
}
