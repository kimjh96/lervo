import { sha256 } from "./integrity.js";

/** The hash of a file's text without the content of its Lervo-managed blocks. */
export function userRegionHash(content: string): string {
  return sha256(
    content.replace(
      /<!-- lervo:begin\b[^>]*-->[\s\S]*?<!-- lervo:end\b[^>]*-->/gu,
      "<!-- lervo:managed-block -->",
    ),
  );
}
