import {
  createContext,
  type PropsWithChildren,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import type { ViewedImage } from "@lervo/ui";

import { imageCache } from "../model/images";
import { type Opened, OpenedImages } from "./OpenedImages";

interface Images {
  readonly read: (imageId: string, lane: string) => Promise<string>;
  readonly open: (images: readonly ViewedImage[], index: number) => void;
}

const ImagesContext = createContext<Images | null>(null);

/**
 * Reads the images a conversation's messages carried through `read`, and shows one at full size
 * when a message or a waiting thumbnail opens it (Lervo ADE sessions, "Images in a message").
 */
export function ConversationImagesProvider(props: PropsWithChildren<{ read: Images["read"] }>) {
  const [viewing, setViewing] = useState<Opened | null>(null);
  const { read } = props;
  const images = useMemo<Images>(
    () => ({
      read,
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

/**
 * The image `imageId` names in a message of `lane`, as a URL once it is read, or `missing` when the session host keeps
 * no such image or the mark names none.
 */
export function useImageUrl(
  imageId: string | undefined,
  lane: string,
): {
  url: string | undefined;
  missing: boolean;
} {
  const { read } = useImages();
  const cached = imageId === undefined ? undefined : imageCache.get(imageId);
  const [loaded, setLoaded] = useState<{ imageId: string; url: string | null } | null>(null);
  useEffect(() => {
    if (imageId === undefined || cached !== undefined) return;
    let live = true;
    read(imageId, lane).then(
      (url) => {
        imageCache.put(imageId, url);
        if (live) setLoaded({ imageId, url });
      },
      () => {
        if (live) setLoaded({ imageId, url: null });
      },
    );
    return () => {
      live = false;
    };
  }, [imageId, lane, cached, read]);
  if (imageId === undefined) return { url: undefined, missing: true };
  if (cached !== undefined) return { url: cached, missing: false };
  const answer = loaded?.imageId === imageId ? loaded : null;
  return { url: answer?.url ?? undefined, missing: answer?.url === null };
}
