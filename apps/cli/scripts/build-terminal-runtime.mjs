import { copyNativeRuntimeArtifacts } from "../../../scripts/shared/native-runtime-artifact.mjs";
import { nativeCasSourceHash } from "../../../scripts/shared/native-cas-artifact.mjs";
import { nativeFileSyncSourceHash } from "../../../scripts/shared/native-file-sync-artifact.mjs";
import { NODE_BUNDLE_TARGET } from "../../../scripts/shared/node-bundle-target.mjs";
import {
  TERMINAL_HOOK_RUNTIME_MAXIMUM_BYTES,
  TERMINAL_HOOK_LAUNCHER_MAXIMUM_BYTES,
  terminalRuntimeMembersBanner,
} from "@lervo/repository-knowledge";
import { copyFile, readFile, stat, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { build } from "esbuild";
import { knowledgeLedgerFoldRulesDefine } from "../../../scripts/distribution/lib/knowledge-ledger-fold-rules.mjs";
import { workLedgerFoldRulesDefine } from "../../../scripts/distribution/lib/work-ledger-fold-rules.mjs";
import { nodeSqliteBundlePlugin } from "../../../scripts/distribution/lib/node-sqlite-bundle.mjs";
import {
  terminalRuntimeValidationPlugin,
  terminalRuntimeValidatorMembers,
} from "../../../scripts/distribution/lib/terminal-runtime-validation.mjs";
import { normalizeGeneratedTextFile } from "../../../scripts/quality/lib/generated-text.mjs";

/**
 * V8 keeps a module's source for the life of the process, and one character above Latin-1 makes
 * it keep all of it at two bytes a character: each context server process and lane held the 8 MB
 * runtime as a 16 MB string. esbuild's ASCII charset escapes strings and templates but leaves
 * regular expression literals as written, so their characters are escaped here, one UTF-16 code
 * unit at a time. `\uXXXX` matches the same character in a pattern, a surrogate pair of them
 * matches one code point under the `u` flag, and in a string it is the same value.
 */
async function escapeRegularExpressionText(path) {
  const source = await readFile(path, "utf8");
  const escaped = source.replace(/[^\x00-\x7f]/gu, (character) =>
    Array.from(
      { length: character.length },
      (_, index) => `\\u${character.charCodeAt(index).toString(16).padStart(4, "0")}`,
    ).join(""),
  );
  if (escaped !== source) await writeFile(path, escaped);
}

/** The generated map of every schema's validator, which the runtime loads per schema instead. */
const COMPLETE_VALIDATOR_MAP = /packages\/schemas\/dist\/generated\/validators\.js$/u;
/** The coordinate check against every version, whose cost grows with each one (ADR-0503). */
const EVERY_VERSION_COORDINATE_CHECK = /packages\/schemas\/dist\/coordinate-data-validation\.js$/u;

/**
 * Produces stable launcher bytes and a host bundle whose identity also binds native assets and
 * the validator members it loads beside itself. The members must already be in
 * `outputDirectory` (`buildRepositoryRuntimeValidators`); the result names them.
 */
export async function buildTerminalRuntime({ repositoryRoot, cliRoot, outputDirectory }) {
  const members = await terminalRuntimeValidatorMembers(repositoryRoot, outputDirectory);
  await copyNativeRuntimeArtifacts(
    {
      syncDirectory: resolve(repositoryRoot, "packages/filesystem-durability/dist/native"),
      casDirectory: resolve(repositoryRoot, "packages/cas/dist/native"),
    },
    outputDirectory,
    {
      required: process.platform === "darwin",
      expectedSyncHash: await nativeFileSyncSourceHash(repositoryRoot),
      expectedCasHash: await nativeCasSourceHash(repositoryRoot),
    },
  );

  const nativeIdentity = createHash("sha256");
  for (const name of [
    "cas-io-darwin.node",
    "cas-io.json",
    "file-sync-darwin.node",
    "file-sync.json",
  ]) {
    const content = await readFile(resolve(outputDirectory, "native", name)).catch((error) => {
      if (error.code === "ENOENT" && process.platform !== "darwin") return Buffer.alloc(0);
      throw error;
    });
    nativeIdentity.update(name).update(content);
  }
  const nativeDigest = nativeIdentity.digest("hex");

  const hookResult = await build({
    absWorkingDir: repositoryRoot,
    entryPoints: ["apps/cli/src/terminal-hook-bin.ts"],
    outfile: resolve(outputDirectory, "terminal-hook.js"),
    bundle: true,
    define: {
      ...(await knowledgeLedgerFoldRulesDefine(build, repositoryRoot)),
      ...(await workLedgerFoldRulesDefine(build, repositoryRoot)),
    },
    minify: true,
    // ASCII, escaping every other character: see `escapeRegularExpressionText` below.
    charset: "ascii",
    banner: {
      js:
        `// Host native inventory: ${nativeDigest}\n` +
        `${terminalRuntimeMembersBanner(members)}\n` +
        'import { createRequire as __lervoCreateRequire } from "node:module"; var require = __lervoCreateRequire(import.meta.url);',
    },
    format: "esm",
    legalComments: "none",
    logLevel: "silent",
    mainFields: ["module", "main"],
    metafile: true,
    platform: "node",
    plugins: [terminalRuntimeValidationPlugin(repositoryRoot, members), nodeSqliteBundlePlugin],
    target: NODE_BUNDLE_TARGET,
  });

  // ADR-0857: the runtime loads each schema's validator from its member, never the complete map.
  const bundled = (pattern) =>
    Object.values(hookResult.metafile.outputs).some((output) =>
      Object.entries(output.inputs).some(
        ([path, input]) => input.bytesInOutput > 0 && pattern.test(path),
      ),
    );
  if (bundled(COMPLETE_VALIDATOR_MAP))
    throw new Error("The complete schema validator map entered the hook bundle.");
  if (bundled(EVERY_VERSION_COORDINATE_CHECK))
    throw new Error("The coordinate check against every version entered the hook bundle.");

  // ADR-0542: transcript parsing belongs to the resident, never to the hook runtime.
  const residentSkillInputs = Object.values(hookResult.metafile.outputs).flatMap((output) =>
    Object.entries(output.inputs)
      .filter(
        ([path, input]) =>
          input.bytesInOutput > 0 &&
          /repository-knowledge-runtime\/(?:src|dist)\/(?:terminal-installed-skills|terminal-skill-(?:stage|transcript(?:-adapters)?))\.[jt]s$/u.test(
            path,
          ),
      )
      .map(([path]) => path),
  );
  if (residentSkillInputs.length > 0)
    throw new Error(
      `Resident skill parsing entered the hook bundle: ${residentSkillInputs.join(", ")}`,
    );

  await escapeRegularExpressionText(resolve(outputDirectory, "terminal-hook.js"));
  await normalizeGeneratedTextFile(resolve(outputDirectory, "terminal-hook.js"));
  const runtimeBytes = await readFile(resolve(outputDirectory, "terminal-hook.js"));
  if (runtimeBytes.some((byte) => byte > 0x7f))
    throw new Error("dist/terminal-hook.js holds a non-ASCII byte; its source would double in V8.");
  const runtimeHash = `sha256:${createHash("sha256").update(runtimeBytes).digest("hex")}`;

  await copyFile(
    resolve(cliRoot, "src/terminal-hook-launcher.mjs"),
    resolve(outputDirectory, "terminal-hook-launcher.mjs"),
  );
  if (
    (await stat(resolve(outputDirectory, "terminal-hook-launcher.mjs"))).size >
    TERMINAL_HOOK_LAUNCHER_MAXIMUM_BYTES
  )
    throw new Error(`The terminal launcher exceeds ${TERMINAL_HOOK_LAUNCHER_MAXIMUM_BYTES} bytes.`);
  const terminalHookBytes = (await stat(resolve(outputDirectory, "terminal-hook.js"))).size;
  if (terminalHookBytes > TERMINAL_HOOK_RUNTIME_MAXIMUM_BYTES)
    throw new Error(
      `dist/terminal-hook.js is ${terminalHookBytes} bytes, above the ${TERMINAL_HOOK_RUNTIME_MAXIMUM_BYTES}-byte terminal hook runtime budget.`,
    );

  return {
    contentHash: runtimeHash,
    metafile: hookResult.metafile,
    members: members.map(({ path }) => path),
  };
}
