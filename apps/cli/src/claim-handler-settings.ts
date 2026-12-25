// The claim handler in a conversation's worktree (Lervo ADE coordination, "Where the handler
// runs"). With coordination active, `lervo workspace start` writes the provider's pre-tool hook
// into the worktree's local settings, so every session there claims its writes, hosted or the
// owner's own terminal. The repository's info/exclude gains a Lervo-managed block for that file,
// so it never shows as a change. Lervo writes only its own handler and its own block, and an edit
// someone else makes to either file meanwhile stays.
import { execFile } from "node:child_process";
import { lstat, mkdir, readFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { promisify } from "node:util";

import { replaceFile } from "@lervo/filesystem-durability";
import {
  type ClaimHandlerBlocker,
  mergeClaimHandler,
  moveClaimHandler,
  PROVIDERS,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";

import { terminalHookCommandOf } from "./hosted-terminal-hooks.js";
import { claimReading } from "./write-claims.js";

const run = promisify(execFile);

/**
 * How long the provider waits for a claim. A served claim answers within `CLAIM_DECISION_MS`; one
 * its server lost after 25 seconds decides again in process within that bound. Both fit, so the
 * provider never lets a write go ahead because the hook ran out of time.
 */
export const CLAIM_HOOK_TIMEOUT_SECONDS = 60;
/** Each provider's settings file that is local to one checkout. */
const LOCAL_SETTINGS: Readonly<Partial<Record<TerminalIntegrationProvider, string>>> = {
  claude: ".claude/settings.local.json",
};
/** A settings or exclude file larger than this is not one Lervo edits. */
const MAXIMUM_BYTES = 1024 * 1024;
/** How often an edit starts again from what the file holds now, when it changed meanwhile. */
const EDIT_ATTEMPTS = 5;
const EXCLUDE_BEGIN = "# lervo:begin claim-handler schema=1";
const EXCLUDE_END = "# lervo:end claim-handler";

/**
 * Why the worktree's settings were left as they were. A hosted session in a worktree without the
 * handler carries its own, and the turn's end claims what a session without one changed.
 */
export type ClaimHandlerSkip =
  | ClaimHandlerBlocker
  | "provider_claims_nothing"
  | "settings_tracked"
  | "settings_unsafe"
  | "exclude_unsafe"
  /** A refresh found a host launcher that is not this CLI's, so the handler stays as it was. */
  | "launcher_untrusted"
  /** Someone else kept changing the settings or the exclude file while Lervo edited it. */
  | "file_changing"
  | "write_failed";

export type ClaimHandlerWrite =
  | { readonly status: "written" | "unchanged" }
  | { readonly status: "skipped"; readonly code: ClaimHandlerSkip };

class Skip extends Error {
  constructor(readonly code: ClaimHandlerSkip) {
    super(code);
  }
}

interface PlainFile {
  readonly text: string;
  readonly mode: number;
}

/** The file, null when it does not exist, or a skip when it is no plain file Lervo edits. */
async function plainFile(path: string, unsafe: ClaimHandlerSkip): Promise<PlainFile | null> {
  let found;
  try {
    // A linked folder holds someone else's file, as a linked file is one.
    if (!(await lstat(dirname(path))).isDirectory()) throw new Skip(unsafe);
    found = await lstat(path);
  } catch (error) {
    // ENOTDIR: a running session whose worktree is gone continues at a path no directory can have.
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw error;
  }
  if (!found.isFile() || found.size > MAXIMUM_BYTES) throw new Skip(unsafe);
  return { text: await readFile(path, "utf8"), mode: found.mode & 0o777 };
}

/**
 * Replaces the file with what `edit` makes of its text, and says whether it changed. `edit` gets
 * the text the file holds now and awaits nothing; a file changed before the replacement lands is
 * read and edited again, so nobody's entry is lost to an older reading.
 */
async function editFile(
  path: string,
  unsafe: ClaimHandlerSkip,
  edit: (text: string | null) => string | null,
): Promise<boolean> {
  for (let attempt = 0; attempt < EDIT_ATTEMPTS; attempt += 1) {
    const before = await plainFile(path, unsafe);
    const expected = before?.text ?? null;
    const after = edit(expected);
    if (after === expected || after === null) return false;
    await mkdir(dirname(path), { recursive: true });
    if (await replaceFile(path, after, { mode: before?.mode ?? 0o644, expected })) return true;
  }
  throw new Skip("file_changing");
}

async function git(worktree: string, ...arguments_: string[]): Promise<string> {
  const { stdout } = await run("git", ["-C", worktree, ...arguments_], {
    encoding: "utf8",
    maxBuffer: MAXIMUM_BYTES,
    windowsHide: true,
  });
  return stdout.trim();
}

/** `exclude` with Lervo's block naming `rule`, replacing an earlier block. */
export function withExcludeBlock(exclude: string | null, rule: string): string {
  const content = exclude ?? "";
  const begin = content.indexOf(EXCLUDE_BEGIN);
  const end = content.indexOf(EXCLUDE_END, begin);
  const block = `${EXCLUDE_BEGIN}\n${rule}\n${EXCLUDE_END}\n`;
  if (begin === -1 || end === -1)
    return `${content}${content === "" || content.endsWith("\n") ? "" : "\n"}${block}`;
  return `${content.slice(0, begin)}${block}${content.slice(end + EXCLUDE_END.length).replace(/^\n/u, "")}`;
}

async function writeExclude(worktree: string, rule: string): Promise<void> {
  const common = resolve(
    worktree,
    await git(worktree, "rev-parse", "--path-format=absolute", "--git-common-dir"),
  );
  await editFile(resolve(common, "info", "exclude"), "exclude_unsafe", (text) =>
    withExcludeBlock(text, rule),
  );
}

interface HandlerOptions {
  readonly launcher?: string;
  readonly platform?: NodeJS.Platform;
}

/** The provider's local settings file and the tools it claims, or null when it claims nothing. */
function claimSettings(provider: string) {
  const known = PROVIDERS.find((candidate) => candidate === provider);
  const local = known === undefined ? undefined : LOCAL_SETTINGS[known];
  const claims = claimReading(provider);
  return known === undefined || local === undefined || claims === null
    ? null
    : { provider: known, local, matcher: claims.claimTools };
}

/**
 * Edits the provider's settings. Git answers first, so nothing slow runs between reading the
 * settings and replacing them.
 */
async function editSettings(
  worktree: string,
  local: string,
  edit: (text: string | null) => string | null,
): Promise<ClaimHandlerWrite> {
  if ((await git(worktree, "ls-files", "--", local)) !== "") throw new Skip("settings_tracked");
  // The exclude block comes first, so the file never shows as a change, even for a moment.
  await writeExclude(worktree, `/${local}`);
  const changed = await editFile(resolve(worktree, local), "settings_unsafe", edit);
  return { status: changed ? "written" : "unchanged" };
}

function skipped(error: unknown): ClaimHandlerWrite {
  return { status: "skipped", code: error instanceof Skip ? error.code : "write_failed" };
}

/**
 * Writes `provider`'s claim handler into the worktree's local settings and the exclude block for
 * them. It never throws: a worktree left without the handler reports why.
 */
export async function writeClaimHandler(
  worktree: string,
  provider: string,
  options: HandlerOptions = {},
): Promise<ClaimHandlerWrite> {
  const settings = claimSettings(provider);
  if (settings === null) return { status: "skipped", code: "provider_claims_nothing" };
  try {
    const { command } = await terminalHookCommandOf(settings.provider, options);
    const handler = {
      command: `${command} --claim`,
      matcher: settings.matcher,
      timeoutSeconds: CLAIM_HOOK_TIMEOUT_SECONDS,
    };
    const merged = (text: string | null) => {
      const result = mergeClaimHandler(text, handler);
      if ("blocker" in result) throw new Skip(result.blocker);
      return result.changed ? result.content : text;
    };
    // A file Lervo cannot edit is told apart before the exclude block is written for it.
    merged((await plainFile(resolve(worktree, settings.local), "settings_unsafe"))?.text ?? null);
    return await editSettings(worktree, settings.local, merged);
  } catch (error) {
    return skipped(error);
  }
}

/**
 * Brings a claim handler the worktree already holds to the host launcher. The start writes the
 * CLI's own hook when the launcher was not this CLI's at that moment, as during an upgrade, and
 * that command starts the whole CLI for every write. A session that continues in the worktree
 * calls this first. Only the command of the handler Lervo wrote changes, in place: settings without
 * one stay as they are, and a launcher that cannot be trusted now replaces nothing. It never throws.
 */
export async function refreshClaimHandler(
  worktree: string,
  provider: string,
  options: HandlerOptions = {},
): Promise<ClaimHandlerWrite> {
  const settings = claimSettings(provider);
  if (settings === null) return { status: "unchanged" };
  try {
    const { command, via } = await terminalHookCommandOf(settings.provider, options);
    const moved = (text: string | null) =>
      text === null ? null : moveClaimHandler(text, `${command} --claim`);
    const before = await plainFile(resolve(worktree, settings.local), "settings_unsafe");
    if (before === null || moved(before.text) === null) return { status: "unchanged" };
    if (via !== "launcher") throw new Skip("launcher_untrusted");
    return await editSettings(worktree, settings.local, moved);
  } catch (error) {
    return skipped(error);
  }
}

/** Says on the core's log why a worktree's claim handler was left as it was. */
export function reportClaimHandlerSkip(
  worktree: string,
  outcome: ClaimHandlerWrite,
  warn: (line: string) => void = (line) => process.stderr.write(line),
): void {
  if (outcome.status === "skipped" && outcome.code !== "provider_claims_nothing")
    warn(`claim_handler_skipped ${outcome.code} ${basename(worktree)}\n`);
}
