// What a file is, as a card takes it: an image or a path. Only parts that load after the first
// screen need this.
import { baseName, extension } from "./files";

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

/** Whether a path names an image the card prepares and sends as an image, not as a path. */
export function isImagePath(path: string): boolean {
  return IMAGE_EXTENSIONS.has(extension(baseName(path)));
}

/** Whether a path can travel in a message's list: absolute, on one line. */
export function isAttachablePath(path: string): boolean {
  return path.startsWith("/") && !/[\r\n]/.test(path);
}
