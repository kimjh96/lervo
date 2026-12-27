import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createIntl } from "react-intl";
import { describe, expect, it, vi } from "vitest";

// @ts-expect-error The catalog compiler is a plain build script without type declarations.
import { compileCatalog } from "../scripts/build-catalog.mjs";
// @ts-expect-error The catalog split is a plain build script without type declarations.
import { splitMessages, START_CATALOG } from "../scripts/catalog-split.mjs";
import { chooseLocale, type Messages, messagesFor, type ViewCatalog } from "../src/i18n/catalog";

/** The kinds of a compiled message's elements that need no plural rule or tag to format. */
const TYPE = { literal: 0, argument: 1 };

const root = join(import.meta.dirname, "..");
const compiledDirectory = join(root, "src/i18n/generated/en");

interface Split {
  catalogs: Record<string, string[]>;
  uncovered: { id: string; module: string | null }[];
}

/** Every interface source file's text. */
async function sources(directory = join(root, "src")): Promise<string[]> {
  const texts: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) texts.push(...(await sources(path)));
    else if (/\.tsx?$/u.test(entry.name)) texts.push(await readFile(path, "utf8"));
  }
  return texts;
}

/** The compiled catalogs in `directory`, as each one's file text by catalog name. */
async function compiledCatalogs(directory: string): Promise<Record<string, string>> {
  const catalogs: Record<string, string> = {};
  for (const name of (await readdir(directory)).sort())
    catalogs[name.replace(/\.json$/u, "")] = await readFile(join(directory, name), "utf8");
  return catalogs;
}

/** The message IDs each committed compiled catalog holds. */
async function committedIds(): Promise<Record<string, string[]>> {
  return Object.fromEntries(
    Object.entries(await compiledCatalogs(compiledDirectory)).map(([name, text]) => [
      name,
      Object.keys(JSON.parse(text) as object),
    ]),
  );
}

async function catalogIds(): Promise<string[]> {
  return Object.keys(JSON.parse(await readFile(join(root, "src/i18n/messages.en.json"), "utf8")));
}

describe("the message catalog", () => {
  it("keeps every compiled English catalog current", async () => {
    const directory = await mkdtemp(join(tmpdir(), "lervo-ade-catalog-"));
    try {
      await compileCatalog("en", directory);
      expect(
        await compiledCatalogs(compiledDirectory),
        "Run `pnpm --filter @lervo/ade generate` to recompile the catalogs.",
      ).toEqual(await compiledCatalogs(directory));
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("names every message with a static ID that the catalog defines and uses every entry", async () => {
    const catalog = await catalogIds();
    const text = (await sources()).join("\n");
    const used = new Set(
      [...text.matchAll(/\bid(?:=|: )"([a-z][\w.]*)"/gu)].map((match) => match[1] as string),
    );
    // Provider names come from the core's registry, so no message ID is built at run time.
    const built = [...text.matchAll(/\bid(?:=\{|: )`([^`]*)`/gu)].map((match) => match[1]);
    expect(built).toEqual([]);
    expect([...used].filter((id) => !catalog.includes(id))).toEqual([]);
    expect(catalog.filter((id) => !used.has(id))).toEqual([]);
  });

  it("falls back to English for a locale without a catalog", () => {
    expect(chooseLocale(["ko-KR", "en-US"])).toBe("en");
    expect(chooseLocale(["ko-KR"])).toBe("en");
    expect(Object.keys(messagesFor("ko"))).toContain("start.question");
  });

  it("names each wait by its activity, never with an ellipsis, Loading, or Please wait", async () => {
    const messages = JSON.parse(
      await readFile(join(root, "src/i18n/messages.en.json"), "utf8"),
    ) as Record<string, { defaultMessage: string }>;
    const vague = Object.entries(messages)
      .filter(([, message]) => /…|\.{3}|\bloading\b|\bplease wait\b/iu.test(message.defaultMessage))
      .map(([id]) => id);
    expect(vague, 'ADE design patterns, "Waiting": name the activity instead.').toEqual([]);
  });
});

describe("the catalogs the interface loads", () => {
  it("holds every message the start screen's modules use in the start catalog", async () => {
    const split = splitMessages(join(root, "src/main.tsx"), await catalogIds()) as Split;
    const committed = await committedIds();
    const start = new Set(committed[START_CATALOG]);
    expect(
      split.catalogs[START_CATALOG]?.filter((id) => !start.has(id)),
      "A start-screen module uses these; run `pnpm --filter @lervo/ade generate`.",
    ).toEqual([]);
  });

  it("holds every message in a catalog, and a view's own in the one that loads with it", async () => {
    const ids = await catalogIds();
    const split = splitMessages(join(root, "src/main.tsx"), ids) as Split;
    const committed = await committedIds();
    // A message outside every catalog: a lazily loaded module uses it without `withMessages`, or
    // nothing the interface loads uses it.
    expect(split.uncovered).toEqual([]);
    const held = new Set(Object.values(committed).flat());
    expect(ids.filter((id) => !held.has(id))).toEqual([]);
    for (const [view, used] of Object.entries(split.catalogs)) {
      const loaded = new Set([...(committed[START_CATALOG] ?? []), ...(committed[view] ?? [])]);
      expect(
        used.filter((id) => !loaded.has(id)),
        `the ${view} catalog`,
      ).toEqual([]);
    }
    // Each view named by `withMessages` has a compiled catalog, and nothing else has.
    expect(Object.keys(committed).sort()).toEqual(Object.keys(split.catalogs).sort());
  });

  it("adds a view's messages before it hands the view over, with nothing rendering again", async () => {
    const missing: string[] = [];
    const loadedIds = new Set<string>();
    const compiled = await compiledCatalogs(compiledDirectory);
    const views = Object.keys(compiled).filter((name) => name !== START_CATALOG) as ViewCatalog[];
    expect(views).not.toEqual([]);
    for (const view of views) {
      // Each view loads into an interface that has only started, since two views may name one
      // message, and an intl made before it loads, as the application's is, reads its messages.
      vi.resetModules();
      const started = await import("../src/i18n/catalog");
      const intl = createIntl({
        locale: "en",
        messages: started.messagesFor("en"),
        onError: (error) => missing.push(error.message),
      });
      const text = compiled[view] ?? "{}";
      // A message of text and arguments, which formats with a value for each argument.
      const simple = Object.entries(JSON.parse(text) as Messages).find(([, elements]) =>
        elements.every(({ type }) => type === TYPE.literal || type === TYPE.argument),
      );
      if (simple === undefined) throw new Error(`The ${view} catalog has no simple message.`);
      const [id, elements] = simple;
      const values = Object.fromEntries(
        elements.flatMap((element) => (element.type === TYPE.argument ? [[element.value, 1]] : [])),
      );
      expect(started.messagesFor("en")[id], `${id} before ${view} loads`).toBeUndefined();
      const loaded = await started.withMessages(view, () => Promise.resolve(view));
      expect(loaded).toBe(view);
      expect(intl.formatMessage({ id }, values)).not.toBe(id);
      for (const held of Object.keys(started.messagesFor("en"))) loadedIds.add(held);
    }
    expect(missing).toEqual([]);
    expect([...loadedIds].sort()).toEqual((await catalogIds()).sort());
  });
});

describe("the catalog split", () => {
  /** An interface in a temporary directory, by each module's source. */
  async function split(modules: Record<string, string>, ids: string[]): Promise<Split> {
    const directory = await mkdtemp(join(tmpdir(), "lervo-ade-catalog-split-"));
    try {
      await mkdir(join(directory, "feature"));
      for (const [name, source] of Object.entries(modules))
        await writeFile(join(directory, name), source);
      const result = splitMessages(join(directory, "main.ts"), ids) as Split;
      return {
        catalogs: result.catalogs,
        uncovered: result.uncovered.map(({ id, module }) => ({
          id,
          module: module === null ? null : module.slice(directory.length + 1),
        })),
      };
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  const view: ViewCatalog = "conversation";
  const modules = {
    "main.ts": `
      import { shown } from "./feature";
      import type { Shape } from "./typed";
      import "./style.css";
      const load = () => withMessages("${view}", () => import("./feature/view"));
      export const first: Shape = { id: "start.first", shown, load };`,
    "feature/index.ts": `export { shown } from "./shown";`,
    "feature/shown.tsx": `export const shown = <FormattedMessage id="start.shown" />;`,
    "feature/view.ts": `
      import { shown } from "./shown";
      import { deep } from "./deep";
      export const view = [{ id: "view.own" }, shown, deep, () => import("./late")];`,
    "feature/deep.ts": `export const deep = { id: "view.deep" };`,
    "feature/late.ts": `export const late = { id: "late.own" };`,
    "typed.ts": `export interface Shape { id: string } export const never = { id: "typed.only" };`,
  };

  it("gives the start catalog what static imports reach and each view what it adds", async () => {
    const { catalogs } = await split(modules, [
      "start.first",
      "start.shown",
      "view.deep",
      "view.own",
    ]);
    expect(catalogs).toEqual({
      [START_CATALOG]: ["start.first", "start.shown"],
      [view]: ["view.deep", "view.own"],
    });
  });

  it("reports a message that no catalog can hold", async () => {
    const { uncovered } = await split(modules, ["late.own", "typed.only", "unused"]);
    expect(uncovered).toEqual([
      // Loaded on first use without `withMessages`, so nothing brings its messages.
      { id: "late.own", module: "feature/late.ts" },
      // Named only by a module that a type-only import never loads, and by no module at all.
      { id: "typed.only", module: null },
      { id: "unused", module: null },
    ]);
  });

  it("stops at a relative import it cannot follow", async () => {
    await expect(split({ "main.ts": `import { gone } from "./gone";` }, [])).rejects.toThrow(
      /gone, which is no file/u,
    );
  });
});
