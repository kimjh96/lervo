import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { claudeSessionSettings, createClaudeHostedSessionAdapter } from "@lervo/adapter-claude";
import { createCodexHostedSessionAdapter } from "@lervo/adapter-codex";
import { hostedSessionHooksProblem } from "@lervo/adapter-contract";
import {
  type AddedTerminalHandler,
  installedRuleParts,
  missingTerminalHandlers,
  PROVIDERS,
  REPOSITORY_RULE_PART_HANDLERS,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import { hostedTerminalHooks, writtenTerminalHooks } from "../src/hosted-terminal-hooks.js";
import { loadTerminalHookLauncher } from "../src/terminal-runtime.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const launcher = ".lervo/generated/terminal-hooks/runtime-v2.mjs";
const projectCommand = `node "$(git rev-parse --show-toplevel)/${launcher}" --provider claude --contract 2`;
const claude = createClaudeHostedSessionAdapter("/opt/claude");

async function folder(files: Record<string, string>): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "lervo-hooks-")));
  roots.push(root);
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return root;
}

/** Lervo's handlers beside the base one, each running `command`, as this release installs them. */
const installed = (command: string) => missingTerminalHandlers("claude", [], true, command);
const EVERY_PART = Array.from(
  { length: REPOSITORY_RULE_PART_HANDLERS },
  (_, index) => `SessionStart --rule-part ${index + 1}`,
);
const EVERY_HANDLER = [
  ...EVERY_PART,
  "PreToolUse --knowledge",
  "PreToolUse --every-reply",
  "PostToolBatch --every-reply",
];
const names = (handlers: readonly AddedTerminalHandler[] | undefined) =>
  (handlers ?? []).map((handler) => `${handler.event} ${handler.option}`);
/** The groups of `handlers`, by event, as a settings file holds them. */
const groups = (handlers: readonly AddedTerminalHandler[]) =>
  handlers.reduce<Record<string, object[]>>(
    (events, { event, matcher, command, timeoutSeconds }) => ({
      ...events,
      [event]: [
        ...(events[event] ?? []),
        {
          ...(matcher === undefined ? {} : { matcher }),
          hooks: [{ type: "command", command, timeout: timeoutSeconds }],
        },
      ],
    }),
    {},
  );
/** Settings running `command` for `events`, and Lervo's other handlers that `keeps` lets stay. */
const settings = (
  events: string[],
  command = projectCommand,
  keeps: (name: string) => boolean = () => true,
) => {
  const others = groups(installed(command).filter((each) => keeps(names([each])[0]!)));
  const base = Object.fromEntries(
    events.map((event) => [event, [{ hooks: [{ type: "command", command, timeout: 30 }] }]]),
  );
  return JSON.stringify({
    hooks: {
      ...others,
      ...Object.fromEntries(
        Object.entries(base).map(([event, group]) => [event, [...group, ...(others[event] ?? [])]]),
      ),
    },
  });
};
/** What a branch from before ADR-1075 and ADR-1096 holds: four rule parts, and no batch handler. */
const older = (name: string) =>
  !name.startsWith("PostToolBatch") && !EVERY_PART.slice(4).includes(name);
const EVERY_EVENT = ["SessionStart", "PreCompact", "UserPromptSubmit", "Stop"];

/** A user home without Claude settings, and no host launcher, unless a test says otherwise. */
async function plan(
  worktree: string,
  options: {
    home?: string;
    launcher?: string;
    platform?: NodeJS.Platform;
    claims?: boolean;
    started?: string;
  } = {},
) {
  const home = options.home ?? (await folder({}));
  return hostedTerminalHooks(claude, worktree, {
    home,
    environment: {},
    launcher: options.launcher ?? join(home, "missing-launcher.mjs"),
    ...(options.platform === undefined ? {} : { platform: options.platform }),
    ...(options.claims === undefined ? {} : { claims: options.claims }),
    ...(options.started === undefined ? {} : { started: options.started }),
  });
}

/** A store folder, whose name needs quoting, holding this CLI's launcher as `ensure` writes it. */
async function hostLauncher(content?: string): Promise<string> {
  const store = await folder({});
  const path = join(store, "it's $HOME `x`", "launcher.mjs");
  await mkdir(dirname(path));
  await writeFile(path, content ?? (await loadTerminalHookLauncher()), { mode: 0o600 });
  return path;
}

describe("the terminal hooks a hosted session adds", () => {
  it("adds every event in a worktree without hooks, through the CLI when no host launcher exists", async () => {
    const worktree = await folder({});
    const planned = await plan(worktree);
    expect(planned).toMatchObject({
      command: "lervo terminal hook --provider claude --contract 2",
      events: [
        { name: "SessionStart" },
        { name: "PreCompact" },
        { name: "UserPromptSubmit" },
        { name: "Stop" },
      ],
      via: "cli",
      environment: { LERVO_HOOK_BATCH_END: "1" },
    });
    expect(names(planned?.handlers).toSorted()).toEqual(EVERY_HANDLER.toSorted());
    for (const handler of planned?.handlers ?? [])
      expect(handler.command).toMatch(
        /^LERVO_HOOK_SESSION_WORKTREE='[^']+' (LERVO_HOOK_BATCH_END=1 )?lervo terminal hook --provider claude --contract 2 --/u,
      );
  });

  it("adds what an older branch's settings lack, and runs no handler twice", async () => {
    const worktree = await folder({
      [launcher]: "// launcher\n",
      ".claude/settings.json": settings(EVERY_EVENT, projectCommand, older),
    });
    const planned = await plan(worktree);
    if (planned === undefined) throw new Error("no plan");
    expect(planned.events).toEqual([]);
    const added = [...EVERY_PART.slice(4), "PostToolBatch --every-reply"];
    expect(names(planned.handlers)).toEqual(expect.arrayContaining(added));
    expect(planned.handlers).toHaveLength(added.length);
    // The worktree's pre-tool commands do not say that the batch handler runs; the session does.
    expect(planned.environment).toEqual({ LERVO_HOOK_BATCH_END: "1" });

    const written = claudeSessionSettings("lervo hosted-hook", planned);
    expect(writtenTerminalHooks(planned, { content: written })).toEqual({
      events: [],
      via: "cli",
      handlers: names(planned.handlers),
    });
    // A settings file that skipped the handlers proves nothing.
    expect(writtenTerminalHooks(planned, { content: "{}" })).toBeUndefined();

    // Both files together run every handler of this release exactly once.
    const run = [settings(EVERY_EVENT, projectCommand, older), written].flatMap((text) =>
      Object.entries(
        (JSON.parse(text) as { hooks: Record<string, { hooks: { command: string }[] }[]> }).hooks,
      ).flatMap(([event, entries]) =>
        entries
          .flatMap((entry) => entry.hooks)
          .flatMap(({ command }) => /--contract 2 (--.*)$/u.exec(command)?.[1] ?? [])
          .map((option) => `${event} ${option}`),
      ),
    );
    expect(run.toSorted()).toEqual(EVERY_HANDLER.toSorted());
  });

  it.each(["cli", "launcher"] as const)(
    "finds nothing left to add to a session that started with it all, through the %s",
    async (via) => {
      const olderSettings = settings(EVERY_EVENT, projectCommand, older);
      const worktrees = [
        await folder({ [launcher]: "// launcher\n", ".claude/settings.json": olderSettings }),
        await folder({}),
      ];
      const options = via === "launcher" ? { launcher: await hostLauncher() } : {};
      for (const worktree of worktrees) {
        const planned = await plan(worktree, options);
        if (planned === undefined) throw new Error("no plan");
        expect(planned.via).toBe(via);
        const started = claudeSessionSettings("lervo hosted-hook", planned);
        expect(await plan(worktree, { ...options, started })).toBeUndefined();
        // Its own handlers count among the rule parts of a start, whichever program runs them.
        expect(installedRuleParts("claude", [olderSettings, started], "compact")).toBe(
          EVERY_PART.length,
        );
        // One that started before this release added them still lacks them.
        const before = claudeSessionSettings("lervo hosted-hook");
        const left = await plan(worktree, { ...options, started: before });
        expect(names(left?.handlers)).toEqual(names(planned.handlers));
      }
    },
  );

  it("gives an intent the environment and handlers its launch carries", async () => {
    const worktree = await folder({
      [launcher]: "// launcher\n",
      ".claude/settings.json": settings(EVERY_EVENT, projectCommand, older),
    });
    const terminal = await plan(worktree);
    if (terminal === undefined) throw new Error("no plan");
    const launch = (hooks: object) =>
      claude.prepareLaunch({
        sessionId: "2f0f8a86-5f0e-4b43-9d1a-0c3f7e2d9b11",
        mode: "native",
        workingDirectory: worktree,
        start: { kind: "resume" },
        hooks: { settingsPath: "/state/s.json", command: "lervo", ...hooks },
      });
    const hooked = launch({ terminal });
    expect(hooked.environment.LERVO_HOOK_BATCH_END).toBe("1");
    expect(hooked.settingsFile?.content).toContain("PostToolBatch");
    expect(launch({}).environment).not.toHaveProperty("LERVO_HOOK_BATCH_END");
  });

  it("counts any group that runs a handler, whatever its matcher, in any merged file", async () => {
    const command = "lervo terminal hook --provider claude --contract 2";
    const user = await folder({
      ".claude/settings.json": JSON.stringify({
        hooks: {
          PreToolUse: [
            { matcher: "Agent", hooks: [{ type: "command", command: `${command} --every-reply` }] },
          ],
          SessionStart: [
            {
              matcher: "startup",
              hooks: [{ type: "command", command: `${command} --rule-part 8` }],
            },
          ],
        },
      }),
    });
    const project = await folder({
      ".claude/settings.json": settings(
        EVERY_EVENT,
        command,
        (name) => name !== "PreToolUse --every-reply" && name !== EVERY_PART[7],
      ),
    });
    const planned = await plan(project, { home: user });
    // The part runs at a startup already, so it is added for the other sources alone.
    expect(planned?.handlers).toMatchObject([
      { event: "SessionStart", option: "--rule-part 8", matcher: "clear|compact|fork" },
    ]);
    expect(planned).not.toHaveProperty("environment");
  });

  it("runs the host launcher, quoted as one shell word, only when it is this CLI's launcher", async () => {
    const launcherPath = await hostLauncher();
    const quoted = `'${launcherPath.replaceAll("'", `'"'"'`)}'`;
    expect(await plan(await folder({}), { launcher: launcherPath })).toMatchObject({
      command: `node ${quoted} --provider claude --contract 2`,
      via: "launcher",
    });
    const tampered = await hostLauncher("process.exit(0);\n");
    expect((await plan(await folder({}), { launcher: tampered }))?.via).toBe("cli");
  });

  it("writes the launcher path with forward slashes on Windows", async () => {
    const launcherPath = await hostLauncher();
    const windows = await plan(await folder({}), { launcher: launcherPath, platform: "win32" });
    expect(windows?.command).not.toContain("\\");
  });

  it("records only the planned events the written settings run", () => {
    const hooks = {
      command: "lervo terminal hook --provider claude --contract 2",
      events: [{ name: "SessionStart" as const, matcher: "resume" }, { name: "Stop" as const }],
      via: "cli" as const,
    };
    const written = (entries: object) => ({ content: JSON.stringify({ hooks: entries }) });
    const handler = (matcher?: string) => [
      { ...(matcher === undefined ? {} : { matcher }), hooks: [{ command: hooks.command }] },
    ];
    expect(
      writtenTerminalHooks(hooks, written({ SessionStart: handler("resume"), Stop: handler() })),
    ).toEqual({ events: ["SessionStart", "Stop"], via: "cli" });
    expect(
      writtenTerminalHooks(hooks, written({ SessionStart: handler(), Stop: handler() })),
    ).toEqual({ events: ["Stop"], via: "cli" });
    expect(writtenTerminalHooks(hooks, written({}))).toBeUndefined();
    expect(writtenTerminalHooks(hooks, null)).toBeUndefined();
  });

  it("adds nothing where the project, with comments and a symlinked file, hooks every event", async () => {
    const real = await folder({
      "settings.json": `// Lervo's hooks\n${settings(EVERY_EVENT).slice(0, -1)},}\n`,
    });
    const worktree = await folder({ [launcher]: "// launcher\n" });
    await mkdir(join(worktree, ".claude"));
    await symlink(join(real, "settings.json"), join(worktree, ".claude/settings.json"));
    expect(await plan(worktree)).toBeUndefined();
  });

  it("counts hooks in the user's settings, and a project hook only while its launcher exists", async () => {
    const home = await folder({
      ".claude/settings.json": settings(
        EVERY_EVENT,
        "lervo terminal hook --provider claude --contract 2",
      ),
    });
    expect(await plan(await folder({}), { home })).toBeUndefined();
    const noLauncher = await folder({
      ".claude/settings.json": settings(EVERY_EVENT),
    });
    // The four terminal events and every other handler run the missing launcher.
    expect((await plan(noLauncher))?.events).toHaveLength(4);
    expect((await plan(noLauncher))?.handlers).toHaveLength(EVERY_HANDLER.length);
  });

  it("adds only the SessionStart sources a project's matcher leaves out", async () => {
    const worktree = await folder({
      [launcher]: "// launcher\n",
      ".claude/settings.json": JSON.stringify({
        hooks: {
          SessionStart: [
            { matcher: "startup|clear", hooks: [{ type: "command", command: projectCommand }] },
          ],
          UserPromptSubmit: [{ hooks: [{ type: "command", command: projectCommand }] }],
          Stop: [{ hooks: [{ type: "command", command: projectCommand }] }],
        },
      }),
    });
    expect((await plan(worktree))?.events).toEqual([
      { name: "SessionStart", matcher: "resume|compact|fork" },
      { name: "PreCompact" },
    ]);
  });

  it("adds the claim handler for a claiming conversation, unless the worktree's settings run it", async () => {
    const tools = "Edit|Write|MultiEdit|NotebookEdit|Bash";
    const hooked = settings(EVERY_EVENT, "lervo terminal hook --provider claude --contract 2");
    expect(await plan(await folder({ ".claude/settings.json": hooked }), { claims: true })).toEqual(
      {
        command: "lervo terminal hook --provider claude --contract 2",
        events: [{ name: "PreToolUse", matcher: tools }],
        via: "cli",
        claimCommand: "lervo terminal hook --provider claude --contract 2 --claim",
      },
    );
    const local = JSON.stringify({
      hooks: {
        PreToolUse: [
          {
            matcher: tools,
            hooks: [
              {
                type: "command",
                command: "node '/h/launcher.mjs' --provider claude --contract 2 --claim",
                timeout: 60,
              },
            ],
          },
        ],
      },
    });
    const claiming = await folder({
      ".claude/settings.json": hooked,
      ".claude/settings.local.json": local,
    });
    expect(await plan(claiming, { claims: true })).toBeUndefined();
    expect(await plan(await folder({ ".claude/settings.json": hooked }))).toBeUndefined();
    const planned = await plan(await folder({}), { claims: true });
    if (planned === undefined) throw new Error("no plan");
    const written = claudeSessionSettings("lervo hosted-hook", planned);
    expect(writtenTerminalHooks(planned, { content: written })).toEqual({
      events: ["SessionStart", "PreCompact", "UserPromptSubmit", "Stop", "PreToolUse"],
      via: "cli",
      handlers: names(planned.handlers),
    });
  });

  it("adds nothing for a provider that takes no hooks", async () => {
    expect(
      await hostedTerminalHooks(createCodexHostedSessionAdapter("/opt/codex"), await folder({})),
    ).toBeUndefined();
  });

  it("plans every provider's handlers within what the adapter contract accepts", async () => {
    // The contract takes one to eight tool names; a longer list would refuse the whole launch.
    for (const provider of PROVIDERS)
      expect(
        hostedSessionHooksProblem({
          settingsPath: "/state/s.json",
          command: "lervo",
          terminal: {
            command: "lervo terminal hook",
            events: [],
            handlers: missingTerminalHandlers(provider, [], false, "lervo terminal hook"),
          },
        }),
      ).toBeNull();
    const planned = await plan(await folder({}));
    if (planned === undefined) throw new Error("no plan");
    expect(
      hostedSessionHooksProblem({
        settingsPath: "/state/s.json",
        command: "lervo",
        terminal: planned,
      }),
    ).toBeNull();
  });
});
