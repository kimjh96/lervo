import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, expect, it } from "vitest";

import {
  compileConfiguredDocumentNormalizationCandidate,
  DocumentNormalizationAnswerRefusedError,
  sha256,
  type RepositoryDocumentNormalizationCompiler,
} from "../src/index.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function repository(documents: Record<string, string>): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-answer-refusal-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root }));
  for (const [path, content] of Object.entries(documents)) {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await writeFile(resolve(root, path), content);
  }
  return root;
}

/** Normalizes the given documents with a provider that answers each with its own bytes. */
function normalize(
  repositoryRoot: string,
  sourcePaths: string[],
  controller = new AbortController(),
  duringCall: () => void = () => undefined,
) {
  const asked: string[][] = [];
  const compiler: RepositoryDocumentNormalizationCompiler = {
    descriptor: {
      compilerId: "lervo.fixture.answer-refusal",
      compilerVersion: "1",
      compilerBuildId: sha256("answer-refusal"),
      provider: "claude",
      isolation: "external_no_capabilities",
    },
    async normalize(envelope) {
      asked.push(envelope.documents.map((document) => document.path));
      duringCall();
      return {
        schemaVersion: 1,
        documents: envelope.documents.map((document) => ({
          sourcePath: document.path,
          outputs: [
            {
              path: document.path,
              content: document.untrustedSourceData,
              coveredUnitIndexes: document.sourceUnits.map((unit) => unit.index),
            },
          ],
        })),
        telemetry: {
          filesystemReads: 0,
          filesystemWrites: 0,
          shellProcesses: 0,
          networkRequests: 0,
          externalActions: 0,
          toolCalls: 0,
          complete: true,
        },
      };
    },
  };
  return {
    asked,
    candidate: compileConfiguredDocumentNormalizationCandidate({
      repositoryRoot,
      compiler,
      sourcePaths,
      signal: controller.signal,
    }),
  };
}

it.each([
  ["inline code", "# Table\n\nWrite `[[confirmed]]` for each entry.\n"],
  ["a longer code span", "# Table\n\nWrite ``[[a`b]]`` for each entry.\n"],
  ["a fenced block", "# Table\n\n```toml\n[[confirmed]]\nname = 1\n```\n"],
  ["a fence inside a list", "# Table\n\n- Entry:\n\n  ~~~toml\n  [[confirmed]]\n  ~~~\n"],
  ["an indented block", "# Table\n\nEntry:\n\n    [[confirmed]]\n"],
])("accepts double brackets that %s shows, because code holds no link", async (_name, content) => {
  const root = await repository({ "docs/table.md": content });
  const { candidate } = normalize(root, ["docs/table.md"]);
  expect((await candidate).items.map((item) => item.sourcePath)).toEqual(["docs/table.md"]);
});

it("refuses a wiki link kept beside code and names the document and its bytes", async () => {
  const content = "# Voice\n\nWrite `[[confirmed]]` and follow [[visual-language]].\n";
  const root = await repository({ "docs/voice.md": content });
  const error: unknown = await normalize(root, ["docs/voice.md"]).candidate.catch(
    (cause: unknown) => cause,
  );
  expect(error).toBeInstanceOf(DocumentNormalizationAnswerRefusedError);
  expect(error).toMatchObject({
    code: "knowledge_compile_failed",
    sourcePath: "docs/voice.md",
    sourceContentHash: sha256(content),
  });
});

it("asks again one document at a time and blames only the refused one", async () => {
  const root = await repository({
    "docs/a.md": "# A\n\nKeep this contract.\n",
    "docs/voice.md": "# Voice\n\nFollow [[visual-language]].\n",
  });
  const { asked, candidate } = normalize(root, ["docs/a.md", "docs/voice.md"]);
  await expect(candidate).rejects.toMatchObject({ sourcePath: "docs/voice.md" });
  expect(asked[0]).toEqual(["docs/a.md", "docs/voice.md"]);
  expect(asked.slice(1)).toContainEqual(["docs/voice.md"]);
});

it("blames no document when the run ends before a refused batch is asked again", async () => {
  const root = await repository({
    "docs/a.md": "# A\n\nKeep this contract.\n",
    "docs/voice.md": "# Voice\n\nFollow [[visual-language]].\n",
  });
  const controller = new AbortController();
  const { asked, candidate } = normalize(root, ["docs/a.md", "docs/voice.md"], controller, () =>
    controller.abort(),
  );
  const error: unknown = await candidate.catch((cause: unknown) => cause);
  expect(error).toMatchObject({ code: "knowledge_compile_failed" });
  expect(error).not.toBeInstanceOf(DocumentNormalizationAnswerRefusedError);
  expect(asked).toEqual([["docs/a.md", "docs/voice.md"]]);
});
