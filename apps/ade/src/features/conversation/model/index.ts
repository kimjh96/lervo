/**
 * The conversation feature's model surface. Other features' models import it here rather than through
 * the feature's index.ts, which also loads its views (ADE convention, "Features in the UI").
 */
export { attachedFiles, baseName, extension, folderName, withAttachedFiles } from "./files";
export { imageMarks, remember, sentImages } from "./images";
export { JOIN_IMAGES_UNSUPPORTED, keepJoiningImages } from "./joining-images";
export { goesToLead } from "./room-mention-check";
export { routeFirstTurn } from "./room-first-turn";
