/**
 * The conversation feature's model surface. Other features' models import it here rather than through
 * the feature's index.ts, which also loads its views (ADE convention, "Features in the UI").
 */
export { baseName, fileBadge, folderName } from "./files";
export { attachedFiles, withAttachedFiles } from "./message-files";
export { giveFirstTurn } from "./first-turn";
export { remember, sentImages } from "./images";
export { outgoingMarks } from "./outgoing-marks";
export { recordedFiles, recordFiles } from "./kept-files";
export { forgetImages, type LentImages, recordedImages, recordImages } from "./kept-images";
export { joinedWords } from "./joined-words";
export { JOIN_IMAGES_UNSUPPORTED, keepJoiningImages } from "./joining-images";
export { goesToLead } from "./room-mention-check";
