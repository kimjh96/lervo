/** Files one message carries, by path. */
export const MAX_ATTACHED_FILES = 10;

/** A path's last part: a file's name or a folder's. */
export function baseName(path: string): string {
  const parts = path.split("/").filter((part) => part.length > 0);
  return parts.at(-1) ?? path;
}

/** A file name's extension in lowercase, without the dot; empty when it has none. */
export function extension(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot <= 0 || dot === name.length - 1 ? "" : name.slice(dot + 1).toLowerCase();
}

/** The characters of an extension that a file chip's badge has room for. */
const BADGE_CHARACTERS = 4;

/** A file name's extension as its chip's badge shows it, such as `PDF`. */
export const fileBadge = (name: string): string =>
  extension(name).slice(0, BADGE_CHARACTERS).toUpperCase();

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

/** The name of the folder a path is in, such as `Downloads`; empty at the root. */
export function folderName(path: string): string {
  const parts = path.split("/").filter((part) => part.length > 0);
  return parts.at(-2) ?? "";
}
