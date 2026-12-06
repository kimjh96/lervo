// Writes the generated design outputs. A test fails when the committed outputs are stale.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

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

if (import.meta.main) await buildTokens(ADE_ROOT);
