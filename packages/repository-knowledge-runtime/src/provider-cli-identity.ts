import { createHash } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { access, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute } from "node:path";
import { canonicalJson, sha256 } from "@lervo/repository-knowledge";
import { PROVIDER_CLI_DISPATCH_POLICY } from "@lervo/repository-knowledge-compiler";
import type { ProviderCliDetectionPorts } from "./provider-cli-detection.js";
import { runProviderCliCommand } from "./provider-cli-command.js";
import { providerCliNeedsVersionCheck } from "./provider-cli-dispatch.js";

export type BackgroundProvider = "codex" | "claude";
export interface ProviderCliIdentity {
  provider: BackgroundProvider;
  executable: string;
  realPath: string;
  fingerprint: string;
  versionOutputHash: string | null;
  environment: NodeJS.ProcessEnv;
  version: string;
  executableHash: string;
  identityHash: string;
}
export async function executableRealPath(path: string): Promise<string | null> {
  if (!isAbsolute(path) || /[\x00-\x1f\x7f]/u.test(path)) return null;
  try {
    const target = await realpath(path);
    if (!(await stat(target)).isFile()) return null;
    await access(target, constants.X_OK);
    return target;
  } catch {
    return null;
  }
}
async function fingerprint(path: string): Promise<string> {
  const value = await stat(path, { bigint: true });
  return [value.dev, value.ino, value.size, value.mtimeNs].join(":");
}
/** Whether the identified file is still the one at its path. Runs no command and reads no content. */
export async function providerCliFileCurrent(identity: ProviderCliIdentity): Promise<boolean> {
  try {
    return (
      (await executableRealPath(identity.executable)) === identity.realPath &&
      (await fingerprint(identity.realPath)) === identity.fingerprint
    );
  } catch {
    return false;
  }
}
export async function providerCliIdentityCurrent(identity: ProviderCliIdentity): Promise<boolean> {
  try {
    if (!(await providerCliFileCurrent(identity))) return false;
    if (identity.versionOutputHash === null) return true;
    const result = await runProviderCliCommand(
      identity.executable,
      ["--version"],
      5_000,
      identity.environment,
    );
    return (
      result.status === "completed" &&
      sha256(result.stdout) === identity.versionOutputHash &&
      (await providerCliFileCurrent(identity))
    );
  } catch {
    return false;
  }
}
export function providerCliIdentityHash(
  identity: Omit<ProviderCliIdentity, "identityHash" | "fingerprint">,
): string {
  return sha256(
    canonicalJson([
      PROVIDER_CLI_DISPATCH_POLICY,
      identity.provider,
      identity.executable,
      identity.realPath,
      identity.version,
      identity.versionOutputHash,
      identity.executableHash,
      identity.environment,
    ]),
  );
}
/**
 * What can shape a model's answer, for reusing one: everything the identity covers except the
 * lookup `PATH`. A login shell can report two of them for one unchanged file (ADR-0863), and a
 * dispatcher that `PATH` sends to another version already differs in its version output. Never
 * admit an executable by this; admission stays bound to the identity hash.
 */
export function providerCliAnswerHash(identity: ProviderCliIdentity): string {
  const { PATH: _lookupPath, ...environment } = identity.environment;
  return providerCliIdentityHash({ ...identity, environment });
}
/** The file one identification read at an invocation path, although it could not identify it. */
export interface UnidentifiedProviderCli {
  provider: BackgroundProvider;
  executable: string;
  realPath: string;
  executableHash: string;
  environment: NodeJS.ProcessEnv;
  /** The version command completed and printed no version, so this file is no provider CLI here. */
  withoutVersion: boolean;
}

/**
 * What one identification observed. `unidentified` is a finished observation: no executable file
 * at the path, a file or link that changed while it was read, or a version command that completed
 * without a version. `unfinished` means the version command failed or timed out, so the version is
 * unknown. `file` is what was read all the same, and is absent when nothing could be read.
 */
export type ProviderCliIdentification =
  | { outcome: "identified"; identity: ProviderCliIdentity }
  | { outcome: "unidentified" | "unfinished"; file?: UnidentifiedProviderCli };

export async function identifyProviderCli(
  provider: BackgroundProvider,
  executable: string,
  ports: ProviderCliDetectionPorts,
  environment: NodeJS.ProcessEnv,
  prior?: ProviderCliIdentity,
  versionObservation: "refresh_dispatch" | "reuse_detection" = "refresh_dispatch",
): Promise<ProviderCliIdentity | null> {
  const observed = await observeProviderCli(
    provider,
    executable,
    ports,
    environment,
    prior,
    versionObservation,
  );
  return observed.outcome === "identified" ? observed.identity : null;
}

/** The environment a detected executable runs in; it is part of that executable's identity. */
export function providerCliInvocationEnvironment(
  executable: string,
  environment: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  return {
    ...environment,
    PATH: `${dirname(executable)}:${environment.PATH ?? "/usr/bin:/bin"}`,
  };
}

export async function observeProviderCli(
  provider: BackgroundProvider,
  executable: string,
  ports: ProviderCliDetectionPorts,
  environment: NodeJS.ProcessEnv,
  prior?: ProviderCliIdentity,
  versionObservation: "refresh_dispatch" | "reuse_detection" = "refresh_dispatch",
): Promise<ProviderCliIdentification> {
  const target = await executableRealPath(executable);
  if (target === null) return { outcome: "unidentified" };
  const before = await fingerprint(target);
  const invocationEnvironment = providerCliInvocationEnvironment(executable, environment);
  const unchangedFile =
    prior !== undefined && prior.realPath === target && prior.fingerprint === before;
  const needsVersionCheck = await providerCliNeedsVersionCheck(executable, target);
  if (
    unchangedFile &&
    (versionObservation === "reuse_detection" ||
      (!needsVersionCheck && prior.versionOutputHash === null)) &&
    prior.executable === executable &&
    canonicalJson(prior.environment) === canonicalJson(invocationEnvironment)
  )
    return { outcome: "identified", identity: prior };
  let executableHash = prior?.executableHash ?? "";
  if (!unchangedFile) {
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(target)) hash.update(chunk as Buffer);
    executableHash = `sha256:${hash.digest("hex")}`;
  }
  const result = await ports.command(executable, ["--version"], 5_000, invocationEnvironment);
  const version = result.stdout.match(
    /(?:^|\s)(\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]{1,40})?)(?=\s|$)/u,
  )?.[1];
  const file = {
    provider,
    executable,
    realPath: target,
    executableHash,
    environment: invocationEnvironment,
    withoutVersion: false,
  };
  // A change seen during the command is an observation even when the command did not finish.
  if ((await executableRealPath(executable)) !== target || (await fingerprint(target)) !== before)
    return { outcome: "unidentified", file };
  if (result.status !== "completed") return { outcome: "unfinished", file };
  if (version === undefined || version.length > 80)
    return { outcome: "unidentified", file: { ...file, withoutVersion: true } };
  const identity = {
    provider,
    executable,
    realPath: target,
    fingerprint: before,
    environment: invocationEnvironment,
    version,
    versionOutputHash: needsVersionCheck ? sha256(result.stdout) : null,
    executableHash,
  };
  return {
    outcome: "identified",
    identity: { ...identity, identityHash: providerCliIdentityHash(identity) },
  };
}
