import { createHash } from "node:crypto";

/**
 * A digest of the code `contents` bundles to, with everything it reaches in the built packages.
 * `external` names the packages whose code decides nothing about the fold.
 */
export async function foldRulesDigest(build, repositoryRoot, { contents, external = [] }) {
  const result = await build({
    absWorkingDir: repositoryRoot,
    bundle: true,
    external,
    format: "esm",
    legalComments: "none",
    logLevel: "silent",
    mainFields: ["module", "main"],
    minify: true,
    platform: "node",
    stdin: { contents, loader: "js", resolveDir: repositoryRoot },
    write: false,
  });
  return `sha256:${createHash("sha256").update(result.outputFiles[0].contents).digest("hex")}`;
}
