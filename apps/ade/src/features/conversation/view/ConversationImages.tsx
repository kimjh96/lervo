import {
  createContext,
  type PropsWithChildren,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import type { ViewedImage } from "@lervo/ui";

import { imageCache, unkeptReason } from "../model/images";
import { type Opened, OpenedImages } from "./OpenedImages";

interface Images {
  readonly read: (imageId: string) => Promise<string>;
  /**
   * Why the session host did not keep an image, by identity, as it last answered. A row that comes
   * back into view shows it at once, at its size, while the image is asked for again. Another
   * session may keep the same image, so this is the conversation's own.
   */
  readonly unkept: Map<string, string>;
  readonly open: (images: readonly ViewedImage[], index: number) => void;
}

const ImagesContext = createContext<Images | null>(null);

/**
 * Reads the images a conversation's messages carried through `read`, and shows one at full size
 * when a message or a waiting thumbnail opens it (Lervo ADE sessions, "Images in a message").
 */
export function ConversationImagesProvider(
  props: PropsWithChildren<{ read: (imageId: string) => Promise<string> }>,
) {
  const [viewing, setViewing] = useState<Opened | null>(null);
  const { read } = props;
  const images = useMemo<Images>(
    () => ({
      read,
      unkept: new Map(),
      open: (shown, index) =>
        setViewing((current) => ({ images: shown, index, opened: (current?.opened ?? 0) + 1 })),
    }),
    [read],
  );
  return (
    <ImagesContext value={images}>
      {props.children}
      {/* The viewer plays its own opening and closing; a presence around it would fade it as a
          whole, and WebKit draws no backdrop blur under a fading element. */}
      {/* motion: Overlays: command palette, menus, popovers */}
      {viewing === null ? null : (
        <OpenedImages
          opened={viewing}
          onIndex={(index) => setViewing({ ...viewing, index })}
          onClose={() => setViewing(null)}
        />
      )}
    </ImagesContext>
  );
}

function useImages(): Images {
  const images = useContext(ImagesContext);
  if (images === null) throw new Error("Images render inside ConversationImagesProvider.");
  return images;
}

/** Opens images at full size, from the image at `index`. */
export function useOpenImages(): Images["open"] {
  return useImages().open;
}

/** What a bubble shows for an image. */
export type ShownImage =
  | { readonly kind: "reading" }
  | { readonly kind: "read"; readonly url: string }
  /** The image was sent and could not be saved. */
  | { readonly kind: "unkept"; readonly reason: string }
  /** The session host has no such image, the read failed, or the mark names none. */
  | { readonly kind: "missing" };

const READING: ShownImage = { kind: "reading" };
const MISSING: ShownImage = { kind: "missing" };

/** The image `imageId` names, once it is read, or why it does not show. */
export function useShownImage(imageId: string | undefined): ShownImage {
  const { read, unkept } = useImages();
  const cached = imageId === undefined ? undefined : imageCache.get(imageId);
  const [loaded, setLoaded] = useState<{ imageId: string; shown: ShownImage } | null>(null);
  useEffect(() => {
    if (imageId === undefined || cached !== undefined) return;
    let live = true;
    read(imageId).then(
      (url) => {
        imageCache.put(imageId, url);
        unkept.delete(imageId);
        if (live) setLoaded({ imageId, shown: { kind: "read", url } });
      },
      (failure: unknown) => {
        const reason = unkeptReason(failure);
        if (reason !== null) unkept.set(imageId, reason);
        const shown: ShownImage = reason === null ? MISSING : { kind: "unkept", reason };
        if (live) setLoaded({ imageId, shown });
      },
    );
    return () => {
      live = false;
    };
  }, [imageId, cached, read, unkept]);
  if (imageId === undefined) return MISSING;
  if (cached !== undefined) return { kind: "read", url: cached };
  if (loaded?.imageId === imageId) return loaded.shown;
  const reason = unkept.get(imageId);
  return reason === undefined ? READING : { kind: "unkept", reason };
}
