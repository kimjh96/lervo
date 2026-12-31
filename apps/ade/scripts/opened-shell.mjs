// Which shell a script may open. WebKit keeps an app's storage by its bundle identifier, not by its
// place, so a copy that still carries the installed app's identifier reads and writes the storage of
// the owner's own window. On 2026-12-31 two such copies wrote their lists over the owner's
// (pli_c340e86b).
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";

/** The variable that names the scenario of a measured window. */
const MEASURED = "LERVO_ADE_MEASURE";
/**
 * What the shell reports when it reads the page's WebKit store in memory only (`measure.rs`), as a
 * measured window keeps it. A shell whose bytes lack it opens a measured page in the user's store.
 */
export const PRIVATE_STORE = "lervo-measure-private-store";

const { identifier: INSTALLED_IDENTIFIER } = JSON.parse(
  readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8"),
);

/** Whether the shell at `program` keeps the page of a measured window in memory only. */
export const keepsMeasuresApart = (program) => readFileSync(program).includes(PRIVATE_STORE);

/**
 * The bundle identifier `program` opens with, or null for one outside a bundle. macOS knows a bundle
 * by the place of the program in it, whatever its folder is called. It throws unless the bundle's
 * list names one identifier in plain letters: which of several macOS takes is not for a pattern to
 * guess. It does not see a list linked into a program outside a bundle, which a built shell has not.
 */
function bundleIdentifier(program) {
  const [, contents] = /^(.+\/Contents)\/MacOS\/[^/]+$/iu.exec(program) ?? [];
  if (contents === undefined) return null;
  const list = join(contents, "Info.plist");
  if (!existsSync(list)) return null;
  const text = readFileSync(list, "utf8");
  const [, identifier] =
    /<key>CFBundleIdentifier<\/key>\s*<string>\s*([A-Za-z0-9.-]+)\s*<\/string>/u.exec(text) ?? [];
  if (identifier === undefined || text.split("CFBundleIdentifier").length !== 2) {
    throw new Error(
      `ade_shell_identifier_unread: ${list} does not name one identifier this check can read, so ` +
        "nothing was opened. Write the list as XML (plutil -convert xml1) with one " +
        "CFBundleIdentifier.",
    );
  }
  return identifier;
}

/**
 * Refuses to open `program` with `variables` when its window would share the storage of the owner's
 * own: a shell that carries the installed app's identifier, wherever it lies, unless the script asks
 * it for a measured window and it keeps that one's page in memory. It throws before anything opens.
 */
export function requireOwnStorage(program, variables) {
  if (typeof program !== "string") {
    throw new TypeError(
      "ade_shell_unnamed: the program to open was not named, so nothing was opened. Give its path.",
    );
  }
  // A program that is not there opens nothing, and its start says so.
  if (!existsSync(program)) return;
  const opened = realpathSync(program);
  // The disk of a Mac tells no capital from a small letter, so neither does this.
  if (bundleIdentifier(opened)?.toLowerCase() !== INSTALLED_IDENTIFIER.toLowerCase()) return;
  if (variables[MEASURED] && keepsMeasuresApart(opened)) return;
  const why = variables[MEASURED]
    ? "is from before measured windows kept their page in memory"
    : `is asked for no measured window (${MEASURED})`;
  throw new Error(
    `ade_shell_shares_storage: ${program} carries the installed app's identifier, ` +
      `${INSTALLED_IDENTIFIER}, and ${why}, so it would write into the storage of the owner's ` +
      "window. It was not opened. Open a copy with an identifier of its own: set " +
      "CFBundleIdentifier in its Info.plist and sign it again.",
  );
}
