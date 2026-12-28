import type { PageScrollLog } from "../../src/ports/page-scrolls";

/**
 * The scroll record of a check page: no shell gives it limits, so none is kept. Every page that
 * mounts the conversation takes this one, whose type fails to compile when the port asks for more.
 */
export const noPageScrolls: PageScrollLog = {
  limits: () => Promise.resolve(null),
  record: () => undefined,
};
