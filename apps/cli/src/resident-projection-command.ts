import { writeCommandError } from "./command-error-output.js";
import { messageText } from "@lervo/message-catalog";

import { checkoutBundleLine } from "./checkout-bundle-line.js";
import { KNOWLEDGE_BACKGROUND_TEXT } from "./knowledge-background-text.js";
import { unstoredPreparationCacheLine } from "./knowledge-query-output.js";
import { residentLogStamper, stampedTextLine } from "./resident-log-stamp.js";
import { prefetchResidentProjections } from "./resident-projection-prefetch.js";
import { serveResidentProjections } from "./resident-projection-worker.js";
import type { CliIo } from "./types.js";
import { readCliPackageVersion } from "./version-command.js";

/** A path as one log line can hold it. */
const oneLine = (path: string) => path.replace(/[\r\n\0]+/gu, " ");

/** `lervo knowledge worker --projections`, which a resident starts (pli_6f743315). */
export async function runResidentProjectionWorker(io: CliIo): Promise<number> {
  // The resident's log is this process's error output, and its lines name when and by whom.
  const stamp = residentLogStamper({
    now: () => new Date(),
    pid: process.pid,
    readVersion: readCliPackageVersion,
  });
  try {
    await serveResidentProjections((root, movedAt) =>
      prefetchResidentProjections(
        root,
        movedAt,
        (unstored) => {
          for (const cache of unstored) {
            const line = KNOWLEDGE_BACKGROUND_TEXT.readingsUnstored({
              root: oneLine(root),
              line: unstoredPreparationCacheLine(cache, "refresh"),
            });
            io.stderr(stampedTextLine(stamp(), `${line}\n`));
          }
        },
        (checkout, news) =>
          io.stderr(stampedTextLine(stamp(), `${checkoutBundleLine(oneLine(checkout), news)}\n`)),
        (checkout, why) => {
          const line = messageText("resident.lifecycleRecording.unkept", {
            root: oneLine(checkout),
            why: oneLine(why),
          });
          io.stderr(stampedTextLine(stamp(), `${line}\n`));
        },
      ),
    );
  } catch (error) {
    writeCommandError(io, error, {});
    return 1;
  }
  // The resident is gone, and nobody reads what a refresh or a scan under way would still write.
  process.exit(0);
}
