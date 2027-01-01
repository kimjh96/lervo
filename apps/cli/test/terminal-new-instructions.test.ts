// ADR-1219: an agent that began before an instruction was written, or whose folder stands on an
// older commit, is told it at a start and at a prompt, by the real hooks.
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { claudeKnowledge } from "@lervo/adapter-claude/knowledge";
import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";
import { refreshNewInstructions } from "@lervo/repository-knowledge-runtime";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { newInstructionsNotice } from "../src/terminal-new-instructions.js";
import { terminalPromptAnswer } from "../src/terminal-prompt-answer.js";
import { DisabledTerminalStageObservation } from "../src/terminal-stage-observation.js";
import { commitFile, hook, repository, sideCheckout } from "./knowledge-delivery-fixture.js";

const SESSION = "session-1";
const LINK = "See [the guide](docs/guide.md).";
const WITHDRAWN = "- No longer an instruction, AGENTS.md: Ask first.";
const NUMBERS =
  "# Guide\n\nRead it.\n\n## Numbers\n\nTake a number first:\n\n```sh\nnode scripts/take.mjs <title>\n```\n\nIt asks Git.\n";

beforeEach(() => {
  for (const name of ["LERVO_AGENT_ID", "LERVO_CONVERSATION_ID", "CLAUDE_CODE_SESSION_ID"])
    vi.stubEnv(name, "");
  return () => vi.unstubAllEnvs();
});

/** What a hook at this folder answers a start of the session with. */
async function start(folder: string, source: string, session = SESSION): Promise<string> {
  const answer = await hook(folder, [], {
    hook_event_name: "SessionStart",
    session_id: session,
    source,
  });
  return JSON.stringify(answer);
}

interface PromptOptions {
  readonly shown?: boolean;
  readonly rules?: number;
  readonly session?: string;
  readonly provider?: TerminalIntegrationProvider;
}

/** The prompt's answer, and whether it goes out. */
async function prompt(
  root: string,
  folder = root,
  { shown = true, rules = 0, session = SESSION, provider = "claude" }: PromptOptions = {},
): Promise<string> {
  const context = await terminalPromptAnswer({
    root,
    executionRoot: folder,
    prompt: "Go on.",
    provider,
    providerSessionId: session,
    workspaceBinding: null,
    timing: new DisabledTerminalStageObservation(),
    observationId: "observation-1",
    environment: process.env,
    transcriptPath: undefined,
    deadlineMs: performance.now() + 60_000,
    occurredAt: new Date().toISOString(),
    everyReply: Promise.resolve(
      rules === 0
        ? null
        : { text: "RULES".padEnd(rules, "r"), ruleForms: [], fullRules: [], version: 1 },
    ),
  });
  if (shown) await context.contextShown?.();
  return context.additionalContext;
}

const stage = (root: string, path: string) => promisify(execFile)("git", ["-C", root, "add", path]);

/** A repository whose instructions, and a folder that stands on the commit before they changed. */
async function olderFolder(
  documents: readonly string[] = [],
): Promise<{ root: string; folder: string }> {
  // Older than a new instruction is called new, so only what a test says after this is.
  process.env.GIT_COMMITTER_DATE = new Date(Date.now() - 30 * 86_400_000).toISOString();
  try {
    const root = await repository(21);
    await mkdir(resolve(root, "scripts"));
    await commitFile(root, "AGENTS.md", `Push.\n\n${LINK}\n`);
    await commitFile(root, "docs/guide.md", "# Guide\n\nRead it.\n");
    for (const path of documents) await writeFile(resolve(root, path), "# Old\n\nRead it.\n");
    await stage(root, "docs");
    await stage(root, ".lervo/knowledge/policy.yaml");
    const folder = await sideCheckout(root);
    // The repository ran Lervo before: it keeps an event store and the knowledge snapshot its
    // linked folders read.
    await start(root, "startup", "earlier");
    await prompt(root, root, { session: "earlier" });
    return { root, folder };
  } finally {
    delete process.env.GIT_COMMITTER_DATE;
  }
}

async function say(root: string, path: string, text: string): Promise<void> {
  await commitFile(root, path, text);
  await refreshNewInstructions(root, new Date());
}

describe("instructions written after a session began", () => {
  it("come once with the next prompt, and again after each emptied context", async () => {
    const { root, folder } = await olderFolder();
    await refreshNewInstructions(root, new Date());
    await start(folder, "startup");
    await commitFile(root, "scripts/take.mjs", "");
    await say(root, "docs/guide.md", NUMBERS);
    const told = await prompt(root, folder);
    expect(told).toContain(
      "- docs/guide.md › Numbers: Take a number first:\n```sh\nnode scripts/take.mjs <title>\n```",
    );
    expect(told).toContain("(this folder does not have scripts/take.mjs)");
    expect(told).not.toContain("It asks Git.");
    expect(await prompt(root, folder)).not.toContain("Take a number first");
    for (const source of ["compact", "clear"]) {
      expect(await start(folder, source)).toContain("Take a number first");
      expect(await prompt(root, folder)).not.toContain("Take a number first");
    }
    // A resumed context still holds what it was told.
    expect(await start(folder, "resume")).not.toContain("Take a number first");
  });

  it("name the folder's commit apart from the one they come from", async () => {
    const { root, folder } = await olderFolder();
    await say(root, "AGENTS.md", `Push. Ask first.\n\n${LINK}\n`);
    const text = await start(folder, "startup");
    const [, from] = /from main at commit ([0-9a-f]{10})\./u.exec(text)!;
    const [, at] = /This folder stands on commit ([0-9a-f]{10}): judge its code/u.exec(text)!;
    expect(from).not.toBe(at);
  });

  it("leave out of a start what the folder's own instructions say", async () => {
    const { root, folder } = await olderFolder();
    await say(root, "AGENTS.md", `Push. Ask first. Name the base.\n\n${LINK}\n`);
    await writeFile(resolve(folder, "AGENTS.md"), `Push. Ask\nfirst.\n\n${LINK}\n`);
    const text = await start(folder, "startup");
    expect(text).toContain("- AGENTS.md: Name the base.");
    expect(text).not.toContain("Ask first.");
    // A folder that says all of it is told nothing, and its next prompt does not tell it either.
    expect(await start(root, "startup", "session-2")).not.toContain("Name the base.");
    expect(await prompt(root, root, { session: "session-2" })).not.toContain("Name the base.");
    // One that began before the words were in its file never read them there.
    expect(await prompt(root, root, { session: "session-3" })).toContain("Name the base.");
  });

  it("come alone when later ones follow, without the sections that only changed", async () => {
    const { root, folder } = await olderFolder();
    await say(root, "AGENTS.md", `Push. Ask first.\n\n${LINK}\n`);
    await start(folder, "startup");
    await commitFile(root, "docs/guide.md", "# Guide\n\nRead it. It asks Git.\n");
    await say(root, "AGENTS.md", `Push. Ask first.\n\n${LINK}\n\n## Names\n\nName the base.\n`);
    const text = await prompt(root, folder);
    expect(text).toContain("- AGENTS.md › Names: Name the base.");
    expect(text).not.toContain("Ask first.");
    expect(text).not.toContain("by document:");
    // A section whose new text grew is told whole, so that no sentence comes without its others.
    await say(root, "AGENTS.md", `Push. Ask first. Ask twice.\n\n${LINK}\n`);
    expect(await prompt(root, folder)).toContain("- AGENTS.md: Ask first. Ask twice.");
  });

  it("come with every prompt of a provider that does not show when a context is emptied", async () => {
    const { root, folder } = await olderFolder();
    await say(root, "AGENTS.md", `Push. Ask first.\n\n${LINK}\n`);
    for (let time = 0; time < 2; time += 1)
      expect(await prompt(root, folder, { provider: "codex" })).toContain("Ask first.");
    // Nor does a prompt read the folder's file anew, so what it has gained since is told too.
    await writeFile(resolve(folder, "AGENTS.md"), `Push. Ask first.\n\n${LINK}\n`);
    expect(await prompt(root, folder, { provider: "codex" })).toContain("Ask first.");
  });

  it("come with the next prompt when a start has no room for them", async () => {
    const documents = Array.from({ length: 60 }, (_, at) => `docs/${"n".repeat(180)}-${at}.md`);
    const { root, folder } = await olderFolder(documents);
    for (const path of documents) await writeFile(resolve(root, path), "# Old\n\nRead it. New.\n");
    await stage(root, "docs");
    const links = documents.map((path) => `[one](${path})`).join(" ");
    await say(root, "AGENTS.md", `Push. Ask first.\n\n${LINK} ${links}\n`);
    const text = await start(folder, "startup");
    expect(text).not.toContain("Ask first.");
    expect(text).toContain("instructions written since this folder's commit");
    expect(await prompt(root, folder)).toContain("Ask first.");
  });

  it("say once that a told one is withdrawn, and nothing of one never told", async () => {
    const { root, folder } = await olderFolder();
    await say(root, "AGENTS.md", `Push. Ask first.\n\n${LINK}\n`);
    await start(folder, "startup");
    await say(root, "AGENTS.md", `Push.\n\n${LINK}\n`);
    expect(await prompt(root, folder)).toContain(WITHDRAWN);
    expect(await prompt(root, folder)).not.toContain("Ask first.");
    expect(await start(folder, "compact")).not.toContain("Ask first.");
    expect(await prompt(root, folder, { session: "session-2" })).not.toContain("Ask first.");
    // Written and withdrawn between two prompts, it was never told.
    await say(root, "AGENTS.md", `Push. Name the base.\n\n${LINK}\n`);
    await say(root, "AGENTS.md", `Push.\n\n${LINK}\n`);
    expect(await prompt(root, folder)).not.toContain("Name the base.");
  });

  it("say that one is withdrawn which a compaction's summary may still hold", async () => {
    const { root, folder } = await olderFolder();
    await say(root, "AGENTS.md", `Push. Ask first.\n\n${LINK}\n`);
    await start(folder, "startup");
    await say(root, "AGENTS.md", `Push.\n\n${LINK}\n`);
    expect(await start(folder, "compact")).toContain(WITHDRAWN);
    expect(await prompt(root, folder)).not.toContain("Ask first.");
    expect(await start(folder, "compact")).not.toContain("Ask first.");
  });

  it("say that one is withdrawn whose section grew since it was told, and not what it gained", async () => {
    const { root, folder } = await olderFolder();
    await say(root, "AGENTS.md", `Push. Ask first.\n\n${LINK}\n`);
    await start(folder, "startup");
    await say(root, "AGENTS.md", `Push. Ask first. Name the base.\n\n${LINK}\n`);
    await say(root, "AGENTS.md", `Push.\n\n${LINK}\n`);
    const text = await prompt(root, folder);
    expect(text).toContain(WITHDRAWN);
    expect(text).not.toContain("Name the base.");
  });

  it("say that one is withdrawn which the folder's own instructions still hold", async () => {
    const { root, folder } = await olderFolder();
    await say(root, "AGENTS.md", `Push. Ask first.\n\n${LINK}\n`);
    await writeFile(resolve(folder, "AGENTS.md"), `Push. Ask first.\n\n${LINK}\n`);
    await say(root, "AGENTS.md", `Push.\n\n${LINK}\n`);
    // The provider reads that file anew at every start that empties the context.
    for (const source of ["startup", "compact"])
      expect(await start(folder, source)).toContain(WITHDRAWN);
    expect(await prompt(root, folder)).not.toContain("Ask first.");
    // Nor does a later change tell it again to a context that heard it.
    await say(root, "AGENTS.md", `Push. Name the base.\n\n${LINK}\n`);
    const later = await prompt(root, folder);
    expect(later).toContain("Name the base.");
    expect(later).not.toContain("Ask first.");
    // A session that Lervo has not told anything yet read it there too.
    expect(await prompt(root, folder, { session: "session-2" })).toContain(WITHDRAWN);
    expect(await prompt(root, root, { session: "session-3" })).not.toContain("Ask first.");
  });

  it("quote a withdrawn command on the lines the document gave it", async () => {
    const { root, folder } = await olderFolder();
    const command = "```sh\npnpm build\npnpm check\n```";
    await say(root, "AGENTS.md", `Push.\n\n${LINK}\n\n${command}\n`);
    await start(folder, "startup");
    await say(root, "AGENTS.md", `Push.\n\n${LINK}\n`);
    expect(await prompt(root, folder)).toContain(
      `- No longer an instruction, AGENTS.md: \n${command}\n`,
    );
  });

  it("say once that a told one is withdrawn to a provider whose context is always new", async () => {
    const { root, folder } = await olderFolder();
    await say(root, "AGENTS.md", `Push. Ask first.\n\n${LINK}\n`);
    await prompt(root, folder, { provider: "codex" });
    await say(root, "AGENTS.md", `Push.\n\n${LINK}\n`);
    expect(await prompt(root, folder, { provider: "codex" })).toContain(WITHDRAWN);
    expect(await prompt(root, folder, { provider: "codex" })).not.toContain("Ask first.");
  });

  it("come with the first prompt though many long ones were withdrawn, which are named", async () => {
    const { root, folder } = await olderFolder();
    const sections = Array.from(
      { length: 16 },
      (_, at) => `## S${at}\n\nKeep ${at} ${"w".repeat(900)}.\n\nAnd ${at} ${"w".repeat(900)}.`,
    );
    await say(root, "AGENTS.md", `Push.\n\n${LINK}\n\n${sections.join("\n\n")}\n`);
    await start(folder, "startup");
    await say(root, "AGENTS.md", `Push. Ask first.\n\n${LINK}\n`);
    const text = await prompt(root, folder);
    expect(text).toContain("- AGENTS.md: Ask first.");
    expect(text).toMatch(/- No longer an instruction, AGENTS\.md › S0: Keep 0 w{113}…\n/u);
    // A place with two of them is named once.
    expect(text).toMatch(
      /\d\d more instructions were withdrawn and had no room here; .*S14; AGENTS\.md › S15\./u,
    );
    const notice = text.slice(text.indexOf("- AGENTS.md: Ask"), text.indexOf("had no room here"));
    expect(notice.length).toBeLessThan(2_100);
    expect(await prompt(root, folder)).not.toContain("No longer an instruction");
  });

  it("are not taken for told when a start could not forget what the context held", async () => {
    const { root, folder } = await olderFolder();
    await say(root, "AGENTS.md", `Push. Ask first.\n\n${LINK}\n`);
    await start(folder, "startup");
    const session = {
      evidenceRoot: root,
      executionRoot: folder,
      provider: "claude",
      providerSessionId: SESSION,
    } as const;
    // The start's knowledge did not run, and the notice it asked for had no room.
    expect((await newInstructionsNotice({ ...session, emptied: true }))!.text).toContain(
      "Ask first.",
    );
    expect(await prompt(root, folder)).toContain("Ask first.");
  });

  it("wait whole for a prompt that has room, and for one whose answer went out", async () => {
    const { root, folder } = await olderFolder();
    await say(root, "AGENTS.md", `Push. Ask first. ${"w".repeat(600)}.\n\n${LINK}\n`);
    // One character too few for the whole answer, so what waits is named in its place.
    const whole = await prompt(root, folder, { shown: false, rules: 10 });
    const full = claudeKnowledge.wholeAnswerCharacters! - whole.length + 11;
    const left = await prompt(root, folder, { rules: full });
    expect(left).not.toContain("Ask first.");
    expect(left).toContain("instructions written since you last read them");
    expect(await prompt(root, folder, { shown: false })).toContain("Ask first.");
    expect(await prompt(root, folder)).toContain("Ask first.");
  });

  it("name what a long list had no room for, and the sections that only changed", async () => {
    const { root, folder } = await olderFolder();
    const long = `Keep every long word of this rule. ${"w".repeat(1_500)}.`;
    await say(
      root,
      "AGENTS.md",
      `Push.\n\n${LINK}\n\n## One\n\n${long}\n\n## Two\n\nA${long}\n\n## Three\n\nShort.\n`,
    );
    await say(root, "docs/guide.md", "# Guide\n\nRead it. It asks Git.\n");
    const text = await start(folder, "compact");
    expect(text).toContain("- AGENTS.md › One: Keep");
    expect(text).toContain("- AGENTS.md › Three: Short.");
    expect(text).toContain(
      "1 more new text had no room here; read it before work it covers: AGENTS.md › Two.",
    );
    expect(text).toContain("by document: docs/guide.md (1).");
    expect(await prompt(root, folder)).not.toContain("docs/guide.md (1)");
  });

  it("are named as unread, with the code, when their record cannot be read", async () => {
    const { root, folder } = await olderFolder();
    await say(root, "AGENTS.md", `Push. Ask first.\n\n${LINK}\n`);
    const record = resolve(root, ".lervo/state/new-instructions.json");
    const kept = await readFile(record, "utf8");
    await writeFile(record, "{broken");
    expect(await start(folder, "startup")).toContain(
      "new_instructions_unreadable: Lervo could not read the instructions written since this folder's commit at this start.",
    );
    for (let time = 0; time < 2; time += 1)
      expect(await prompt(root, folder)).toContain(
        "new_instructions_unreadable: Lervo could not read the instructions written since you began.",
      );
    await writeFile(record, kept);
    expect(await prompt(root, folder)).toContain("- AGENTS.md: Ask first.");
  });
});
