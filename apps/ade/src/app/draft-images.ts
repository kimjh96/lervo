// The store of unsent images with the rule for which stay. It loads with the first image read or
// written, so the start screen does without it.
import { oldestGiveUp } from "../features/draft-images";
import { databaseDraftImages } from "../platform/storage/draft-images";

export const draftImages = () => databaseDraftImages(oldestGiveUp());
