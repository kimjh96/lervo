// The files and variables that decide what Git answers for a checkout's coordinates. While they
// are unchanged, Git's answer is unchanged, so a caller may reuse it instead of spawning Git.
import type { BigIntStats } from "node:fs";
import { lstat, readFile, realpath, stat } from "node:fs/promises";
import { resolve } from "node:path";

/**
 * How Git finds the repository of a root:
 * - `environment`: as the process environment directs, so `GIT_DIR`, `GIT_WORK_TREE`, and
 *   `GIT_COMMON_DIR` apply and disable reuse like any variable that may redirect discovery;
 * - `path`: from the root's files alone; those three variables are removed before Git runs, so
 *   they neither apply nor disable reuse.
 */
export type GitDiscovery = "environment" | "path";

const PATH_DISCOVERY_REMOVED = new Set(["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR"]);

/**
 * `GIT_*` variables that Git's repository discovery never reads: editors, pagers, credentials,
 * transport, and identity. Provider sessions set some of them, such as `GIT_EDITOR`, and they
 * used to disable reuse, so every hook in such a session spawned `git` (pli_95283bb6).
 */
const DISCOVERY_NEUTRAL_GIT_VARIABLES = new Set([
  "GIT_EDITOR",
  "GIT_SEQUENCE_EDITOR",
  "GIT_MERGE_AUTOEDIT",
  "GIT_PAGER",
  "GIT_ASKPASS",
  "GIT_SSH",
  "GIT_SSH_COMMAND",
  "GIT_TERMINAL_PROMPT",
  "GIT_AUTHOR_NAME",
  "GIT_AUTHOR_EMAIL",
  "GIT_AUTHOR_DATE",
  "GIT_COMMITTER_NAME",
  "GIT_COMMITTER_EMAIL",
  "GIT_COMMITTER_DATE",
]);

/**
 * The discovery that names what Git does here. With none of the variables `path` removes, both find
 * the repository from the root's files, so they share one remembered answer: a command that asked in
 * both ways ran the same Git process twice (pli_c5bdf349).
 */
export function effectiveDiscovery(discovery: GitDiscovery): GitDiscovery {
  return [...PATH_DISCOVERY_REMOVED].some((name) => process.env[name] !== undefined)
    ? discovery
    : "path";
}

/** The environment Git runs with; undefined keeps the process environment. */
export function discoveryEnvironment(discovery: GitDiscovery): NodeJS.ProcessEnv | undefined {
  if (discovery === "environment") return undefined;
  return Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !PATH_DISCOVERY_REMOVED.has(name)),
  );
}

/** The inputs Git's answer depends on, and the real directories that answer must name. */
export interface CheckoutInputs {
  readonly key: string;
  /** The checkout's own real path. */
  readonly realRoot: string;
  readonly gitDirectory: string;
  readonly commonDirectory: string;
  /**
   * The top level these files alone settle: that of a linked worktree with no configuration of its
   * own. Null where configuration may move it, so only Git can say.
   */
  readonly topLevel: string | null;
}

/** What stands for the identity of a configuration file that is not there. */
const ABSENT = "absent";

const fileIdentity = (info: BigIntStats) =>
  [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":");

/**
 * Exact identity of a configuration file Git may read; absence is a distinct valid state. Git
 * follows a symbolic link, so a link counts with the file it leads to.
 */
async function configurationIdentity(path: string): Promise<string | null> {
  try {
    const info = await lstat(path, { bigint: true });
    if (!info.isSymbolicLink()) return fileIdentity(info);
    return `${fileIdentity(info)}>${fileIdentity(await stat(path, { bigint: true }))}`;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? ABSENT : null;
  }
}

async function configurationIdentities(paths: readonly string[]): Promise<string[] | null> {
  const identities = await Promise.all(paths.map(configurationIdentity));
  return identities.includes(null) ? null : (identities as string[]);
}

/**
 * Git accepts a directory as a repository only with a valid HEAD and real objects and refs
 * directories, which a linked worktree keeps in its common directory. Validity, not identity, is
 * required: commits rewrite HEAD without moving it.
 */
async function acceptedGitDirectory(
  gitDirectory: string,
  commonDirectory: string,
): Promise<boolean> {
  try {
    const [head, objects, refs] = await Promise.all([
      lstat(resolve(gitDirectory, "HEAD")),
      lstat(resolve(commonDirectory, "objects")),
      lstat(resolve(commonDirectory, "refs")),
    ]);
    if (
      !head.isFile() ||
      head.size > 4_096 ||
      [objects, refs].some((info) => !info.isDirectory() || info.isSymbolicLink())
    )
      return false;
    return /^(?:ref: refs\/\S+|[0-9a-f]{40}|[0-9a-f]{64})\n?$/u.test(
      await readFile(resolve(gitDirectory, "HEAD"), "utf8"),
    );
  } catch {
    return false;
  }
}

/** A small regular file this user owns, with its identity and text; null for anything else. */
export async function ownedText(path: string, uid: number | undefined) {
  try {
    const info = await lstat(path, { bigint: true });
    if (!info.isFile() || Number(info.uid) !== uid || info.size > 4_096n) return null;
    return { identity: fileIdentity(info), text: await readFile(path, "utf8") };
  } catch {
    return null;
  }
}

/** The real path of a directory this user owns, or null. */
async function ownedDirectory(path: string, uid: number | undefined): Promise<string | null> {
  try {
    const real = await realpath(path);
    const info = await lstat(real);
    return info.isDirectory() && info.uid === uid ? real : null;
  } catch {
    return null;
  }
}

/**
 * A plain checkout: a real owned `.git` directory that Git accepts and that is not a linked
 * worktree's, and the exact repository configuration files, which may set `core.worktree` or
 * `core.bare`.
 */
async function plainCheckoutInputs(
  realRoot: string,
  uid: number | undefined,
): Promise<CheckoutInputs | null> {
  const gitDirectory = resolve(realRoot, ".git");
  if (
    (await configurationIdentity(resolve(gitDirectory, "commondir"))) !== ABSENT ||
    !(await acceptedGitDirectory(gitDirectory, gitDirectory))
  )
    return null;
  const configuration = await configurationIdentities(
    ["config", "config.worktree"].map((name) => resolve(gitDirectory, name)),
  );
  if (configuration === null || (await ownedDirectory(gitDirectory, uid)) !== gitDirectory)
    return null;
  return {
    key: JSON.stringify(["plain", realRoot, configuration]),
    realRoot,
    gitDirectory,
    commonDirectory: gitDirectory,
    topLevel: null,
  };
}

/** Git ends a `.git` file's or `commondir`'s path at the first line break it strips. */
function storedPath(text: string, prefix: string): string | null {
  const path = text.replace(/[\r\n]+$/u, "");
  if (!path.startsWith(prefix) || /[\r\n\0]/u.test(path)) return null;
  const value = path.slice(prefix.length);
  return value.length === 0 ? null : value;
}

/**
 * A linked worktree: its owned `.git` file and the `commondir` of the directory it names, both
 * exact, the real directories they lead to, and the configuration files Git reads there: the
 * shared `config` and the worktree's own `config.worktree`.
 */
async function linkedWorktreeInputs(
  realRoot: string,
  uid: number | undefined,
): Promise<CheckoutInputs | null> {
  const gitFile = await ownedText(resolve(realRoot, ".git"), uid);
  const named = gitFile === null ? null : storedPath(gitFile.text, "gitdir: ");
  if (gitFile === null || named === null) return null;
  const gitDirectory = await ownedDirectory(resolve(realRoot, named), uid);
  if (gitDirectory === null) return null;
  const commonFile = await ownedText(resolve(gitDirectory, "commondir"), uid);
  const common = commonFile === null ? null : storedPath(commonFile.text, "");
  if (commonFile === null || common === null) return null;
  const commonDirectory = await ownedDirectory(resolve(gitDirectory, common), uid);
  if (commonDirectory === null || !(await acceptedGitDirectory(gitDirectory, commonDirectory)))
    return null;
  const configuration = await configurationIdentities([
    resolve(commonDirectory, "config"),
    resolve(gitDirectory, "config.worktree"),
  ]);
  if (configuration === null) return null;
  return {
    key: JSON.stringify([
      "linked",
      realRoot,
      [gitFile.identity, gitFile.text],
      [commonFile.identity, commonFile.text],
      gitDirectory,
      commonDirectory,
      configuration,
    ]),
    realRoot,
    gitDirectory,
    commonDirectory,
    topLevel: configuration[1] === ABSENT ? realRoot : null,
  };
}

/**
 * The inputs that decide the coordinates of the checkout at `root`, for a plain checkout or a
 * linked worktree whose files this user owns. Any `GIT_*` variable that may redirect discovery
 * and still reaches Git disables reuse. Null means Git must be asked every time.
 */
export async function checkoutInputs(
  root: string,
  discovery: GitDiscovery,
): Promise<CheckoutInputs | null> {
  if (
    process.platform === "win32" ||
    Object.keys(process.env).some(
      (name) =>
        name.startsWith("GIT_") &&
        !DISCOVERY_NEUTRAL_GIT_VARIABLES.has(name) &&
        !(discovery === "path" && PATH_DISCOVERY_REMOVED.has(name)),
    )
  )
    return null;
  const uid = process.getuid?.();
  try {
    const [rootInfo, gitInfo] = await Promise.all([lstat(root), lstat(resolve(root, ".git"))]);
    if (rootInfo.uid !== uid || gitInfo.isSymbolicLink()) return null;
    const realRoot = await realpath(root);
    if (gitInfo.isDirectory()) return await plainCheckoutInputs(realRoot, uid);
    if (gitInfo.isFile()) return await linkedWorktreeInputs(realRoot, uid);
    return null;
  } catch {
    return null;
  }
}
