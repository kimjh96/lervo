// A repository whose rules the owner stated into the store one at a time, each at a known moment,
// and a resident review cycle over it with a scripted provider.
import { execFile } from "node:child_process";
import { rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

import {
  openKnowledgeStoreStorage,
  openProjectStorage,
  type KnowledgeStoreStorage,
  type ProjectStorage,
} from "@lervo/project-storage";
import {
  KNOWLEDGE_RULE_ENDING_TASK,
  KNOWLEDGE_RULE_SURVEY_TASK,
  sha256,
  type StoredKnowledgeRuleProfile,
} from "@lervo/repository-knowledge";

import { writeKnowledge, type KnowledgeRuleScopeAsk } from "../src/index.js";
import { readKnowledgeRuleProfile } from "../src/knowledge-rule-changes.js";
import { runKnowledgeRuleReviewCycle } from "../src/knowledge-rule-review-cycle.js";
import { readKnowledgeStore } from "../src/knowledge-store.js";
import { migrateRulesToStore, storeCommandRepository } from "./rule-store-fixture.js";

const execute = promisify(execFile);

export const ruleId = (letter: string) => `rule_${letter.repeat(24)}`;
export const ruleText = (title: string, ...sentences: string[]) =>
  `# ${title}\n\n${sentences.join(" ")}\n`;

type Request = Parameters<KnowledgeRuleScopeAsk>[0]["request"];
type Answer = Awaited<ReturnType<KnowledgeRuleScopeAsk>>;

/** What the scripted provider says to each kind of question; an unscripted one fails the test. */
export interface ReviewScript {
  survey?: (request: Request) => unknown;
  pair?: (request: Request) => unknown;
  ending?: (request: Request) => unknown;
}

/** What a cycle reads instead of the project's own storage. */
export interface ReviewStorages {
  project?: (storage: ProjectStorage) => ProjectStorage;
  store?: (storage: KnowledgeStoreStorage) => KnowledgeStoreStorage;
}

/** `target` with one property read another way. */
export const reading = <T extends object>(target: T, name: keyof T, read: () => unknown): T =>
  new Proxy(target, {
    get: (own, key) => {
      if (key === name) return read();
      const value: unknown = Reflect.get(own, key);
      return typeof value === "function" ? value.bind(own) : value;
    },
  });

export interface ReviewScene {
  root: string;
  asked: Request[];
  state(rule: string, text: string, at: string): Promise<void>;
  /** Writes several rules as one version, as an import does. */
  imported(rules: Record<string, string>, at: string): Promise<void>;
  commit(at: string, subject: string, files: Record<string, string | null>): Promise<void>;
  cycle(
    script: ReviewScript,
    at: string,
    storages?: ReviewStorages,
  ): ReturnType<typeof runKnowledgeRuleReviewCycle>;
  profile(rule: string): Promise<StoredKnowledgeRuleProfile>;
  store<T>(use: (store: KnowledgeStoreStorage) => Promise<T>): Promise<T>;
}

export const DEFERRED = Symbol("deferred");
export const UNANSWERED = Symbol("failed");

export async function reviewScene(roots: string[], home: string): Promise<ReviewScene> {
  const root = await storeCommandRepository(roots, ruleText("A former rule file", "Keep it."));
  await migrateRulesToStore(root, new Map(), home);
  const asked: Request[] = [];
  let requests = 0;
  const store: ReviewScene["store"] = async (use) => {
    const storage = await openKnowledgeStoreStorage(root, { home });
    try {
      return await use(storage);
    } finally {
      await storage.close();
    }
  };
  const imported: ReviewScene["imported"] = (rules, at) =>
    store(async (storage) => {
      const written = Object.entries(rules).map(([itemId, text]) => {
        const bytes = new TextEncoder().encode(text);
        return { itemId, bytes, contentHash: sha256(bytes) };
      });
      requests += 1;
      const outcome = await writeKnowledge(storage, {
        request: {
          requestId: `kwr_${sha256(`${JSON.stringify(rules)}${requests}`).slice(7, 31)}`,
          origin: "owner",
          baseVersion: readKnowledgeStore(storage).version,
          afterRequestIds: [],
          changes: written.map(({ itemId, contentHash }) => ({
            itemId,
            kind: "owner_rule",
            contentHash,
          })),
        },
        contents: new Map(written.map(({ contentHash, bytes }) => [contentHash, bytes])),
        writer: "local",
        now: new Date(at),
      });
      if (outcome.outcome === "rejected") throw new Error(outcome.failureCode);
    });
  return {
    root,
    asked,
    store,
    imported,
    state: (rule, text, at) => imported({ [rule]: text }, at),
    commit: async (at, subject, files) => {
      for (const [path, text] of Object.entries(files))
        await (text === null ? rm(resolve(root, path)) : writeFile(resolve(root, path), text));
      const git = (...args: string[]) =>
        execute(
          "git",
          ["-C", root, "-c", "user.name=T", "-c", "user.email=t@lervo.invalid", ...args],
          { env: { ...process.env, GIT_COMMITTER_DATE: at, GIT_AUTHOR_DATE: at } },
        );
      await git("add", "-A", "--", ...Object.keys(files));
      await git("commit", "-q", "-m", subject);
    },
    cycle: async (script, at, storages = {}) => {
      const storage = await openProjectStorage(root);
      const ask: KnowledgeRuleScopeAsk = async ({ request }): Promise<Answer> => {
        const { task } = request as unknown as { task: string };
        const answer =
          task === KNOWLEDGE_RULE_SURVEY_TASK
            ? script.survey
            : task === KNOWLEDGE_RULE_ENDING_TASK
              ? script.ending
              : script.pair;
        if (answer === undefined)
          throw new Error(`The review asked ${task}, which nobody expected.`);
        const value = await answer(request);
        if (value === DEFERRED) return { status: "deferred" };
        asked.push(request);
        return value === UNANSWERED ? { status: "failed" } : { status: "answered", value };
      };
      try {
        return await runKnowledgeRuleReviewCycle(
          {
            storage: storages.project?.(storage) ?? storage,
            provider: "claude",
            signal: new AbortController().signal,
            liveWorkPending: async () => false,
            now: () => new Date(at),
          },
          {
            openStore: async (each) => {
              const opened = await openKnowledgeStoreStorage(each, { home });
              return storages.store?.(opened) ?? opened;
            },
            ask,
          },
        );
      } finally {
        await storage.close();
      }
    },
    profile: (rule) =>
      store((storage) => readKnowledgeRuleProfile(storage, readKnowledgeStore(storage), rule)),
  };
}
