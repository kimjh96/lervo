import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  CATALOG,
  INTERFACE_SOURCES,
  REPOSITORY_ROOT,
  // @ts-expect-error The interface source list is a plain build script without type declarations.
} from "../scripts/interface-sources.mjs";

/** The design token package's generated stylesheet, which defines every token. */
const TOKEN_SOURCE = "packages/design-tokens/src/";

describe("custom properties", () => {
  it("defines every custom property a stylesheet reads, so a retired token cannot come back", async () => {
    // Defined: the generated tokens and any property a stylesheet or a component sets itself.
    const directories = [...(INTERFACE_SOURCES as string[]), CATALOG as string, TOKEN_SOURCE];
    const sources = (
      await Promise.all(
        directories.map(async (directory) =>
          (await readdir(join(REPOSITORY_ROOT, directory), { recursive: true })).map((entry) =>
            join(directory, String(entry)),
          ),
        ),
      )
    )
      .flat()
      .filter((path) => /\.(?:css|tsx?)$/u.test(path));
    const texts = await Promise.all(
      sources.map(
        async (path) => [path, await readFile(join(REPOSITORY_ROOT, path), "utf8")] as const,
      ),
    );
    const defined = new Set<string>();
    for (const [, text] of texts)
      for (const match of text.matchAll(/(--[\w-]+)"?\s*:|setProperty\("(--[\w-]+)"/gu))
        defined.add(match[1] ?? match[2] ?? "");
    const undefinedReads = texts
      .filter(([path]) => path.endsWith(".css"))
      .flatMap(([path, text]) =>
        [...text.matchAll(/var\((--[\w-]+)/gu)]
          .map((match) => match[1] ?? "")
          .filter((name) => !defined.has(name))
          .map((name) => `${path}: ${name}`),
      );
    // On 2026-12-04 the launch frame still read the retired `motion.duration.exit`.
    expect(undefinedReads).toEqual([]);
  });
});
