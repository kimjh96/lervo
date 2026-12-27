import { useEffect, useState } from "react";

import { useHostKnows } from "../../../connection";
import { useAttachments } from "../../../conversation";
import { useWorkspaceStore } from "../../../workspaces";
import { useStartStore } from "../../model/store";

/**
 * The images and files on the start card, with those a start gave back, and whether an agent that
 * joins can take the images too.
 */
export function useStartAttachments() {
  // Images go only through a session host that knows them, to a core that carries them (Lervo ADE
  // sessions, "Images in a message").
  const hostTakesImages = useHostKnows("images");
  const joinTakesImages = useHostKnows("joinImages");
  const coreTakesImages = useWorkspaceStore(
    (store) => store.advertisedCommands?.includes("decoder.images") === true,
  );
  const returnedImages = useStartStore((store) => store.returnedImages);
  const returnedFiles = useStartStore((store) => store.returnedFiles);
  const returnedHold = useStartStore((store) => store.returnedHold);
  // What came back before the card was there, which it starts with.
  const [first] = useState(returnedHold);
  const attachments = useAttachments({
    acceptsImages: hostTakesImages && coreTakesImages,
    resetKey: "start",
    initialImages: returnedImages,
    initialFiles: returnedFiles,
    ...(returnedHold === null ? {} : { initialLent: [returnedHold.lent] }),
  });
  useEffect(() => {
    if (returnedHold === null) return;
    if (returnedHold !== first)
      attachments.restore({ images: returnedImages, files: returnedFiles }, [returnedHold.lent]);
    // After the card has recorded all of it as its own, which it does by the end of this task.
    queueMicrotask(returnedHold.release);
    useStartStore.setState({ returnedImages: [], returnedFiles: [], returnedHold: null });
    // One hold is one return: its images and files come with it, and the card is the same one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [returnedHold]);
  return { attachments, joinTakesImages };
}
