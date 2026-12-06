// Writes the generated design outputs. A test fails when the committed outputs are stale.
import { realpathSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { renderMotion, renderSizes, renderTokenCss } from "./design-tokens.mjs";
import { missingFiles } from "./named-files.mjs";
import { ADE_ROOT, readTokens, TOKEN_OUTPUTS } from "./token-file.mjs";

const RENDERERS = { css: renderTokenCss, motion: renderMotion, sizes: renderSizes };

/**
 * Writes every output under `root` from its token file. It writes only over outputs that exist, so
 * a moved output fails here instead of a new file appearing where nothing reads it (ADR-0742).
 */
export async function buildTokens(root) {
  const tokens = await readTokens(root, "token build");
  const missing = await missingFiles(root, Object.values(TOKEN_OUTPUTS), "token build");
  if (missing.length > 0) throw new Error(missing.join("\n"));
  for (const [output, file] of Object.entries(TOKEN_OUTPUTS))
    await writeFile(join(root, file), RENDERERS[output](tokens));
}

// `import.meta.main` is undefined on Node 22.13, the engine floor, so compare the entry path instead.
// Node loads the entry through its real path, so a symlinked path such as macOS /var still matches.
if (
  process.argv[1] !== undefined &&
  realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
)
  await buildTokens(ADE_ROOT);
