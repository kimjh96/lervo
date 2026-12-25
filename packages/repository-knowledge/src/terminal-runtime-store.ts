import { randomBytes } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, resolve } from "node:path";
import {
  hostTerminalRuntimeNeedsMaterialization,
  type TerminalRuntimePublicationAuthority,
} from "./terminal-runtime-store-health.js";
import {
  assertHostTerminalRuntimeParents,
  assertPrivateTerminalRuntimePath,
  verifyPrivateTerminalRuntimeArtifact,
} from "./terminal-runtime-store-trust.js";
import { sha256 } from "./integrity.js";
import { terminalRuntimeAssetBindings } from "./terminal-runtime-assets.js";
import { terminalRuntimeManifest } from "./terminal-runtime-manifest.js";
import {
  TERMINAL_HOOK_RUNTIME_MAXIMUM_BYTES,
  type TerminalRuntimeAsset,
  type TerminalRuntimeMember,
} from "./terminal-integration-contract.js";
import { terminalRuntimeMembersMatch } from "./terminal-runtime-members.js";
import { safeOptionalText } from "./terminal-integration-files.js";
import { acquireTerminalRuntimeStoreLock } from "./terminal-runtime-store-lock.js";
import {
  readTerminalRuntimePointer,
  type TerminalRuntimePointer,
  sameTerminalRuntimeCapabilities,
  validTerminalRuntimeCapabilities,
} from "./terminal-runtime-store-paths.js";

async function privateDirectory(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const stat = await lstat(path);
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    (process.platform !== "win32" && stat.uid !== process.getuid!())
  )
    throw new Error("Unsafe terminal runtime store.");
  await chmod(path, 0o700);
}

async function directoryExists(path: string): Promise<boolean> {
  try {
    const stat = await lstat(path);
    return stat.isDirectory() && !stat.isSymbolicLink();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/**
 * Another writer can replace or remove the pointer meanwhile. Only a pointer that names a
 * directory that is there lets the other runtime directories go: with none to read, or one
 * naming a directory that is gone, a reader may still name any of them, so all are kept.
 */
async function pruneHostTerminalRuntimeStore(store: string): Promise<void> {
  const read = await readTerminalRuntimePointer(store).catch(() => null);
  const current =
    read !== null && (await directoryExists(resolve(store, read.directory))) ? read : null;
  for (const name of await readdir(store))
    if (
      (current !== null &&
        /^[a-f0-9]{16}(?:-repair-[a-f0-9]{16})?$/u.test(name) &&
        name !== current.directory &&
        name !== current.predecessor?.directory) ||
      name.startsWith(".stage-") ||
      /^\.(?:current|unavailable|repair)-[0-9]+\.tmp$/u.test(name)
    )
      await rm(resolve(store, name), { recursive: true, force: true });
  await rm(resolve(store, "repair.json"), { force: true });
  await rm(resolve(store, "unavailable.json"), { force: true });
  await rm(resolve(store, ".pending.json"), { force: true });
}

export async function materializeHostTerminalRuntime(input: {
  store: string;
  runtimeContent: string;
  assets: readonly TerminalRuntimeAsset[];
  /** The files the runtime loads beside itself, exactly the set its banner declares. */
  members?: readonly TerminalRuntimeMember[];
  publisher?: string;
  /** What the runtime can do, recorded in the pointer that names it; none when omitted. */
  capabilities?: readonly string[];
  authority?: TerminalRuntimePublicationAuthority;
  failureInjector?: (checkpoint: "staged" | "published" | "pointed") => void | Promise<void>;
}): Promise<"current" | "materialized" | "busy"> {
  const contentHash = sha256(input.runtimeContent);
  const members = input.members ?? [];
  if (
    !input.runtimeContent.startsWith("#!/usr/bin/env node\n") ||
    Buffer.byteLength(input.runtimeContent) > TERMINAL_HOOK_RUNTIME_MAXIMUM_BYTES ||
    !terminalRuntimeMembersMatch(input.runtimeContent, members)
  )
    throw new Error("Invalid host terminal runtime.");
  terminalRuntimeAssetBindings(input.assets);
  const capabilities = [...(input.capabilities ?? [])];
  if (!validTerminalRuntimeCapabilities(capabilities))
    throw new Error("Invalid host terminal runtime capabilities.");
  await assertHostTerminalRuntimeParents(input.store);
  await privateDirectory(input.store);
  await assertHostTerminalRuntimeParents(input.store);
  const release = await acquireTerminalRuntimeStoreLock(input.store);
  if (release === null) return "busy";
  let stage: string | null = null;
  let pointerStage: string | null = null;
  try {
    if (
      input.authority === "repair" &&
      !(await hostTerminalRuntimeNeedsMaterialization(
        input.store,
        contentHash,
        "pointer",
        "repair",
        capabilities,
      ))
    )
      return "current";
    const publisher = await realpath(input.publisher ?? process.execPath);
    const previous = await readTerminalRuntimePointer(input.store).catch(() => null);
    await rm(resolve(input.store, ".pending.json"), { force: true });
    await writeFile(
      resolve(input.store, ".pending.json"),
      `${JSON.stringify({ schemaVersion: 1, contentHash })}\n`,
      { mode: 0o600, flag: "wx" },
    );
    let directory =
      previous?.contentHash === contentHash ? previous.directory : contentHash.slice(7, 23);
    let target = resolve(input.store, directory);
    const manifest = terminalRuntimeManifest(input.runtimeContent, input.assets, 3);
    const existingValid =
      (await directoryExists(target)) && (await verifyPrivateTerminalRuntimeArtifact(target));
    const existingManifest = existingValid
      ? (await safeOptionalText(resolve(target, "runtime-v2.json")))!.content
      : null;
    if (existingManifest !== null && JSON.parse(existingManifest).contentHash !== contentHash)
      throw new Error("The host terminal runtime hash prefix collides with an existing artifact.");
    const valid = existingManifest === manifest;
    if (!valid) {
      stage = await mkdtemp(resolve(input.store, ".stage-"));
      await chmod(stage, 0o700);
      for (const [path, content] of [
        ["runtime-v2.mjs", input.runtimeContent],
        ["runtime-v2.json", manifest],
        ...input.assets.map((asset) => [asset.path, asset.content] as const),
        ...members.map((member) => [member.path, member.content] as const),
      ] as const) {
        await privateDirectory(dirname(resolve(stage, path)));
        await writeFile(resolve(stage, path), content, { mode: 0o600 });
      }
      await input.failureInjector?.("staged");
      // Never remove a directory that a reader's pointer can still name.
      if (
        await lstat(target).then(
          () => true,
          (error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return false;
            throw error;
          },
        )
      ) {
        directory = `${contentHash.slice(7, 23)}-repair-${randomBytes(8).toString("hex")}`;
        target = resolve(input.store, directory);
      }
      await rename(stage, target);
      stage = null;
      await input.failureInjector?.("published");
    }
    const pointerTrusted = await assertPrivateTerminalRuntimePath(
      resolve(input.store, "current.json"),
      "file",
    ).then(
      () => true,
      () => false,
    );
    if (
      previous?.directory !== directory ||
      previous?.publisher !== publisher ||
      !sameTerminalRuntimeCapabilities(previous?.capabilities, capabilities) ||
      !pointerTrusted
    ) {
      const pointer: TerminalRuntimePointer = {
        schemaVersion: 1,
        directory,
        contentHash,
        publisher,
        predecessor:
          previous === null
            ? null
            : previous.directory === directory
              ? previous.predecessor
              : { directory: previous.directory, contentHash: previous.contentHash },
        ...(capabilities.length === 0 ? {} : { capabilities }),
      };
      pointerStage = resolve(input.store, `.current-${process.pid}.tmp`);
      await writeFile(pointerStage, `${JSON.stringify(pointer)}\n`, { mode: 0o600, flag: "wx" });
      await rename(pointerStage, resolve(input.store, "current.json"));
      pointerStage = null;
    }
    await input.failureInjector?.("pointed");
    await pruneHostTerminalRuntimeStore(input.store);
    return previous?.contentHash === contentHash && valid ? "current" : "materialized";
  } finally {
    if (stage !== null) await rm(stage, { recursive: true, force: true });
    if (pointerStage !== null) await rm(pointerStage, { force: true });
    await release();
  }
}
