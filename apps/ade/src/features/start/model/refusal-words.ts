// What the interface says of a refused start loads apart from the first screen, so the start
// screen's JavaScript stays within its budget (ADE performance, "Size").
import { viewChunk } from "../../../chunks";
import { withMessages } from "../../../i18n/catalog";

/**
 * The words of each refused start by its code. Whatever can bring a refusal to the card loads them
 * with itself (`starting.ts`, `LazyFailedStarts.tsx`), so a refusal always finds them loaded or
 * failed, and its line shows its code and final words at once.
 */
export const refusalWords = viewChunk(() =>
  withMessages("start-refusals", () => import("./refusals")).then((module) => module.refusals),
);
