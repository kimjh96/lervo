import { useIntl } from "react-intl";
import type { ViewedImage } from "@lervo/ui";

import { useViewChunk } from "../../../../chunks";
import { viewerChunk } from "../parts";

/** The images a message or a waiting thumbnail opened, from the one at `index`. */
export interface Opened {
  readonly images: readonly ViewedImage[];
  readonly index: number;
  /** Each opening mounts a fresh viewer, so one opened while another closes starts open. */
  readonly opened: number;
}

/**
 * The full-size viewer over opened images, from its own chunk (`parts`): images opened while it
 * loads show once it has loaded, and images opened after it failed show nothing, which the place
 * that shows the conversation's failures names (`usePartFailure`).
 */
export function OpenedImages(props: {
  opened: Opened;
  onIndex: (index: number) => void;
  onClose: () => void;
}) {
  const intl = useIntl();
  const viewer = useViewChunk(viewerChunk, false);
  if (viewer.kind !== "loaded") return null;
  const ImageViewer = viewer.view;
  const { opened } = props;
  return (
    <ImageViewer
      key={opened.opened}
      images={opened.images}
      index={opened.index}
      labels={{
        dialog: intl.formatMessage({ id: "images.viewer.label" }),
        close: intl.formatMessage({ id: "images.viewer.close" }),
        previous: intl.formatMessage({ id: "images.viewer.previous" }),
        next: intl.formatMessage({ id: "images.viewer.next" }),
        count: intl.formatMessage(
          { id: "images.viewer.count" },
          { index: opened.index + 1, count: opened.images.length },
        ),
      }}
      onIndex={props.onIndex}
      onClose={props.onClose}
    />
  );
}
