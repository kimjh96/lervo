import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

// @ts-expect-error The design path check is a plain build script without type declarations.
import {
  checkDesignPaths,
  DESIGN_PATH_SOURCES,
  exportedSubpaths,
  htmlPathViolations,
  stylesheetPathViolations,
} from "../scripts/check-design-paths.mjs";
// @ts-expect-error The interface source list is a plain build script without type declarations.
import { missingSource } from "../scripts/interface-sources.mjs";

const root = join(import.meta.dirname, "../../..");
const exported = await exportedSubpaths(root);
const check = (css: string, file: string): string[] =>
  stylesheetPathViolations(css, file, exported);

const byPath = (file: string, path: string) =>
  `${file}: ${path} names a design system file by its path; reach it by its package's name through a stylesheet it exports (ADR-0742)`;
const otherFolder = (file: string, path: string) =>
  `${file}: composes from ${path}, a file in another folder; a component's classes are not its public surface (ADR-0742)`;

describe("the design path check", () => {
  it("finds every stylesheet and HTML path reaching the packages by name", async () => {
    expect(await checkDesignPaths(root)).toEqual([]);
  });

  it("lets a stylesheet import a package's exported stylesheet, or its own folder's", () => {
    expect(check('@import "@lervo/ui/base.css";', "apps/ade/src/app/global.css")).toEqual([]);
    expect(
      check('@import url("@lervo/design-tokens/tokens.css");', "packages/ui/src/base.css"),
    ).toEqual([]);
    expect(
      check(".a { composes: b from './Card.module.css'; }", "packages/ui/src/Card/Card.module.css"),
    ).toEqual([]);
    expect(check(".a { composes: b; }", "apps/ade/src/features/a/view/A.module.css")).toEqual([]);
  });

  it("rejects an @import or composes that names a package file by a relative or source path", () => {
    const file = "apps/ade/src/app/global.css";
    expect(
      check(
        '@import "../../../../packages/ui/src/base.css";\n@import "/src/ui/base.css";\n' +
          ".a { composes: label from '../../../../packages/ui/src/WorkingLine/WorkingLine.module.css'; }",
        file,
      ),
    ).toEqual([
      byPath(file, "../../../../packages/ui/src/base.css"),
      byPath(file, "/src/ui/base.css"),
      byPath(file, "../../../../packages/ui/src/WorkingLine/WorkingLine.module.css"),
    ]);
    // One package reaches the other by its name too.
    expect(
      check('@import "../../design-tokens/src/tokens.css";', "packages/ui/src/base.css"),
    ).toEqual([byPath("packages/ui/src/base.css", "../../design-tokens/src/tokens.css")]);
  });

  it("reads a path written without quotes, in url() or an HTML attribute", () => {
    // On 2026-12-06 both forms passed with no finding while the build still loaded the file.
    const file = "apps/ade/src/app/global.css";
    expect(
      check(
        "@import url(../../../../packages/ui/src/base.css);\n@import url( /src/ui/base.css ) layer(ui);\n" +
          "@import url(@lervo/ui/src/base.css);\n@import url(@lervo/ui/base.css);",
        file,
      ),
    ).toEqual([
      byPath(file, "../../../../packages/ui/src/base.css"),
      byPath(file, "/src/ui/base.css"),
      `${file}: @lervo/ui/src/base.css is not in @lervo/ui's exports map; import a stylesheet it lists (ADR-0742)`,
    ]);
    const page = "apps/ade/index.html";
    expect(
      htmlPathViolations(
        "<link rel=stylesheet href=/src/ui/base.css>\n<script type=module src=../../packages/ui/src/index.ts></script>\n" +
          "<link rel=stylesheet href=/src/app/global.css>",
        page,
      ),
    ).toEqual([
      `${page}: <link> /src/ui/base.css points into the design system's source; link the ADE's own files (ADR-0742)`,
      `${page}: <script> ../../packages/ui/src/index.ts points into the design system's source; link the ADE's own files (ADR-0742)`,
    ]);
  });

  it("rejects a composes from another folder, inside a package or across packages", () => {
    const file = "packages/ui/src/Waiting/Waiting.module.css";
    expect(
      check(".a { composes: label from '../WorkingLine/WorkingLine.module.css'; }", file),
    ).toEqual([otherFolder(file, "../WorkingLine/WorkingLine.module.css")]);
    const feature = "apps/ade/src/features/a/view/A.module.css";
    expect(check(".a { composes: label from '@lervo/ui/base.css'; }", feature)).toEqual([
      otherFolder(feature, "@lervo/ui/base.css"),
    ]);
    expect(check(".a { composes: label from '../../b/view/B.module.css'; }", feature)).toEqual([
      otherFolder(feature, "../../b/view/B.module.css"),
    ]);
  });

  it("rejects an @import of a package stylesheet its exports map does not list", () => {
    const file = "apps/ade/src/app/global.css";
    expect(
      check(
        '@import "@lervo/ui/src/base.css";\n@import "@lervo/design-tokens/src/tokens.css";',
        file,
      ),
    ).toEqual([
      `${file}: @lervo/ui/src/base.css is not in @lervo/ui's exports map; import a stylesheet it lists (ADR-0742)`,
      `${file}: @lervo/design-tokens/src/tokens.css is not in @lervo/design-tokens's exports map; import a stylesheet it lists (ADR-0742)`,
    ]);
  });

  it("rejects an HTML link or script whose path is in src/ui/, src/design/, or a package", () => {
    const file = "apps/ade/index.html";
    const html =
      '<link rel="stylesheet" href="/src/ui/base.css" />\n' +
      '<link rel="stylesheet" href="/src/design/generated/tokens.css">\n' +
      '<script type="module" src="../../packages/ui/src/index.ts"></script>\n' +
      '<link rel="stylesheet" href="/node_modules/@lervo/ui/src/base.css" />\n' +
      '<link rel="stylesheet" href="/src/app/global.css" />\n' +
      '<script type="module" src="/src/main.tsx"></script>';
    const into = (tag: string, path: string) =>
      `${file}: <${tag}> ${path} points into the design system's source; link the ADE's own files (ADR-0742)`;
    expect(htmlPathViolations(html, file)).toEqual([
      into("link", "/src/ui/base.css"),
      into("link", "/src/design/generated/tokens.css"),
      into("script", "../../packages/ui/src/index.ts"),
      into("link", "/node_modules/@lervo/ui/src/base.css"),
    ]);
  });

  it("reads stylesheets and HTML in the ADE, both packages, and the catalog, and fails when one is gone", async () => {
    expect(DESIGN_PATH_SOURCES).toEqual([
      "apps/ade/",
      "packages/design-tokens/",
      "packages/ui/",
      "packages/catalog/",
    ]);
    const temporary = await mkdtemp(join(tmpdir(), "design-paths-"));
    for (const [folder, exports] of [
      ["packages/ui", { ".": "./src/index.ts", "./base.css": "./src/base.css" }],
      ["packages/design-tokens", { ".": "./src/index.ts", "./tokens.css": "./src/tokens.css" }],
    ] as const) {
      await mkdir(join(temporary, folder, "src/Card"), { recursive: true });
      await writeFile(join(temporary, folder, "package.json"), JSON.stringify({ exports }));
    }
    await expect(checkDesignPaths(temporary)).rejects.toThrow(missingSource("apps/ade/"));
    await mkdir(join(temporary, "apps/ade/src/app"), { recursive: true });
    await writeFile(join(temporary, "apps/ade/index.html"), '<link href="/src/ui/base.css">');
    await writeFile(
      join(temporary, "apps/ade/src/app/global.css"),
      '@import "@lervo/ui/src/base.css";',
    );
    await writeFile(
      join(temporary, "packages/ui/src/Card/Card.module.css"),
      ".a { composes: b from '../Mark/Mark.module.css'; }",
    );
    // The catalog's stylesheets are read too (ADR-0760).
    await expect(checkDesignPaths(temporary)).rejects.toThrow(missingSource("packages/catalog/"));
    await mkdir(join(temporary, "packages/catalog/src/Catalog"), { recursive: true });
    await writeFile(
      join(temporary, "packages/catalog/src/Catalog/Catalog.module.css"),
      '@import "../../../ui/src/base.css";',
    );
    expect(await checkDesignPaths(temporary)).toHaveLength(4);
  });
});
