import { createContext, type PropsWithChildren, useCallback, useContext, useState } from "react";
import type { ViewedImage } from "@lervo/ui";

import { type Opened, OpenedImages } from "../OpenedImages/OpenedImages";

type OpenImages = (images: readonly ViewedImage[], index: number) => void;

const OpenContext = createContext<OpenImages | null>(null);

/**
 * Shows an image at full size when a message or a waiting thumbnail inside it opens one (Lervo ADE
 * sessions, "Images in a message"). It reads no image: the start screen has only waiting ones, so
 * its bundle carries none of what reads a conversation's (`ConversationImagesProvider`).
 */
export function ImageOpener(props: PropsWithChildren) {
  const [viewing, setViewing] = useState<Opened | null>(null);
  const open = useCallback<OpenImages>(
    (images, index) =>
      setViewing((current) => ({ images, index, opened: (current?.opened ?? 0) + 1 })),
    [],
  );
  return (
    <OpenContext value={open}>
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
    </OpenContext>
  );
}

/** Opens images at full size, from the image at `index`. */
export function useOpenImages(): OpenImages {
  const open = useContext(OpenContext);
  if (open === null) throw new Error("Images open inside ImageOpener.");
  return open;
}
