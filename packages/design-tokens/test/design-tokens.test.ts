import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { describe, expect, it } from "vitest";

// @ts-expect-error The token renderer is a plain build script without type declarations.
import { renderMotion, renderSizes, renderTokenCss, resolve } from "../scripts/design-tokens.mjs";
// @ts-expect-error The token build is a plain build script without type declarations.
import { buildTokens } from "../scripts/build-tokens.mjs";
import {
  missingFile,
  PACKAGE_ROOT,
  TOKEN_FILE,
  TOKEN_OUTPUTS,
  // @ts-expect-error The token file reader is a plain build script without type declarations.
} from "../scripts/token-file.mjs";

const read = (path: string) => readFile(join(PACKAGE_ROOT, path), "utf8");

describe("design tokens", () => {
  it("keeps the generated stylesheet, motion durations, and sizes current", async () => {
    const tokens = JSON.parse(await read(TOKEN_FILE)) as unknown;
    const hint =
      "Run `pnpm --filter @lervo/design-tokens generate` to regenerate the design outputs.";
    expect(await read(TOKEN_OUTPUTS.css), hint).toBe(renderTokenCss(tokens));
    expect(await read(TOKEN_OUTPUTS.motion), hint).toBe(renderMotion(tokens));
    expect(await read(TOKEN_OUTPUTS.sizes), hint).toBe(renderSizes(tokens));
  });

  it("writes the outputs when the build script runs as a command", async () => {
    // On Node 22.13, the engine floor, `import.meta.main` is undefined, and the command wrote nothing.
    const copy = await mkdtemp(join(tmpdir(), "design-tokens-"));
    try {
      for (const script of ["build-tokens", "design-tokens", "token-file"])
        await cp(
          join(PACKAGE_ROOT, "scripts", `${script}.mjs`),
          join(copy, "scripts", `${script}.mjs`),
        );
      await cp(join(PACKAGE_ROOT, TOKEN_FILE), join(copy, TOKEN_FILE));
      for (const output of Object.values<string>(TOKEN_OUTPUTS)) {
        await cp(join(PACKAGE_ROOT, output), join(copy, output));
        await writeFile(join(copy, output), "stale\n");
      }
      await promisify(execFile)(process.execPath, [join(copy, "scripts", "build-tokens.mjs")]);
      for (const output of Object.values<string>(TOKEN_OUTPUTS))
        expect(await readFile(join(copy, output), "utf8"), output).toBe(await read(output));
    } finally {
      await rm(copy, { recursive: true, force: true });
    }
  });

  it("resolves aliases to primitives and keeps primitives out of the stylesheet", async () => {
    const tokens = JSON.parse(await read(TOKEN_FILE)) as unknown;
    expect(resolve(tokens, "{palette.blue.600}")).toBe("#3A64D8");
    expect(resolve(tokens, { fontWeight: "{font.weight.medium}" })).toEqual({ fontWeight: 500 });
    expect(() => resolve(tokens, "{palette.nowhere}")).toThrow("Unknown token alias");
    const css = await read(TOKEN_OUTPUTS.css);
    expect(css).not.toContain("--palette-");
    expect(css).not.toMatch(/\{[a-z]+\./u);
  });

  it("gives every semantic color both modes; primitives have one value", async () => {
    const missing: string[] = [];
    const visit = (group: Record<string, unknown>, path: string[]) => {
      for (const [key, value] of Object.entries(group)) {
        if (key.startsWith("$") || value === null || typeof value !== "object") continue;
        const token = value as {
          $type?: string;
          $extensions?: Record<string, Record<string, unknown>>;
        };
        if (token.$type === "color") {
          const modes = token.$extensions?.["dev.lervo.modes"];
          if (modes?.light === undefined || modes.dark === undefined)
            missing.push([...path, key].join("."));
        } else visit(value as Record<string, unknown>, [...path, key]);
      }
    };
    const { palette: _primitives, ...semantic } = JSON.parse(await read(TOKEN_FILE)) as Record<
      string,
      unknown
    >;
    visit(semantic, []);
    expect(missing).toEqual([]);
  });

  it("lets every OS setting override win over the OS dark block", async () => {
    // The dark block is `:root:not([data-theme="light"])`; a bare `:root` override loses to it,
    // which left increased contrast and reduced transparency without effect in dark mode.
    const css = await read(TOKEN_OUTPUTS.css);
    const settings = [
      ...css.matchAll(/@media ([^{]*prefers-(?:contrast|reduced-[a-z]+)[^{]*)\{\s*([^{]+)\{/gu),
    ];
    expect(settings.length).toBe(5);
    for (const [, query = "", selector = ""] of settings) {
      const applies = selector.trim();
      const dark = query.includes("prefers-color-scheme: dark") || applies.includes("dark");
      const light = !dark && query.includes("prefers-contrast");
      if (light) expect(applies, query).toBe(":root");
      else
        expect(applies, query).toMatch(
          /:root:not\(\[data-theme="light"\]\)|\[data-theme="dark"\]/u,
        );
    }
  });

  it("makes every glass layer opaque and every moving duration instant from the tokens", async () => {
    const css = await read(TOKEN_OUTPUTS.css);
    const block = (query: string) =>
      css.slice(css.indexOf(query), css.indexOf("}\n}", css.indexOf(query)));
    const transparency = block("@media (prefers-reduced-transparency: reduce)");
    expect(transparency).toContain("--color-surface-floating: var(--color-surface-opaque);");
    expect(transparency).toContain("--glass-tint-color: var(--color-surface-opaque);");
    expect(transparency).toContain("--glass-overlay-blur: 0px;");
    expect(transparency).not.toContain("--glass-veil");
    const motion = block("@media (prefers-reduced-motion: reduce)");
    for (const name of ["change", "enter", "leave"])
      expect(motion).toContain(`--motion-duration-${name}: 0ms;`);
    expect(motion).not.toContain("--motion-duration-color");
  });

  it("refuses a shadow token of none in any mode, which voids a list that names it", async () => {
    // `inset 0 0 0 1px …, var(--shadow-raised)` dropped its ring in dark while raised was none.
    const tokens = JSON.parse(await read(TOKEN_FILE)) as {
      shadow: Record<string, { $value: string; $extensions?: Record<string, unknown> }>;
    };
    for (const [name, token] of Object.entries(tokens.shadow)) {
      const modes = (token.$extensions?.["dev.lervo.modes"] ?? {}) as Record<string, string>;
      for (const value of [token.$value, ...Object.values(modes)])
        expect(value.trim(), `shadow.${name}`).not.toBe("none");
    }
    const withNone = (mode: "dark" | "light") => {
      const copy = structuredClone(tokens);
      const raised = copy.shadow.raised!;
      raised.$extensions = {
        "dev.lervo.modes": {
          ...(raised.$extensions?.["dev.lervo.modes"] as object),
          [mode]: "none",
        },
      };
      return copy;
    };
    for (const mode of ["dark", "light"] as const)
      expect(() => renderTokenCss(withNone(mode)), mode).toThrow('never "none"');
  });

  it("fails the build when the token file or an output it writes is gone", async () => {
    // A moved output would otherwise reappear where nothing reads it (ADR-0742).
    const root = await mkdtemp(join(tmpdir(), "design-tokens-"));
    await expect(buildTokens(root)).rejects.toThrow(missingFile(TOKEN_FILE));
    await writeFile(join(root, TOKEN_FILE), await read(TOKEN_FILE));
    await expect(buildTokens(root)).rejects.toThrow(missingFile(TOKEN_OUTPUTS.css));
    await mkdir(join(root, "src", "motion"), { recursive: true });
    await mkdir(join(root, "src", "sizes"), { recursive: true });
    for (const file of Object.values(TOKEN_OUTPUTS) as string[])
      await writeFile(join(root, file), "");
    await buildTokens(root);
    expect(await readFile(join(root, TOKEN_OUTPUTS.css), "utf8")).toBe(
      await read(TOKEN_OUTPUTS.css),
    );
  });
});
