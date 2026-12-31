import { mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { DEGRADED_OWNER_RULES_LINE } from "../src/terminal-degraded-context.js";
import { afterEach, expect, it, vi } from "vitest";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { validateSchema } from "@lervo/schemas";
import {
  answeredFromCachedBaseSince,
  terminalCachedBaseNameDigest,
} from "../src/terminal-cached-base-turn.js";
import {
  formatTerminalCachedBase,
  keepTerminalCachedBase,
  terminalCachedBaseKey,
  type TerminalCachedBasePorts,
} from "../src/terminal-cached-base.js";

const cleanups: string[] = [];
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

const environment = {
  CLAUDE_CONFIG_DIR: null,
  CODEX_HOME: null,
  HOME: "/home/owner",
  LERVO_USER_CAPABILITY_ROOT: null,
  LERVO_USER_STATE_DIRECTORY: null,
  LERVO_WORKSPACES_HOME: null,
  XDG_CONFIG_HOME: null,
  XDG_STATE_HOME: null,
};
const args = ["--provider", "claude", "--contract", "2"];
// What the base preparation gives since ADR-0687: no owner rules, which knowledge delivery brings.
const lines = [
  "Read AGENTS.md.",
  "Repository publication policy: en.",
  "Lervo workstream: Ship the fix (revision 2).",
];
const prepared = { lines, abandoned: false, complete: true, reads: Promise.resolve() };

async function store() {
  const path = await mkdtemp(resolve(tmpdir(), "lervo-cached-base-"));
  cleanups.push(path);
  return path;
}

function ports(overrides: Partial<TerminalCachedBasePorts> = {}) {
  const append = vi.fn();
  const storage = {
    writableEventSchemaVersion: 14,
    manifest: { projectId: "prj_cached_base_01" },
    events: {
      transact: (work: (transaction: { append: typeof append }) => void) => work({ append }),
      get: (eventId: string) =>
        append.mock.calls.some(([event]) => event.eventId === eventId) ? {} : null,
    },
    close: vi.fn(async () => undefined),
  };
  const value: TerminalCachedBasePorts = {
    roots: async () => ({ evidenceRoot: "/repository", executionRoot: "/repository" }),
    claimed: async () => false,
    prepare: vi.fn(async () => prepared),
    everyReply: async () => null,
    openStorage: async () => storage as never,
    ...overrides,
  };
  return { value, append, storage };
}

const keep = (path: string, value: TerminalCachedBasePorts, now = Date.now) =>
  keepTerminalCachedBase({ store: path, cwd: "/repository", args, environment, now, ports: value });

it("writes the base as the prompt answer the launcher prints, owner-only", async () => {
  const path = await store();
  const { value } = ports();
  expect(await keep(path, value)).toEqual({ recorded: 0, refreshed: true, settled: true });
  const file = resolve(
    path,
    "base",
    `${terminalCachedBaseKey("/repository", args, environment)}.json`,
  );
  const answer = JSON.parse(await readFile(file, "utf8"));
  expect(answer.hookSpecificOutput.hookEventName).toBe("UserPromptSubmit");
  const context: string = answer.hookSpecificOutput.additionalContext;
  expect(context.startsWith("Read AGENTS.md.\n\nLervo cached base context, prepared ")).toBe(true);
  expect(context).toContain("Lervo workstream: Ship the fix (revision 2).");
  if (process.platform !== "win32") expect((await stat(file)).mode & 0o077).toBe(0);
});

it("refreshes a base only once it is five minutes old", async () => {
  const path = await store();
  const { value } = ports();
  await keep(path, value);
  expect((await keep(path, value)).refreshed).toBe(false);
  expect((await keep(path, value, () => Date.now() + 5 * 60_000 + 1000)).refreshed).toBe(true);
  expect(value.prepare).toHaveBeenCalledTimes(2);
});

it("keeps no base for a checkout a workspace claims, and removes one found there", async () => {
  const path = await store();
  await keep(path, ports().value);
  const { value } = ports({ claimed: async () => true });
  // The claim is checked when the base is due for a refresh.
  expect(await keep(path, value, () => Date.now() + 5 * 60_000 + 1000)).toEqual({
    recorded: 0,
    refreshed: false,
    settled: true,
  });
  expect((await readdir(resolve(path, "base"))).filter((name) => name.endsWith(".json"))).toEqual(
    [],
  );
  expect(value.prepare).not.toHaveBeenCalled();
});

it("writes the base a real preparation gives, with no rule placed for every reply", async () => {
  // From 2026-12-01 the base was never written: it waited for an owner-rule line that the
  // preparation no longer gives, so every checkout only collected `.retry` files.
  const path = await store();
  const repository = await store();
  await writeFile(resolve(repository, "README.md"), "# Fixture\n");
  await applyInitPlan(await createInitPlan({ root: repository, projectId: "prj_cached_base_02" }));
  const result = await keepTerminalCachedBase({
    store: path,
    cwd: repository,
    args,
    environment,
    ports: {
      roots: async () => ({ evidenceRoot: repository, executionRoot: repository }),
      claimed: async () => false,
    },
  });
  expect(result).toEqual({ recorded: 0, refreshed: true, settled: true });
  const names = await readdir(resolve(path, "base"));
  expect(names.filter((name) => name.endsWith(".json"))).toHaveLength(1);
  expect(names.filter((name) => name.endsWith(".retry"))).toEqual([]);
});

it("writes no base when a read did not finish in time, so the next prompt retries", async () => {
  const path = await store();
  const { value } = ports({
    prepare: vi.fn(async () => ({
      lines: ["Read AGENTS.md.", "Repository publication policy: en."],
      abandoned: false,
      complete: false,
      reads: Promise.resolve(),
    })),
  });
  expect((await keep(path, value)).refreshed).toBe(false);
  expect((await readdir(resolve(path, "base"))).filter((name) => name.endsWith(".json"))).toEqual(
    [],
  );
  // A store too slow for a base waits five minutes before the next attempt.
  await keep(path, value);
  expect(value.prepare).toHaveBeenCalledTimes(1);
  await keep(path, value, () => Date.now() + 5 * 60_000 + 1000);
  expect(value.prepare).toHaveBeenCalledTimes(2);
});

it("refreshes the base even when the store cannot record deliveries", async () => {
  const path = await store();
  const directory = resolve(path, "base");
  await mkdir(directory, { recursive: true });
  const key = terminalCachedBaseKey("/repository", args, environment);
  await writeFile(
    resolve(directory, `${key}.${Date.now()}.41.unserved`),
    '{"reason":"no_server","age":5}',
  );
  const { value } = ports({
    openStorage: async () => {
      throw new Error("database is locked");
    },
  });
  expect(await keep(path, value)).toEqual({ recorded: 0, refreshed: true, settled: true });
  // The delivery waits for a store that can record it, and is then recorded once.
  const { value: later, append } = ports();
  await rm(resolve(directory, `${key}.json`));
  expect((await keep(path, later)).recorded).toBe(1);
  expect(append).toHaveBeenCalledTimes(1);
});

it("never records a delivery twice when its marker survived", async () => {
  const path = await store();
  const directory = resolve(path, "base");
  await mkdir(directory, { recursive: true });
  const key = terminalCachedBaseKey("/repository", args, environment);
  const marker = resolve(directory, `${key}.${Date.now()}.41.unserved`);
  const content = '{"reason":"no_server","age":5}';
  await writeFile(marker, content);
  const { value, append } = ports();
  expect((await keep(path, value)).recorded).toBe(1);
  const id = (append.mock.calls[0]![0] as { eventId: string }).eventId.slice("evt_".length);
  expect(id).toMatch(/^[a-f0-9]{32}$/u);
  // As if removing it had failed after the record: the marker still names its identity.
  await writeFile(marker, JSON.stringify({ ...JSON.parse(content), id }));
  await rm(resolve(directory, `${key}.json`));
  expect((await keep(path, value)).recorded).toBe(0);
  expect(append).toHaveBeenCalledTimes(1);
});

it("leaves a marker the launcher may still be writing, and sweeps day-old files", async () => {
  const path = await store();
  const directory = resolve(path, "base");
  await mkdir(directory, { recursive: true });
  const key = terminalCachedBaseKey("/repository", args, environment);
  const young = `${key}.${Date.now()}.41.unserved`;
  await writeFile(resolve(directory, young), "");
  const removed = `${"1".repeat(16)}.json`;
  await writeFile(resolve(directory, removed), "{}\n");
  const day = new Date(Date.now() - 25 * 60 * 60_000);
  await utimes(resolve(directory, removed), day, day);
  const { value, append } = ports();
  await keep(path, value);
  expect(append).not.toHaveBeenCalled();
  const names = await readdir(directory);
  expect(names).toContain(young);
  expect(names).not.toContain(removed);
});

it("records the checkout's markers at schema 14 and drops bad or foreign ones", async () => {
  const path = await store();
  const directory = resolve(path, "base");
  await mkdir(directory, { recursive: true });
  const key = terminalCachedBaseKey("/repository", args, environment);
  const at = Date.now() - 1000;
  await writeFile(
    resolve(directory, `${key}.${at}.41.unserved`),
    '{"reason":"declined_busy","age":4100}',
  );
  await writeFile(
    resolve(directory, `${key}.${at + 1}.42.unserved`),
    '{"reason":"runtime_mismatch","age":1}',
  );
  await writeFile(
    resolve(directory, `${key}.${at + 2}.43.unserved`),
    '{"reason":"no_server","age":1800001}',
  );
  const old = Date.now() - 25 * 60 * 60_000;
  await writeFile(
    resolve(directory, `${key}.${old}.44.unserved`),
    '{"reason":"no_server","age":5}',
  );
  const other = `${"0".repeat(16)}.${at}.45.unserved`;
  await writeFile(resolve(directory, other), '{"reason":"no_server","age":5}');
  const { value, append } = ports();
  expect((await keep(path, value)).recorded).toBe(1);
  const event = append.mock.calls[0]![0];
  expect(event).toMatchObject({
    type: "terminal.context.base_delivered",
    schemaVersion: 14,
    actor: { kind: "system" },
    payload: {
      reason: "declined_busy",
      cacheAgeMilliseconds: 4100,
      deliveredAt: new Date(at).toISOString(),
    },
  });
  expect(validateSchema("terminalContextBaseDeliveredEventPayload", event.payload).valid).toBe(
    true,
  );
  expect(event.runId).toMatch(/^run_basedelivery_[a-f0-9]{32}$/u);
  expect((await readdir(directory)).filter((name) => name.endsWith(".unserved"))).toEqual([other]);
});

it("removes markers unrecorded below writer schema 14", async () => {
  const path = await store();
  const directory = resolve(path, "base");
  await mkdir(directory, { recursive: true });
  const key = terminalCachedBaseKey("/repository", args, environment);
  await writeFile(
    resolve(directory, `${key}.${Date.now()}.41.unserved`),
    '{"reason":"no_server","age":5}',
  );
  const { value, append, storage } = ports();
  storage.writableEventSchemaVersion = 13;
  expect((await keep(path, value)).recorded).toBe(0);
  expect(append).not.toHaveBeenCalled();
  expect((await readdir(directory)).filter((name) => name.endsWith(".unserved"))).toEqual([]);
});

it("names a different base for a session whose compared variables differ", () => {
  const key = terminalCachedBaseKey("/repository", args, environment);
  expect(
    terminalCachedBaseKey("/repository", args, { ...environment, XDG_STATE_HOME: "/s" }),
  ).not.toBe(key);
  expect(terminalCachedBaseKey("/repository", ["--provider", "codex"], environment)).not.toBe(key);
  // An empty variable is not an unset one.
  expect(
    terminalCachedBaseKey("/repository", args, { ...environment, XDG_STATE_HOME: "" }),
  ).not.toBe(key);
});

it("tells a Stop when the session's latest prompt was answered from the cached base", async () => {
  const directory = await store();
  const since = Date.now() - 60_000;
  expect(await answeredFromCachedBaseSince("session-1", since, directory)).toBe(false);
  const marker = resolve(directory, `${terminalCachedBaseNameDigest("session-1")}.turn`);
  await writeFile(marker, "");
  expect(await answeredFromCachedBaseSince("session-1", since, directory)).toBe(true);
  expect(await answeredFromCachedBaseSince("session-2", since, directory)).toBe(false);
  // A later prepared context means the session's newer prompt was served and recorded.
  const earlier = new Date(since - 60_000);
  await utimes(marker, earlier, earlier);
  expect(await answeredFromCachedBaseSince("session-1", since, directory)).toBe(false);
});

it("says that a cached base carries no owner rule where none is placed for every reply (ADR-0719)", () => {
  const answer = JSON.parse(
    formatTerminalCachedBase(
      "claude",
      ["Read AGENTS.md.", "Lervo workstream: W (revision 1)."],
      new Date(0),
      null,
    ),
  );
  const context = answer.hookSpecificOutput.additionalContext as string;
  expect(context).toContain("the context server could not take this prompt");
  expect(context).toContain(DEGRADED_OWNER_RULES_LINE);
  expect(context).not.toContain("complete clauses prepared");
});

it("caps the cached context like any compact context, and never the rules that end it", () => {
  const long = ["Read AGENTS.md.", "x".repeat(10_000)];
  const context = (ending: Parameters<typeof formatTerminalCachedBase>[2]) =>
    JSON.parse(formatTerminalCachedBase("claude", long, new Date(0), ending)).hookSpecificOutput
      .additionalContext as string;
  expect(Buffer.byteLength(context(null))).toBeLessThanOrEqual(4096);
  const text = `Owner rules for every reply\n\n${"rule ".repeat(1_000)}whole`;
  const ended = context({ text, version: 9, ruleForms: [], fullRules: [] });
  expect(ended.endsWith(`\n\n${text}`)).toBe(true);
  expect(Buffer.byteLength(ended.slice(0, -text.length - 2))).toBeLessThanOrEqual(4096);
  expect(ended).toContain("in full, as Lervo knowledge v9 has them");
});

/** What the server stores for a hook of `provider` where the rules have `characters`. */
async function storedBeside(provider: string, characters: number) {
  const path = await store();
  const text = `${"Owner rules for every reply\n\n".padEnd(characters - 6, "규")} whole`;
  const hook = ["--provider", provider, "--contract", "2"];
  await keepTerminalCachedBase({
    store: path,
    cwd: "/repository",
    args: hook,
    environment,
    ports: ports({
      prepare: async () => ({ ...prepared, lines: ["Read AGENTS.md.", "workstream ".repeat(500)] }),
      everyReply: async () => ({ text, version: 7, ruleForms: [], fullRules: [] }),
    }).value,
  });
  const key = terminalCachedBaseKey("/repository", hook, environment);
  const answer = JSON.parse(await readFile(resolve(path, "base", `${key}.json`), "utf8"));
  return { text, context: answer.hookSpecificOutput.additionalContext as string };
}

const CLAUDE_SHOWS_WHOLE = 9_998;

it("cuts the other lines, never the rules, once both pass what the provider shows whole", async () => {
  const fits = await storedBeside("claude", 5_900);
  expect(fits.context).toHaveLength(CLAUDE_SHOWS_WHOLE);
  expect(fits.context).not.toContain("cut here for room");
  for (const characters of [5_901, 6_500, 9_000]) {
    const { text, context } = await storedBeside("claude", characters);
    expect(context.length).toBeLessThanOrEqual(CLAUDE_SHOWS_WHOLE);
    expect(context.startsWith("Read AGENTS.md.\n\nLervo cached base context, prepared ")).toBe(
      true,
    );
    expect(context).toContain("[Lervo context cut here for room;");
    expect(context.endsWith(`\n\n${text}`)).toBe(true);
  }
});

it("leaves only the rules where they fill the answer, and bounds nothing for Codex", async () => {
  const alone = await storedBeside("claude", CLAUDE_SHOWS_WHOLE);
  expect(alone.context).toBe(alone.text);
  const codex = await storedBeside("codex", 9_000);
  expect(codex.context.length).toBeGreaterThan(CLAUDE_SHOWS_WHOLE);
  expect(codex.context).not.toContain("cut here for room");
});

it("keeps no base for a hook that names no provider Lervo reads", async () => {
  const path = await store();
  const { value } = ports();
  const hook = { store: path, cwd: "/repository", environment, ports: value };
  expect(await keepTerminalCachedBase({ ...hook, args: ["--provider", "other"] })).toEqual({
    recorded: 0,
    refreshed: false,
    settled: true,
  });
  expect(value.prepare).not.toHaveBeenCalled();
});

const rules = {
  text: "Owner rules for every reply: whole.",
  version: 7,
  ruleForms: [],
  fullRules: [],
};

/** Keeps a base that has the rules, then another once it is due, whose rules `everyReply` reads. */
async function keptAgain(
  everyReply: TerminalCachedBasePorts["everyReply"],
  abandonedReadsMs?: number,
) {
  const path = await store();
  await keep(path, ports({ everyReply: async () => rules }).value);
  const result = await keepTerminalCachedBase({
    store: path,
    cwd: "/repository",
    args,
    environment,
    now: () => Date.now() + 5 * 60_000 + 1000,
    ports: ports({ everyReply }).value,
    ...(abandonedReadsMs === undefined ? {} : { abandonedReadsMs }),
  });
  const directory = resolve(path, "base");
  const key = terminalCachedBaseKey("/repository", args, environment);
  const answer = JSON.parse(await readFile(resolve(directory, `${key}.json`), "utf8"));
  return {
    result,
    context: answer.hookSpecificOutput.additionalContext as string,
    retries: (await readdir(directory)).includes(`${key}.retry`),
  };
}

it("keeps the base that has the rules when they could not be read, and tries again later", async () => {
  const { result, context, retries } = await keptAgain(async () => {
    throw new Error("database is locked");
  });
  expect(result).toEqual({ recorded: 0, refreshed: false, settled: true });
  expect(context.endsWith(rules.text)).toBe(true);
  expect(retries).toBe(true);
});

it("replaces the base that has the rules once no rule is placed for every reply", async () => {
  const { result, context, retries } = await keptAgain(async () => null);
  expect(result).toEqual({ recorded: 0, refreshed: true, settled: true });
  expect(context).not.toContain(rules.text);
  expect(context).toContain(DEGRADED_OWNER_RULES_LINE);
  expect(retries).toBe(false);
});

it("waits for a rules read that reached the deadline, and stores no base from it", async () => {
  let ended = false;
  const { result, context } = await keptAgain(async () => {
    await new Promise((done) => setTimeout(done, 1_300));
    ended = true;
    return rules;
  });
  expect(ended).toBe(true);
  expect(result).toEqual({ recorded: 0, refreshed: false, settled: true });
  expect(context.endsWith(rules.text)).toBe(true);
});

it("reports a rules read still running after the wait, so no hook is served beside it", async () => {
  const { result, context } = await keptAgain(() => new Promise(() => undefined), 20);
  expect(result).toEqual({ recorded: 0, refreshed: false, settled: false });
  expect(context.endsWith(rules.text)).toBe(true);
});

it("waits for reads the deadline abandoned instead of leaving them running", async () => {
  // An unsettled result exits the server and its lanes; reads that end soon after need no exit.
  const path = await store();
  const { value } = ports({
    prepare: async () => ({
      lines: ["Read AGENTS.md."],
      abandoned: true,
      complete: false,
      reads: new Promise<void>((done) => setTimeout(done, 20)),
    }),
  });
  expect(await keep(path, value)).toEqual({ recorded: 0, refreshed: false, settled: true });
});

it("reports reads still running after the wait, so the process exits as after an overrun", async () => {
  const path = await store();
  const { value } = ports({
    prepare: async () => ({
      lines: ["Read AGENTS.md."],
      abandoned: true,
      complete: false,
      reads: new Promise<void>(() => undefined),
    }),
  });
  expect(
    await keepTerminalCachedBase({
      store: path,
      cwd: "/repository",
      args,
      environment,
      ports: value,
      abandonedReadsMs: 20,
    }),
  ).toEqual({ recorded: 0, refreshed: false, settled: false });
});

it("does nothing more while the base is fresh and no delivery waits", async () => {
  const path = await store();
  await keep(path, ports().value);
  const roots = vi.fn(async () => ({ evidenceRoot: "/repository", executionRoot: "/repository" }));
  expect((await keep(path, ports({ roots }).value)).refreshed).toBe(false);
  expect(roots).not.toHaveBeenCalled();
});

it("records a delivery under the identity it wrote before a failed record", async () => {
  const path = await store();
  const directory = resolve(path, "base");
  await mkdir(directory, { recursive: true });
  const key = terminalCachedBaseKey("/repository", args, environment);
  const marker = resolve(directory, `${key}.${Date.now()}.41.unserved`);
  await writeFile(marker, '{"reason":"unreachable","age":7,"padding":"ignored"}');
  await keep(
    path,
    ports({
      openStorage: async () => {
        throw new Error("database is locked");
      },
    }).value,
  );
  const written = JSON.parse(await readFile(marker, "utf8"));
  expect(Object.keys(written).sort()).toEqual(["age", "id", "reason"]);
  const { value, append } = ports();
  await rm(resolve(directory, `${key}.json`));
  expect((await keep(path, value)).recorded).toBe(1);
  expect(append.mock.calls[0]![0]).toMatchObject({ eventId: `evt_${written.id}` });
});

it("sweeps a day-old temporary file a writer left behind", async () => {
  const path = await store();
  const directory = resolve(path, "base");
  await mkdir(directory, { recursive: true });
  const left = `${"2".repeat(16)}.json.41.${"3".repeat(32)}.tmp`;
  await writeFile(resolve(directory, left), "{}");
  const day = new Date(Date.now() - 25 * 60 * 60_000);
  await utimes(resolve(directory, left), day, day);
  await keep(path, ports().value);
  expect(await readdir(directory)).not.toContain(left);
});

it("leaves a checkout another lane keeps to a later prompt, and takes over a hold its lane left", async () => {
  const path = await store();
  const directory = resolve(path, "base");
  await mkdir(directory, { recursive: true });
  const key = terminalCachedBaseKey("/repository", args, environment);
  const marker = resolve(directory, `${key}.${Date.now() - 20_000}.41.unserved`);
  await writeFile(marker, '{"reason":"declined_busy","age":5}');
  // Two lanes keep the same checkout at once: one records the delivery, the other leaves it.
  const { value, append } = ports();
  const both = await Promise.all([keep(path, value), keep(path, value)]);
  expect(both.map((kept) => kept.recorded).sort()).toEqual([0, 1]);
  expect(append).toHaveBeenCalledTimes(1);
  expect(await readdir(directory)).not.toContain(`${key}.lock`);
  // A lane that exited while it kept the checkout left its hold: under a minute old it stands,
  await writeFile(marker, '{"reason":"declined_busy","age":5}');
  const hold = resolve(directory, `${key}.lock`);
  await writeFile(hold, "");
  expect(await keep(path, value)).toEqual({ recorded: 0, refreshed: false, settled: true });
  expect(append).toHaveBeenCalledTimes(1);
  // and older than that it is taken over.
  const old = new Date(Date.now() - 61_000);
  await utimes(hold, old, old);
  expect((await keep(path, value)).recorded).toBe(1);
  expect(await readdir(directory)).not.toContain(`${key}.lock`);
});
