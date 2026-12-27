import { readFile } from "node:fs/promises";
import { join } from "node:path";

import {
  ADVERTISED_NAMES_FIRST_BOUND,
  advertisedNames,
  applicationResultSchemas,
  coreLinkProtocolDocument,
  laterAdvertisedNames,
} from "@lervo/session-host-contract";
import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";

import { CommandFailure } from "../src/command-error-output.js";
import {
  type CoreLinkHandlers,
  CoreLinkServer,
  MAX_PENDING_TURN_USAGE,
} from "../src/core-link-server.js";
import { createHostedStreamDecoder, listHostedProviders } from "../src/hosted-session-adapters.js";
import type { WorkspaceStartResult } from "../src/workspace-start.js";

const document = coreLinkProtocolDocument();
const ajv = new Ajv2020({ strict: true });
ajv.addSchema(document);
const validResponse = ajv.getSchema(`${String(document.$id)}#/$defs/CoreLinkResponse`)!;
const validResult = (command: keyof typeof applicationResultSchemas) =>
  ajv.getSchema(`${String(document.$id)}#/$defs/${applicationResultSchemas[command].title}`)!;

const started: WorkspaceStartResult = {
  schemaVersion: 1,
  status: "started",
  workspaceId: "wsp_0123456789abcdef01234567",
  workstreamId: "wks_0123456789abcdef01234567",
  projectId: "prj_0123456789abcdef",
  branch: "lervo/fix-the-build-1a2b3c",
  sessionId: "0b5f7d8e-4a1c-4c2e-9f3a-1d2e3f4a5b6c",
  provider: "claude",
  launch: {
    program: "/opt/claude",
    arguments: ["--print"],
    environment: {},
    workingDirectory: "/work/app-wt/fix-the-build-1a2b3c",
    mode: "native",
    initialInput: "Fix the build.",
    environmentRemove: ["CLAUDECODE"],
    settingsFile: { path: "/state/hosted-settings/session.json", content: "{}\n" },
    systemPromptFile: null,
  },
  hostedEvents: "recorded",
};

/** Each `recordTurnUsage` call: the session and the models it carried. */
const recordedUsage: [string, (string | null)[]][] = [];
const elioSession = "3f1e2d3c-4b5a-4c6d-8e9f-0a1b2c3d4e5f";
/** The sessions other session hosts claim, as each `core.open` named them. */
const openedClaims: (readonly string[] | undefined)[] = [];
/** The workspace whose session reached its bound, so opening it starts a new one (ADR-0821). */
const rotatedWorkspace = "wsp_fedcba9876543210fedcba98";

function handlers(release?: Promise<void>): CoreLinkHandlers {
  return {
    async startWorkspace(arguments_) {
      await release;
      if (arguments_.instruction === "fail")
        throw new CommandFailure("workspace_start_failed", "failed", { stage: "workstream" });
      return started;
    },
    async openWorkspace(workspaceId, _mode, carried, claimedSessionDigests) {
      openedClaims.push(claimedSessionDigests);
      if (workspaceId !== rotatedWorkspace)
        throw new CommandFailure("workspace_not_found", "missing");
      const opened = {
        schemaVersion: 1 as const,
        status: "opened" as const,
        workspaceId,
        sessionId: "9d2e3f4a-5b6c-4d7e-8f9a-0b1c2d3e4f5a",
        provider: "claude",
        resumed: false,
        transcript: false,
        launch: { ...started.launch, initialInput: null },
        hostedEvents: "recorded" as const,
      };
      // Only a session host that carries the conversation gets a session that continues another.
      return carried ? { ...opened, continues: started.sessionId } : opened;
    },
    async joinRoom(arguments_) {
      if (arguments_.agentId !== "agt_arin")
        throw new CommandFailure("mention_target_inactive", "inactive");
      return {
        schemaVersion: 1,
        status: "joined",
        workspaceId: started.workspaceId,
        sessionId: "7c1e2d3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f",
        agentId: "agt_arin",
        provider: "claude",
        resumed: false,
        transcript: false,
        launch: { ...started.launch, initialInput: "Is it in seconds?" },
        hostedEvents: "recorded",
      };
    },
    loadRoomContext: async (sessionId) =>
      sessionId === elioSession
        ? {
            workspaceId: started.workspaceId,
            projectId: started.projectId,
            agentId: "agt_elio",
            team: [
              { agentId: "agt_elio", displayName: "Elio", roleName: "Product Owner" },
              { agentId: "agt_arin", displayName: "Arin", roleName: "Researcher" },
            ],
            sessions: new Map([["agt_elio", elioSession]]),
          }
        : null,
    routeRoom: async (arguments_) => ({
      agents: String(arguments_.text).includes("@Arin") ? ["agt_arin"] : ["agt_elio"],
    }),
    listWorkspaces: async () => ({ workspaces: [] }),
    listRepositories: async () => ({ repositories: [{ projectId: "prj_1", name: "app" }] }),
    listProviders: () => listHostedProviders({ PATH: "" }),
    createDecoder: createHostedStreamDecoder,
    async readTranscript(workspaceId, { offset, after }) {
      if (workspaceId !== started.workspaceId)
        throw new CommandFailure("workspace_not_found", "missing");
      if (after === "gone") return { items: [], complete: true, afterLost: true };
      return {
        items: [
          { content: { kind: "user_message", text: "Fix the build." }, createdAtMs: 1000 + offset },
        ],
        complete: true,
        resume: { after: `${after ?? ""}+1`, settled: 1 },
      };
    },
    async retireWorkspace(workspaceId) {
      if (workspaceId !== started.workspaceId)
        throw new CommandFailure("workspace_has_changes", "changed");
      return { workspaceId, worktree: "removed", branch: "deleted" };
    },
    async leftWorktrees(workspaceId) {
      if (workspaceId !== started.workspaceId)
        throw new CommandFailure("workspace_not_found", "missing");
      return { workspaceId, leftWorktrees: [{ workspaceId, path: "/old/fix" }] };
    },
    async restoreWorkspace(workspaceId) {
      if (workspaceId !== "wsp_retired")
        throw new CommandFailure("git_failed", "failed", { stage: "changes" });
      return { ...started, restoredFrom: workspaceId };
    },
    recordOutgrownCommand: async (sessionId, command) => ({
      status: sessionId === started.sessionId && command.ended ? "recorded" : "unknown_session",
    }),
    recordSessionExit: async (sessionId, exitCode) => ({
      status: sessionId === started.sessionId && exitCode === null ? "recorded" : "unknown_session",
    }),
    async recordTurnUsage(sessionId, _accounting, usage) {
      recordedUsage.push([sessionId, usage.map((turn) => turn.model)]);
      return { status: "recorded", recorded: usage.length, duplicates: 0, dropped: 0 };
    },
  };
}

async function* input(lines: readonly unknown[]) {
  for (const line of lines) yield `${typeof line === "string" ? line : JSON.stringify(line)}\n`;
}

async function serve(lines: readonly unknown[], release?: Promise<void>) {
  const written: Record<string, unknown>[] = [];
  const end = await new CoreLinkServer(handlers(release), (line) =>
    written.push(JSON.parse(line) as Record<string, unknown>),
  ).serve(input(lines));
  for (const response of written)
    expect(validResponse(response), JSON.stringify(response)).toBe(true);
  return { end, written };
}

describe("the core-link server", () => {
  it("answers commands with the launch, and failures with their code and stage", async () => {
    const { end, written } = await serve([
      {
        kind: "core.command",
        id: 1,
        command: "workspace.start",
        arguments: { instruction: "go", repository: "prj_1" },
      },
      {
        kind: "core.command",
        id: 2,
        command: "workspace.start",
        arguments: { instruction: "fail", repository: "prj_1" },
      },
      { kind: "core.open", id: 3, workspaceId: "wsp_0123456789abcdef01234567" },
    ]);
    expect(end).toBe("input_closed");
    expect(written.find((response) => response.id === 1)).toMatchObject({
      kind: "core.result",
      result: { workspaceId: started.workspaceId, branch: started.branch },
      launch: {
        sessionId: started.sessionId,
        conversationMode: "native",
        provider: "claude",
        initialInput: "Fix the build.",
        environmentRemove: ["CLAUDECODE"],
      },
    });
    // The core writes the settings file itself; the session host never receives it.
    expect(JSON.stringify(written)).not.toContain("hosted-settings");
    expect(written.find((response) => response.id === 2)).toEqual({
      kind: "core.failed",
      id: 2,
      code: "workspace_start_failed",
      stage: "workstream",
    });
    expect(written.find((response) => response.id === 3)).toEqual({
      kind: "core.failed",
      id: 3,
      code: "workspace_not_found",
    });
    expect(written.find((response) => response.id === 1)!.launch as object).not.toHaveProperty(
      "continues",
    );
  });

  it("hands core.open the sessions other session hosts claim, and refuses names of another form", async () => {
    openedClaims.length = 0;
    const open = { kind: "core.open", workspaceId: rotatedWorkspace };
    const claimedSessionDigests = ["0f".repeat(32)];
    await serve([
      { ...open, id: 1, claimedSessionDigests },
      { ...open, id: 2 },
    ]);
    expect(openedClaims).toEqual([claimedSessionDigests, undefined]);
    const { end } = await serve([{ ...open, id: 3, claimedSessionDigests: [started.sessionId] }]);
    expect(end).not.toBe("input_closed");
    expect(openedClaims).toHaveLength(2);
  });

  it("names the session a rotated session continues in core.open's launch", async () => {
    const { written } = await serve([
      { kind: "core.open", id: 1, workspaceId: rotatedWorkspace, carriesContinues: true },
      { kind: "core.open", id: 2, workspaceId: rotatedWorkspace },
    ]);
    // A session host that does not say it carries the conversation is never given one.
    expect(written.find((response) => response.id === 2)!.launch as object).not.toHaveProperty(
      "continues",
    );
    expect(written.find((response) => response.id === 1)).toMatchObject({
      kind: "core.result",
      launch: {
        sessionId: "9d2e3f4a-5b6c-4d7e-8f9a-0b1c2d3e4f5a",
        workspaceId: rotatedWorkspace,
        transcript: false,
        continues: started.sessionId,
      },
    });
  });

  it("answers workspace.retire with the result and passes on its failure", async () => {
    const { written } = await serve([
      {
        kind: "core.command",
        id: 1,
        command: "workspace.retire",
        arguments: { workspaceId: started.workspaceId },
      },
      {
        kind: "core.command",
        id: 2,
        command: "workspace.retire",
        arguments: { workspaceId: "wsp_other" },
      },
      {
        kind: "core.command",
        id: 3,
        command: "workspace.retire",
        arguments: { workspaceId: "../x" },
      },
    ]);
    const result = written.find((response) => response.id === 1);
    expect(result).toEqual({
      kind: "core.result",
      id: 1,
      result: { workspaceId: started.workspaceId, worktree: "removed", branch: "deleted" },
    });
    const valid = validResult("workspace.retire");
    expect(valid(result?.result), JSON.stringify(valid.errors)).toBe(true);
    expect(written.find((response) => response.id === 2)).toMatchObject({
      kind: "core.failed",
      code: "workspace_has_changes",
    });
    expect(written.find((response) => response.id === 3)).toMatchObject({
      kind: "core.failed",
      code: "workspace_not_found",
    });
  });

  it("answers workspace.left with the folders a removal left", async () => {
    const command = (id: number, workspaceId: string) => ({
      kind: "core.command",
      id,
      command: "workspace.left",
      arguments: { workspaceId },
    });
    const { written } = await serve([command(1, started.workspaceId), command(2, "../x")]);
    const answered = written.find((response) => response.id === 1);
    expect(answered).toEqual({
      kind: "core.result",
      id: 1,
      result: {
        workspaceId: started.workspaceId,
        leftWorktrees: [{ workspaceId: started.workspaceId, path: "/old/fix" }],
      },
    });
    const valid = validResult("workspace.left");
    expect(valid(answered?.result), JSON.stringify(valid.errors)).toBe(true);
    expect(written.find((response) => response.id === 2)).toMatchObject({
      kind: "core.failed",
      code: "workspace_not_found",
    });
  });

  it("answers workspace.restore with the new workspace's launch and passes on Git's step", async () => {
    const command = (id: number, workspaceId: string) => ({
      kind: "core.command",
      id,
      command: "workspace.restore",
      arguments: { workspaceId },
    });
    const { written } = await serve([
      command(1, "wsp_retired"),
      command(2, "wsp_other"),
      command(3, "../x"),
    ]);
    const restored = written.find((response) => response.id === 1);
    expect(restored).toMatchObject({
      kind: "core.result",
      result: { workspaceId: started.workspaceId, restoredFrom: "wsp_retired" },
      launch: { sessionId: started.sessionId, workspaceId: started.workspaceId },
    });
    const valid = validResult("workspace.restore");
    expect(valid(restored?.result), JSON.stringify(valid.errors)).toBe(true);
    expect(written.find((response) => response.id === 2)).toEqual({
      kind: "core.failed",
      id: 2,
      code: "git_failed",
      stage: "changes",
    });
    expect(written.find((response) => response.id === 3)).toMatchObject({
      kind: "core.failed",
      code: "workspace_not_found",
    });
  });

  it("refuses workspace.restore without starting a workspace when the core cannot restore", async () => {
    const { restoreWorkspace: _restore, ...withoutRestore } = handlers();
    let starts = 0;
    const written: Record<string, unknown>[] = [];
    await new CoreLinkServer(
      {
        ...withoutRestore,
        startWorkspace: async () => {
          starts += 1;
          return started;
        },
      },
      (line) => written.push(JSON.parse(line) as Record<string, unknown>),
    ).serve(
      input([
        {
          kind: "core.command",
          id: 1,
          command: "workspace.restore",
          arguments: { workspaceId: "wsp_retired" },
        },
      ]),
    );
    expect(written).toEqual([{ kind: "core.failed", id: 1, code: "command_unsupported" }]);
    expect(starts).toBe(0);
  });

  it("answers room.join with the joining agent's launch, and room.route with its agents", async () => {
    const { written } = await serve([
      {
        kind: "core.command",
        id: 1,
        command: "room.join",
        arguments: { workspaceId: started.workspaceId, agentId: "agt_arin", instruction: "go" },
      },
      {
        kind: "core.command",
        id: 2,
        command: "room.join",
        arguments: { workspaceId: started.workspaceId, agentId: "agt_gone", instruction: "go" },
      },
      {
        kind: "core.command",
        id: 3,
        command: "room.route",
        arguments: { workspaceId: started.workspaceId, text: "@Arin is it in seconds?" },
      },
    ]);
    const joined = written.find((response) => response.id === 1);
    expect(joined).toMatchObject({
      kind: "core.result",
      result: { agentId: "agt_arin", resumed: false, status: "joined" },
      launch: {
        sessionId: "7c1e2d3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f",
        initialInput: "Is it in seconds?",
      },
    });
    expect(validResult("room.join")(joined?.result)).toBe(true);
    expect(written.find((response) => response.id === 2)).toEqual({
      kind: "core.failed",
      id: 2,
      code: "mention_target_inactive",
    });
    const routed = written.find((response) => response.id === 3);
    expect(routed).toEqual({ kind: "core.result", id: 3, result: { agents: ["agt_arin"] } });
    expect(validResult("room.route")(routed?.result)).toBe(true);
  });

  it("shows its conversations in a session host that refuses more names than the first", async () => {
    // What the 0.27.24 session host checks the answer by, from its release.
    const held = JSON.parse(
      await readFile(
        join(import.meta.dirname, "fixtures/session-host-0.27.24/workspace-list.schema.json"),
        "utf8",
      ),
    ) as { $id: string };
    const older = new Ajv2020({ strict: true });
    older.addSchema(held);
    const accepts = older.getSchema(`${held.$id}#/$defs/WorkspaceListResult`)!;
    const { written } = await serve([
      { kind: "core.command", id: 1, command: "workspace.list", arguments: {} },
    ]);
    const list = written[0]?.result as { commands: string[]; laterCommands: string[] };
    expect(accepts(list), JSON.stringify(accepts.errors)).toBe(true);
    // The names since are why: that host refuses them in the list it reads, and takes any number
    // beside it, as a later session host does.
    expect(list.laterCommands).toContain("project.hooks.undo");
    expect(accepts({ ...list, commands: [...list.commands, ...list.laterCommands] })).toBe(false);
    const more = Array.from({ length: 200 }, (_, index) => {
      const letter = (at: number) => String.fromCharCode(97 + at);
      return `later.${letter(Math.floor(index / 26))}${letter(index % 26)}`;
    });
    const grown = { ...list, laterCommands: [...list.laterCommands, ...more] };
    expect(accepts(grown)).toBe(true);
    expect(validResult("workspace.list")(grown)).toBe(true);
  });

  it("answers list commands with their result and no launch", async () => {
    const { written } = await serve([
      { kind: "core.command", id: 1, command: "repository.list", arguments: {} },
      { kind: "core.command", id: 2, command: "workspace.list", arguments: {} },
      { kind: "core.command", id: 3, command: "provider.list", arguments: {} },
    ]);
    expect(written.slice(0, 2)).toEqual([
      {
        kind: "core.result",
        id: 1,
        result: { repositories: [{ projectId: "prj_1", name: "app" }] },
      },
      // The workspace list names every command past the base ones this core answers.
      {
        kind: "core.result",
        id: 2,
        result: {
          workspaces: [],
          commands: advertisedNames,
          laterCommands: laterAdvertisedNames,
        },
      },
    ]);
    // More would leave the conversation list of an installed session host without an answer.
    expect(advertisedNames.length).toBeLessThanOrEqual(ADVERTISED_NAMES_FIRST_BOUND);
    const providers = written[2]?.result as { providers: { provider: string }[] };
    expect(providers.providers.map((entry) => entry.provider)).toEqual(["claude", "codex"]);
    for (const [command, response] of [
      ["repository.list", written[0]],
      ["workspace.list", written[1]],
      ["provider.list", written[2]],
    ] as const) {
      const valid = validResult(command);
      expect(valid(response?.result), JSON.stringify(valid.errors)).toBe(true);
    }
  });

  it("answers what only a person can solve in the project it was asked about", async () => {
    const asked: unknown[] = [];
    const written: Record<string, unknown>[] = [];
    const found = {
      items: [
        {
          id: "git_index_lock_stale:1",
          code: "git_index_lock_stale",
          path: "/work/app/.git/index.lock",
          name: null,
          command: null,
          reason: null,
        },
      ],
      unread: ["session_block_unsupported"],
    };
    const read = { kind: "core.command", command: "attention.read", arguments: { projectId: "p" } };
    await new CoreLinkServer(
      {
        ...handlers(),
        async readAttention(arguments_) {
          asked.push(arguments_);
          if (asked.length > 1) throw new CommandFailure("repository_not_registered", "missing");
          return found;
        },
      },
      (line) => written.push(JSON.parse(line) as Record<string, unknown>),
    ).serve(
      input([
        { ...read, id: 1 },
        { ...read, id: 2 },
      ]),
    );
    expect(asked).toEqual([{ projectId: "p" }, { projectId: "p" }]);
    expect(written).toContainEqual({ kind: "core.result", id: 1, result: found });
    const valid = validResult("attention.read");
    expect(valid(found), JSON.stringify(valid.errors)).toBe(true);
    // A read that fails is told as failed, never as nothing to solve.
    expect(written).toContainEqual(
      expect.objectContaining({ kind: "core.failed", id: 2, code: "repository_not_registered" }),
    );
  });

  it("answers the session host's exit report", async () => {
    const { written } = await serve([
      { kind: "session.exited", id: 1, sessionId: started.sessionId, exitCode: null },
      { kind: "session.exited", id: 2, sessionId: started.sessionId, exitCode: 300 },
    ]);
    expect(written[0]).toEqual({ kind: "core.result", id: 1, result: { status: "recorded" } });
    // A malformed report ends the link like any malformed line.
    expect(written).toHaveLength(1);
  });

  it("answers the session host's report of a command it ended, and advertises that it takes it", async () => {
    const report = {
      kind: "session.command_outgrew",
      sessionId: started.sessionId,
      program: "Python",
      bytes: 13_000_000_000,
      limitBytes: 12_884_901_888,
      ended: true,
    };
    const { written } = await serve([
      { kind: "core.command", id: 1, command: "workspace.list", arguments: {} },
      { ...report, id: 2 },
      { ...report, id: 3, ended: "yes" },
    ]);
    const listed = written[0] as { result: { commands: string[] } };
    expect(listed.result.commands).toContain("session.command_outgrew");
    expect(written[1]).toEqual({ kind: "core.result", id: 2, result: { status: "recorded" } });
    // A malformed report ends the link like any malformed line.
    expect(written).toHaveLength(2);
  });

  it("takes the decoder of the run that ended in the exit report, and advertises that it does", async () => {
    const { written } = await serve([
      { kind: "core.command", id: 1, command: "workspace.list", arguments: {} },
      // The session host closes the run's decoder first, then reports the exit with its ID.
      { kind: "decoder.open", id: 2, decoderId: "dec_1", provider: "claude" },
      { kind: "decoder.close", id: 3, decoderId: "dec_1" },
      {
        kind: "session.exited",
        id: 4,
        sessionId: started.sessionId,
        exitCode: 0,
        decoderId: "dec_1",
      },
      // The decoder was closed, so the core no longer knows it.
      { kind: "decoder.output", id: 5, decoderId: "dec_1", data: "" },
    ]);
    const listed = written[0] as { result: { commands: string[] } };
    expect(listed.result.commands).toContain("session.decoder");
    // The report with the field passes the validator and is answered as one without it.
    expect(written[3]).toMatchObject({ kind: "core.result", id: 4 });
    expect(written[4]).toEqual({ kind: "core.failed", id: 5, code: "decoder_not_found" });
  });

  it("gives the bytes that stop a turn with the opening, only to a session host that asked", async () => {
    const { written } = await serve([
      { kind: "core.command", id: 1, command: "workspace.list", arguments: {} },
      { kind: "decoder.open", id: 2, decoderId: "dec_1", provider: "claude", stopInput: true },
      { kind: "decoder.open", id: 3, decoderId: "dec_2", provider: "claude" },
    ]);
    const listed = written[0] as { result: { commands: string[] } };
    expect(listed.result.commands).toContain("decoder.stop_input");
    const { stopInput } = written[1] as { stopInput: string };
    expect(JSON.parse(Buffer.from(stopInput, "base64").toString())).toMatchObject({
      type: "control_request",
      request: { subtype: "interrupt" },
    });
    expect(written[2]).toEqual({ kind: "decoder.decoded", id: 3, events: [] });
  });

  it("opens a decoder inside a running turn when the session host moved it there", async () => {
    // pli_394cf43f: the session host leaves a replaced core at a line boundary inside a turn.
    const { written } = await serve([
      { kind: "core.command", id: 1, command: "workspace.list", arguments: {} },
      { kind: "decoder.open", id: 2, decoderId: "dec_1", provider: "claude", inTurn: true },
      { kind: "decoder.interrupt", id: 3, decoderId: "dec_1" },
      { kind: "decoder.open", id: 4, decoderId: "dec_2", provider: "claude" },
      { kind: "decoder.interrupt", id: 5, decoderId: "dec_2" },
    ]);
    const listed = written[0] as { result: { commands: string[] } };
    expect(listed.result.commands).toContain("decoder.in_turn");
    // The moved turn stops on the current core; a decoder opened between turns has none to stop.
    const stop = written.find((response) => response.id === 3) as { input: string };
    expect(JSON.parse(Buffer.from(stop.input, "base64").toString())).toMatchObject({
      type: "control_request",
      request: { subtype: "interrupt" },
    });
    expect(written.find((response) => response.id === 5)).toMatchObject({ input: "" });
  });

  it("carries what a turn does only to a session host that asked, apart from events", async () => {
    const output = (value: Record<string, unknown>) =>
      Buffer.from(`${JSON.stringify(value)}\n`).toString("base64");
    const requesting = output({ type: "system", subtype: "status", status: "requesting" });
    const { written } = await serve([
      { kind: "core.command", id: 1, command: "workspace.list", arguments: {} },
      { kind: "decoder.open", id: 2, decoderId: "dec_1", provider: "claude", activity: true },
      { kind: "decoder.output", id: 3, decoderId: "dec_1", data: requesting },
      // Nothing changed, so the answer carries no activity.
      { kind: "decoder.output", id: 4, decoderId: "dec_1", data: requesting },
      { kind: "decoder.open", id: 5, decoderId: "dec_2", provider: "claude" },
      { kind: "decoder.output", id: 6, decoderId: "dec_2", data: requesting },
    ]);
    const listed = written[0] as { result: { commands: string[] } };
    expect(listed.result.commands).toContain("session.activity");
    // A status line is no decoded output, so it never makes the session look busy.
    expect(written[2]).toEqual({
      kind: "decoder.decoded",
      id: 3,
      events: [],
      activity: { state: "waiting" },
    });
    expect(written[3]).toEqual({ kind: "decoder.decoded", id: 4, events: [] });
    expect(written[5]).toEqual({ kind: "decoder.decoded", id: 6, events: [] });
  });

  it("keeps what a decoder reads as its last successful open set it", async () => {
    const report = Buffer.from(
      `${JSON.stringify({ type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "t1", task_type: "local_bash", description: "Sleep" }] })}\n`,
    ).toString("base64");
    const { written } = await serve([
      { kind: "decoder.open", id: 1, decoderId: "dec_1", provider: "claude" },
      // An open that fails asks for background work, but the decoder stays as it was opened.
      { kind: "decoder.open", id: 2, decoderId: "dec_1", provider: "nobody", background: true },
      { kind: "decoder.output", id: 3, decoderId: "dec_1", data: report },
    ]);
    expect(written[1]).toMatchObject({ kind: "core.failed", id: 2 });
    expect(written[2]).toEqual({ kind: "decoder.decoded", id: 3, events: [] });
  });

  it("carries the provider's background work only to a session host that asked, apart from events", async () => {
    const report = (tasks: readonly Record<string, unknown>[]) =>
      Buffer.from(
        `${JSON.stringify({ type: "system", subtype: "background_tasks_changed", tasks })}\n`,
      ).toString("base64");
    const sleeping = { task_id: "bulq0wkjq", task_type: "local_bash", description: "Sleep 6" };
    const { written } = await serve([
      { kind: "core.command", id: 1, command: "workspace.list", arguments: {} },
      { kind: "decoder.open", id: 2, decoderId: "dec_1", provider: "claude", background: true },
      { kind: "decoder.output", id: 3, decoderId: "dec_1", data: report([sleeping]) },
      // Nothing changed, so the answer carries no snapshot.
      { kind: "decoder.output", id: 4, decoderId: "dec_1", data: report([sleeping]) },
      { kind: "decoder.output", id: 5, decoderId: "dec_1", data: report([]) },
      // A session host that did not ask gets none.
      { kind: "decoder.open", id: 6, decoderId: "dec_2", provider: "claude" },
      { kind: "decoder.output", id: 7, decoderId: "dec_2", data: report([sleeping]) },
      // The exit report's counts pass the validator.
      {
        kind: "session.exited",
        id: 8,
        sessionId: started.sessionId,
        exitCode: 0,
        backgroundTasks: { command: 1, subagent: 0, monitor: 0, other: 0 },
      },
    ]);
    const listed = written[0] as { result: { commands: string[] } };
    expect(listed.result.commands).toContain("session.background");
    // Background work is no decoded output, so it never makes the session's turn look busy.
    expect(written[2]).toEqual({
      kind: "decoder.decoded",
      id: 3,
      events: [],
      background: {
        tasks: [
          {
            id: "bulq0wkjq",
            kind: "command",
            description: "Sleep 6",
            startedAtMs: expect.any(Number),
          },
        ],
      },
    });
    expect(written[3]).toEqual({ kind: "decoder.decoded", id: 4, events: [] });
    expect(written[4]).toEqual({
      kind: "decoder.decoded",
      id: 5,
      events: [],
      background: { tasks: [] },
    });
    expect(written[6]).toEqual({ kind: "decoder.decoded", id: 7, events: [] });
    expect(written[7]).toMatchObject({ kind: "core.result", id: 8 });
  });

  it("answers decoder requests while a command still runs", async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const output = Buffer.from(
      `${JSON.stringify({ type: "result", subtype: "success", is_error: false })}\n`,
    ).toString("base64");
    const serving = serve(
      [
        {
          kind: "core.command",
          id: 1,
          command: "workspace.start",
          arguments: { instruction: "go", repository: "prj_1" },
        },
        { kind: "decoder.open", id: 2, decoderId: "dec_1", provider: "claude" },
        { kind: "decoder.send", id: 3, decoderId: "dec_1", text: "Hello" },
        { kind: "decoder.output", id: 4, decoderId: "dec_1", data: output },
        { kind: "decoder.close", id: 5, decoderId: "dec_1" },
        { kind: "decoder.output", id: 6, decoderId: "dec_1", data: output },
        { kind: "decoder.open", id: 7, decoderId: "dec_2", provider: "codex" },
      ],
      gate.finally(() => undefined),
    );
    setTimeout(release, 20);
    const { written } = await serving;
    expect(written.map((response) => response.id)).toEqual([2, 3, 4, 5, 6, 7, 1]);
    expect(written[1]).toMatchObject({
      events: [{ kind: "item" }, { kind: "status", event: "turn_started" }],
    });
    expect(
      JSON.parse(Buffer.from(String(written[1]?.input), "base64").toString("utf8")),
    ).toMatchObject({ type: "user" });
    expect(written[2]).toMatchObject({ events: [{ kind: "status", event: "turn_finished" }] });
    expect(written[4]).toMatchObject({ kind: "core.failed", code: "decoder_not_found" });
    expect(written[5]).toMatchObject({
      kind: "core.failed",
      code: "conversation_mode_unsupported",
    });
  });

  it("answers decoder.interrupt with the bytes that stop the turn, or interrupt_unsupported", async () => {
    const { written } = await serve([
      { kind: "decoder.open", id: 1, decoderId: "dec_1", provider: "claude" },
      { kind: "decoder.interrupt", id: 2, decoderId: "dec_1" },
      { kind: "decoder.send", id: 3, decoderId: "dec_1", text: "Count to 300." },
      { kind: "decoder.interrupt", id: 4, decoderId: "dec_1" },
      { kind: "decoder.interrupt", id: 5, decoderId: "dec_missing" },
    ]);
    const sentInput = (id: number) =>
      Buffer.from(String(written.find((response) => response.id === id)?.input), "base64").toString(
        "utf8",
      );
    // With no turn running there is nothing to send.
    expect(sentInput(2)).toBe("");
    expect(JSON.parse(sentInput(4))).toMatchObject({
      type: "control_request",
      request: { subtype: "interrupt" },
    });
    expect(written.find((response) => response.id === 5)).toMatchObject({
      kind: "core.failed",
      code: "decoder_not_found",
    });

    // A provider whose decoder cannot stop a turn says so.
    const refused: Record<string, unknown>[] = [];
    await new CoreLinkServer(
      {
        ...handlers(),
        createDecoder: () => ({
          send: () => ({ input: new Uint8Array(), events: [] }),
          output: () => [],
        }),
      },
      (line) => refused.push(JSON.parse(line) as Record<string, unknown>),
    ).serve(
      input([
        { kind: "decoder.open", id: 1, decoderId: "dec_1", provider: "claude" },
        { kind: "decoder.interrupt", id: 2, decoderId: "dec_1" },
      ]),
    );
    expect(refused[1]).toMatchObject({ kind: "core.failed", id: 2, code: "interrupt_unsupported" });
  });

  it("shows a question with choices, answers it once, and writes the decoder's own answers", async () => {
    const line = (value: object) => Buffer.from(`${JSON.stringify(value)}\n`).toString("base64");
    const asked = line({
      type: "control_request",
      request_id: "req_1",
      request: {
        subtype: "can_use_tool",
        tool_name: "AskUserQuestion",
        input: {
          questions: [
            {
              question: "Which color?",
              header: "Color",
              multiSelect: false,
              options: [
                { label: "Red", description: "" },
                { label: "Blue", description: "" },
              ],
            },
          ],
        },
      },
    });
    const tool = line({
      type: "control_request",
      request_id: "req_2",
      request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "ls" } },
    });
    const { written } = await serve([
      { kind: "decoder.open", id: 1, decoderId: "dec_1", provider: "claude" },
      { kind: "decoder.output", id: 2, decoderId: "dec_1", data: asked },
      { kind: "decoder.output", id: 3, decoderId: "dec_1", data: tool },
      {
        kind: "decoder.answer",
        id: 4,
        decoderId: "dec_1",
        requestId: "req_1",
        answers: { "Which color?": "Blue" },
      },
      {
        kind: "decoder.answer",
        id: 5,
        decoderId: "dec_1",
        requestId: "req_1",
        answers: { "Which color?": "Red" },
      },
    ]);
    const response = (id: number) => written.find((entry) => entry.id === id);
    const sent = (id: number) =>
      Buffer.from(String(response(id)?.input), "base64").toString("utf8");
    expect(written.every((entry) => validResponse(entry))).toBe(true);
    expect(response(2)).toMatchObject({
      events: [
        { kind: "item", content: { kind: "question", choices: { requestId: "req_1" } } },
        { kind: "status", event: "question_asked" },
      ],
    });
    expect(response(2)?.input).toBeUndefined();
    expect(JSON.parse(sent(3))).toMatchObject({
      response: { request_id: "req_2", response: { behavior: "allow" } },
    });
    expect(JSON.parse(sent(4))).toMatchObject({
      response: {
        request_id: "req_1",
        response: { updatedInput: { answers: { "Which color?": "Blue" } } },
      },
    });
    expect(response(5)).toMatchObject({ kind: "core.failed", code: "question_not_open" });
  });

  it("writes images into the user's message, or answers images_unsupported", async () => {
    // A 2×1 PNG header is enough for the mark's size.
    const png = Buffer.from(
      "89504e470d0a1a0a0000000d49484452000000020000000108060000001f15c489",
      "hex",
    ).toString("base64");
    const { written } = await serve([
      { kind: "decoder.open", id: 1, decoderId: "dec_1", provider: "claude" },
      {
        kind: "decoder.send",
        id: 2,
        decoderId: "dec_1",
        text: "",
        images: [{ mediaType: "image/png", data: png }],
      },
    ]);
    const answer = written.find((response) => response.id === 2) as {
      input: string;
      events: { content?: unknown }[];
    };
    expect(JSON.parse(Buffer.from(answer.input, "base64").toString("utf8"))).toEqual({
      type: "user",
      message: {
        role: "user",
        content: [
          // Images alone carry Claude Code's placeholder, so prompt hooks read a prompt.
          { type: "text", text: "[Image #1]" },
          { type: "image", source: { type: "base64", media_type: "image/png", data: png } },
        ],
      },
    });
    expect(answer.events[0]?.content).toEqual({
      kind: "user_message",
      text: "",
      images: [
        {
          mediaType: "image/png",
          width: 2,
          height: 1,
          imageId: "535576c2c306112bc2ee4680abf9b52d6e29cf98b0324f0a11c60a4f12be9e36",
        },
      ],
    });

    // A provider whose decoder cannot carry images says so.
    const refused: Record<string, unknown>[] = [];
    await new CoreLinkServer(
      {
        ...handlers(),
        createDecoder: () => ({
          send: () => ({ input: new Uint8Array(), events: [] }),
          output: () => [],
        }),
      },
      (line) => refused.push(JSON.parse(line) as Record<string, unknown>),
    ).serve(
      input([
        { kind: "decoder.open", id: 1, decoderId: "dec_1", provider: "claude" },
        {
          kind: "decoder.send",
          id: 2,
          decoderId: "dec_1",
          text: "See",
          images: [{ mediaType: "image/png", data: png }],
        },
      ]),
    );
    expect(refused[1]).toMatchObject({ kind: "core.failed", id: 2, code: "images_unsupported" });
  });

  it("ends the link on a line that breaks the protocol", async () => {
    const { end, written } = await serve([
      { kind: "decoder.open", id: 1, decoderId: "dec_1", provider: "claude" },
      { kind: "core.command", id: 2, command: "workspace.delete", arguments: {} },
      { kind: "decoder.close", id: 3, decoderId: "dec_1" },
    ]);
    expect(end).toBe("message_invalid");
    expect(written.map((response) => response.id)).toEqual([1]);
    expect((await serve(["not json"])).end).toBe("message_invalid");
  });

  it("answers transcript pages and their failures by request", async () => {
    const { written, end } = await serve([
      { kind: "transcript.read", id: 1, workspaceId: started.workspaceId, offset: 0, limit: 500 },
      { kind: "transcript.read", id: 2, workspaceId: "wsp_missing", offset: 0, limit: 500 },
    ]);
    expect(end).toBe("input_closed");
    expect(written.find((response) => response.id === 1)).toEqual({
      kind: "transcript.page",
      id: 1,
      items: [{ content: { kind: "user_message", text: "Fix the build." }, createdAtMs: 1000 }],
      complete: true,
    });
    expect(written.find((response) => response.id === 2)).toMatchObject({
      kind: "core.failed",
      code: "workspace_not_found",
    });
  });

  it("gives a page's mark only to a session host that asked, and reads after one it sends (ADR-0824)", async () => {
    const read = { kind: "transcript.read", workspaceId: started.workspaceId, offset: 0, limit: 9 };
    const { written } = await serve([
      { ...read, id: 1, resume: true, after: "A" },
      { ...read, id: 2, resume: true, after: "gone" },
      { ...read, id: 3, after: "A" },
    ]);
    expect(written.find((response) => response.id === 1)).toMatchObject({
      complete: true,
      resume: { after: "A+1", settled: 1 },
    });
    expect(written.find((response) => response.id === 2)).toEqual({
      kind: "transcript.page",
      id: 2,
      items: [],
      complete: true,
      afterLost: true,
    });
    expect(written.find((response) => response.id === 3)).not.toHaveProperty("resume");
  });

  it("annotates decoded items and transcript pages before the session host receives them", async () => {
    const tool = {
      kind: "tool_activity" as const,
      name: "Bash",
      status: "succeeded" as const,
      calls: 1,
      detail: { subject: { kind: "command" as const, text: 'lervo knowledge query "x"' } },
    };
    const written: Record<string, unknown>[] = [];
    await new CoreLinkServer(
      {
        ...handlers(),
        createDecoder: () => ({
          send: () => ({ input: new Uint8Array(), events: [] }),
          output: () => [{ kind: "item", content: tool, createdAtMs: 1 }],
        }),
        readTranscript: async () => ({
          items: [{ content: tool, createdAtMs: 1 }],
          complete: true,
        }),
        annotate: (content) =>
          content.kind === "tool_activity" && content.detail !== undefined
            ? { ...content, detail: { ...content.detail, lervo: { command: "knowledge query" } } }
            : content,
      },
      (line) => written.push(JSON.parse(line) as Record<string, unknown>),
    ).serve(
      input([
        { kind: "decoder.open", id: 1, decoderId: "dec_1", provider: "claude" },
        { kind: "decoder.output", id: 2, decoderId: "dec_1", data: "" },
        { kind: "transcript.read", id: 3, workspaceId: started.workspaceId, offset: 0, limit: 500 },
      ]),
    );
    for (const response of written)
      expect(validResponse(response), JSON.stringify(response)).toBe(true);
    const lervo = { command: "knowledge query" };
    expect(written.find((response) => response.id === 2)).toMatchObject({
      events: [{ content: { detail: { lervo } } }],
    });
    expect(written.find((response) => response.id === 3)).toMatchObject({
      items: [{ content: { detail: { lervo } } }],
    });
  });

  it("never passes a shell output on, even without an annotation", async () => {
    const written: Record<string, unknown>[] = [];
    await new CoreLinkServer(
      {
        ...handlers(),
        createDecoder: () => ({
          send: () => ({ input: new Uint8Array(), events: [] }),
          output: () => [
            {
              kind: "item",
              content: {
                kind: "tool_activity",
                name: "Bash",
                status: "succeeded",
                calls: 1,
                detail: { subject: { kind: "command", text: "cat secret.txt" } },
                output: "the file's text",
              },
              createdAtMs: 1,
            },
          ],
        }),
      },
      (line) => written.push(JSON.parse(line) as Record<string, unknown>),
    ).serve(
      input([
        { kind: "decoder.open", id: 1, decoderId: "dec_1", provider: "claude" },
        { kind: "decoder.output", id: 2, decoderId: "dec_1", data: "" },
      ]),
    );
    expect(JSON.stringify(written)).not.toContain("the file's text");
    for (const response of written)
      expect(validResponse(response), JSON.stringify(response)).toBe(true);
  });

  it("delivers nothing for the names in a finished turn's text", async () => {
    const turn = Buffer.from(
      [
        {
          type: "assistant",
          message: { model: "m", content: [{ type: "text", text: "@Arin is it in seconds?" }] },
        },
        { type: "result", subtype: "success", uuid: "r1", result_index: 0 },
      ]
        .map((line) => `${JSON.stringify(line)}\n`)
        .join(""),
    ).toString("base64");
    const { written } = await serve([
      {
        kind: "decoder.open",
        id: 1,
        decoderId: "dec_room",
        provider: "claude",
        sessionId: elioSession,
        deliveries: true,
      },
      { kind: "decoder.send", id: 2, decoderId: "dec_room", text: "Implement retries." },
      { kind: "decoder.output", id: 3, decoderId: "dec_room", data: turn },
    ]);
    const answered = written.find((response) => response.id === 3) as { events: unknown[] };
    expect(answered.events.length).toBeGreaterThan(0);
    expect(answered).not.toHaveProperty("deliveries");
  });

  it("records a named session's turn usage after answering its decoded events", async () => {
    recordedUsage.length = 0;
    const result = (uuid: string) =>
      Buffer.from(
        `${JSON.stringify({
          type: "result",
          subtype: "success",
          uuid,
          result_index: 0,
          model_usage_since_last_result: {
            "claude-haiku-5-5": { inputTokens: 1, outputTokens: 2, costUSD: 0.01 },
          },
        })}\n`,
      ).toString("base64");
    const sessionId = started.sessionId;
    const { written } = await serve([
      { kind: "core.command", id: 1, command: "workspace.list", arguments: {} },
      { kind: "decoder.open", id: 2, decoderId: "dec_1", provider: "claude", sessionId },
      { kind: "decoder.output", id: 3, decoderId: "dec_1", data: result("r1") },
      // A decoder the session host did not name records nothing.
      { kind: "decoder.open", id: 4, decoderId: "dec_2", provider: "claude" },
      { kind: "decoder.output", id: 5, decoderId: "dec_2", data: result("r2") },
    ]);
    const list = written.find((response) => response.id === 1)?.result as { commands: string[] };
    expect(list.commands).toContain("decoder.session");
    expect(list.commands).toContain("decoder.interrupt");
    expect(list.commands).toContain("decoder.images");
    expect(written.find((response) => response.id === 3)).toMatchObject({
      kind: "decoder.decoded",
    });
    expect(recordedUsage).toEqual([[sessionId, ["claude-haiku-5-5"]]]);
  });

  it("records an unnamed decoder's turns once the session host names it", async () => {
    recordedUsage.length = 0;
    const result = (uuid: string) =>
      Buffer.from(
        `${JSON.stringify({
          type: "result",
          subtype: "success",
          uuid,
          result_index: 0,
          model_usage_since_last_result: {
            "claude-haiku-5-5": { inputTokens: 1, outputTokens: 2, costUSD: 0.01 },
          },
        })}\n`,
      ).toString("base64");
    const sessionId = started.sessionId;
    const server = new CoreLinkServer(handlers(), () => undefined);
    await server.serve(
      input([
        // Opened before its process advertised decoder.session: the first turn is held.
        { kind: "decoder.open", id: 1, decoderId: "dec_1", provider: "claude" },
        { kind: "decoder.output", id: 2, decoderId: "dec_1", data: result("r1") },
        // Named before the next turn: the same decoder keeps going and the held turn records.
        { kind: "decoder.open", id: 3, decoderId: "dec_1", provider: "claude", sessionId },
        { kind: "decoder.output", id: 4, decoderId: "dec_1", data: result("r2") },
      ]),
    );
    expect(recordedUsage).toEqual([
      [sessionId, ["claude-haiku-5-5"]],
      [sessionId, ["claude-haiku-5-5"]],
    ]);
    expect(server.usage.dropped).toBe(0);
  });

  it("counts an unnamed decoder's usage past its bound as dropped", async () => {
    recordedUsage.length = 0;
    const turns = Array.from({ length: MAX_PENDING_TURN_USAGE + 3 }, (_, index) =>
      JSON.stringify({
        type: "result",
        subtype: "success",
        uuid: `r${index}`,
        result_index: index,
        model_usage_since_last_result: {
          "claude-haiku-5-5": { inputTokens: 1, outputTokens: 2, costUSD: 0.01 },
        },
      }),
    ).join("\n");
    const server = new CoreLinkServer(handlers(), () => undefined);
    await server.serve(
      input([
        { kind: "decoder.open", id: 1, decoderId: "dec_1", provider: "claude" },
        {
          kind: "decoder.output",
          id: 2,
          decoderId: "dec_1",
          data: Buffer.from(`${turns}\n`).toString("base64"),
        },
      ]),
    );
    expect(server.usage.dropped).toBe(3);
    expect(recordedUsage).toEqual([]);
  });
});
