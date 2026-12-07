import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { ESLint, RuleTester } from "eslint";
import ts from "typescript";
import tseslint from "typescript-eslint";
import { afterAll, describe, expect, it } from "vitest";

import { noAnyProviderSchemaRule } from "../lib/eslint-provider-schema-any-rule.mjs";

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

// A self-contained project: the brand, a schema boundary, and a request that carries a schema.
const root = mkdtempSync(join(tmpdir(), "lervo-provider-schema-any-"));
writeFileSync(
  join(root, "tsconfig.json"),
  JSON.stringify({ compilerOptions: { strict: true, noEmit: true }, include: ["*.ts"] }),
);
const prelude = `
type ProviderOutputSchema = { readonly __providerOutputSchema: true };
interface ProviderJsonRequest { responseContract: { schema: ProviderOutputSchema } }
declare function providerOutputSchema<T extends object>(schema: T): T & ProviderOutputSchema;
declare function send(schema: ProviderOutputSchema): void;
declare function query(request: ProviderJsonRequest): void;
declare function sendLater<T extends ProviderOutputSchema>(schema: T): void;
declare function log(value: unknown): void;
declare const loose: any;
declare const text: string;
`;
writeFileSync(join(root, "file.ts"), "");

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
    parserOptions: { project: "./tsconfig.json", tsconfigRootDir: root },
  },
});
const filename = join(root, "file.ts");
const invalid = (code) => ({
  code: prelude + code,
  filename,
  errors: [{ messageId: "anySchema" }],
});

ruleTester.run("no-any-provider-schema", noAnyProviderSchemaRule, {
  valid: [
    "send(providerOutputSchema({ type: 'object' }));",
    "log(loose);",
    "const value: string = loose;",
    "query({ responseContract: { schema: providerOutputSchema({ type: 'object' }) } });",
    "const options: { structuredOutputSchema?: ProviderOutputSchema; label: string } = { label: loose };",
  ].map((code) => ({ code: prelude + code, filename })),
  invalid: [
    invalid("send(loose);"),
    invalid("send(JSON.parse(text));"),
    invalid("sendLater(loose);"),
    invalid("query(loose);"),
    invalid("query({ responseContract: loose });"),
    invalid("query({ responseContract: { schema: loose } });"),
    invalid(
      "const options: { structuredOutputSchema?: ProviderOutputSchema } = { structuredOutputSchema: loose };",
    ),
    invalid("const schema: ProviderOutputSchema = loose;"),
    invalid("function build(): ProviderOutputSchema { return loose; }"),
    invalid("const build = (): ProviderOutputSchema => loose;"),
    invalid("let schema: ProviderOutputSchema | null = null; schema = loose;"),
  ],
});

// pli_17d60d2e: through a package's own tsconfig the rule read `dist` types, absent in CI's lint and
// possibly stale on a host, so CI passed an unbranded `JSON.parse` result in another package.
describe("the repository's provider schema lint", () => {
  const repositoryRoot = resolve(import.meta.dirname, "../../..");
  const parserOptions = async (path) => {
    const config = await new ESLint({ cwd: repositoryRoot }).calculateConfigForFile(
      resolve(repositoryRoot, path),
    );
    expect(config.rules["lervo-provider-schema/no-any-provider-schema"], path).toEqual([2]);
    return config.languageOptions.parserOptions;
  };

  it("reads production source through the root program, which resolves Lervo imports to source", async () => {
    for (const path of [
      "packages/repository-knowledge-runtime/src/index.ts",
      "apps/cli/src/bin.ts",
    ])
      expect(await parserOptions(path), path).toMatchObject({
        project: "./tsconfig.json",
        projectService: false,
      });
    const { config } = ts.readConfigFile(resolve(repositoryRoot, "tsconfig.json"), ts.sys.readFile);
    const { options } = ts.parseJsonConfigFileContent(config, ts.sys, repositoryRoot);
    const { resolvedModule } = ts.resolveModuleName(
      "@lervo/schemas",
      resolve(repositoryRoot, "packages/repository-knowledge-runtime/src/index.ts"),
      options,
      ts.sys,
    );
    expect(relative(repositoryRoot, resolvedModule?.resolvedFileName ?? "")).toBe(
      "packages/schemas/src/index.ts",
    );
  }, 60_000);

  // pli_92ecdf03: a hand-kept `ignores` of `apps/ade/**` left #1343's design system packages, which
  // the root exclude leaves out, under the root `project` beside their own project service, and
  // typescript-eslint refused 55 files.
  it("reads each file the root program leaves out through its own tsconfig", async () => {
    const { config } = ts.readConfigFile(resolve(repositoryRoot, "tsconfig.json"), ts.sys.readFile);
    expect(config.exclude.length).toBeGreaterThan(0);
    const { default: configs } = await import(
      pathToFileURL(resolve(repositoryRoot, "eslint.config.js")).href
    );
    const rootProgram = configs.find(({ name }) => name === "lervo/provider-schema-any");
    expect(rootProgram.ignores).toEqual(expect.arrayContaining(config.exclude));
    // The tsconfig's own exclude matching, so each file found is one the root program leaves out.
    const sources = (excluded) =>
      ts.sys
        .readDirectory(
          repositoryRoot,
          [".ts"],
          ["**/node_modules", "**/dist", ...excluded],
          ["apps/*/src/**/*", "packages/*/src/**/*"],
        )
        .map((path) => relative(repositoryRoot, path))
        .filter((path) => !path.endsWith(".d.ts"));
    const all = sources([]);
    for (const glob of config.exclude) {
      const kept = new Set(sources([glob]));
      const left = all.find((path) => !kept.has(path));
      expect(left, glob).toBeDefined();
      expect(await parserOptions(left), left).toMatchObject({ projectService: true });
    }
  }, 60_000);
});
