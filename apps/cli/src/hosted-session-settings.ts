// Session-scoped settings files for hosted sessions (Lervo ADE sessions, "Hosted launches"). Each
// holds Lervo's hook handler for one session, lives in the user state directory with mode 0600,
// and leaves the user's own settings files unchanged.
import { createHash } from "node:crypto";
import { readdir, readFile, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import {
  type HostedSessionAdapter,
  type HostedSessionHooks,
  readsSettings,
} from "@lervo/adapter-contract";
import { writePrivateTextFile } from "@lervo/repository-knowledge-runtime";
import { defaultRepositoryRegistryPath } from "@lervo/repository-registry";

const PROMPT_SUFFIX = ".prompt.md";
const SETTINGS_SUFFIX = ".json";
/** A session ID that can name a file: one path segment, never a path of its own. */
const FILE_NAMING_SESSION_ID = /^[\w-]{1,128}$/u;

/** The directory of the host's settings files, next to the repository registry. */
export function hostedSessionSettingsDirectory(
  environment: NodeJS.ProcessEnv = process.env,
): string {
  return resolve(dirname(defaultRepositoryRegistryPath(environment)), "hosted-settings");
}

/**
 * The hook handler for an adapter that declares `hooks`, or undefined. The command finds `lervo`
 * on the `PATH` the session host passes on, so it survives an upgrade of the CLI.
 */
export function hostedSessionHooks(
  adapter: HostedSessionAdapter,
  sessionId: string,
  environment: NodeJS.ProcessEnv = process.env,
): HostedSessionHooks | undefined {
  if (!adapter.capabilities.hooks) return undefined;
  return {
    settingsPath: resolve(hostedSessionSettingsDirectory(environment), `${sessionId}.json`),
    command: `lervo workspace hook --provider ${adapter.provider}`,
  };
}

/**
 * Where a launch writes its session block for the provider to append to the system prompt
 * (ADR-0728): beside the session's settings file, private to the user, rewritten at every launch.
 */
export function hostedSessionPromptPath(
  sessionId: string,
  environment: NodeJS.ProcessEnv = process.env,
): string {
  return resolve(hostedSessionSettingsDirectory(environment), `${sessionId}${PROMPT_SUFFIX}`);
}

/** The digest the launch descriptor record keeps for the settings file. */
export function settingsFileDigest(file: { readonly content: string }): string {
  return `sha256:${createHash("sha256").update(file.content).digest("hex")}`;
}

export async function writeHostedSessionSettings(file: {
  readonly path: string;
  readonly content: string;
}): Promise<void> {
  await writePrivateTextFile(file.path, file.content);
}

/** The settings file at `path`; null when there is none. */
async function readSettings(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** The path of a session's settings file, or null for an ID that names no file of its own. */
function sessionSettingsPath(sessionId: string, environment: NodeJS.ProcessEnv): string | null {
  return FILE_NAMING_SESSION_ID.test(sessionId)
    ? resolve(hostedSessionSettingsDirectory(environment), `${sessionId}${SETTINGS_SUFFIX}`)
    : null;
}

/** What Lervo wrote for the session at its launch; null for one that Lervo did not launch. */
export async function hostedSessionSettingsText(
  sessionId: string,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<string | null> {
  const path = sessionSettingsPath(sessionId, environment);
  return path === null ? null : readSettings(path);
}

/**
 * Writes a launch's settings file, unless the session `runs` on settings no launch writes any more:
 * the file is all that says so (`hostedSettingsOutdated`), and a launch that only names a running
 * session starts nothing from it. `runs` is asked only then.
 */
export async function writeLaunchSettings(
  adapter: HostedSessionAdapter,
  file: { readonly path: string; readonly content: string },
  runs: () => Promise<boolean>,
): Promise<void> {
  if (readsSettings(adapter)) {
    const started = await readSettings(file.path);
    if (started !== null && adapter.settingsOutdated(started) && (await runs())) return;
  }
  await writeHostedSessionSettings(file);
}

/**
 * Whether the session's provider runs on settings a launch writes otherwise now (ADR-1076). The
 * session's file holds what its provider started from (`writeLaunchSettings`).
 * False for a provider that cannot tell, and for a session with no file, which started from none.
 */
export async function hostedSettingsOutdated(
  adapter: HostedSessionAdapter,
  sessionId: string,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  if (!readsSettings(adapter)) return false;
  const started = await hostedSessionSettingsText(sessionId, environment);
  return started !== null && adapter.settingsOutdated(started);
}

/** Removes the settings and session block files of sessions that no kept launch record names. */
export async function pruneHostedSessionSettings(
  directory: string,
  keep: ReadonlySet<string>,
): Promise<void> {
  let names: string[];
  try {
    names = await readdir(directory);
  } catch {
    return;
  }
  for (const name of names) {
    const suffix = [PROMPT_SUFFIX, SETTINGS_SUFFIX].find((each) => name.endsWith(each));
    if (suffix !== undefined && !keep.has(name.slice(0, -suffix.length)))
      await rm(resolve(directory, name), { force: true });
  }
}
