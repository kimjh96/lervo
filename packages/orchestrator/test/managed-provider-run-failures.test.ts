import { execFileSync } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  cleanupManagedFixtures,
  createManagedFixture,
  failOnEventType,
  MemoryArtifactStore,
  providerRunInput,
  runId,
} from "./fixture.js";
import { coordinator } from "./managed-provider-run-test-harness.js";
import { FakeManagedAdapter } from "./provider-run-fake-adapter.js";

afterEach(cleanupManagedFixtures);

describe("managed provider failure boundaries", () => {
  it("persists only bounded provider transport evidence for a failed adapter start", async () => {
    const data = await createManagedFixture();
    const artifacts = new MemoryArtifactStore();
    const adapter = new FakeManagedAdapter("codex", {
      startFailure: Object.assign(new Error("private provider detail"), {
        providerFailureDiagnostic: {
          provider: "codex",
          operation: "session_start",
          failureKind: "server_rejected",
          transportCode: -32000,
        },
      }),
    });
    await expect(
      coordinator(adapter, data.root, data.store, undefined, artifacts).run({
        ...providerRunInput(),
        repositoryRoot: data.root,
      }),
    ).rejects.toMatchObject({ code: "provider_start_failed" });
    const terminal = data.store.list({ runId }).at(-1)!;
    expect(terminal.payload).toMatchObject({
      failureCode: "provider_start_failed",
      retryable: false,
    });
    const diagnostic = String(terminal.payload.diagnosticDigest);
    const artifact = new TextDecoder().decode(
      await artifacts.get(`lervo-cas://sha256/${diagnostic.slice(7)}`),
    );
    expect(JSON.parse(artifact)).toMatchObject({
      failures: [
        {
          code: "provider_start_failed",
          phase: "adapter_start",
          retryable: false,
          providerDiagnostic: {
            provider: "codex",
            operation: "session_start",
            failureKind: "server_rejected",
            transportCode: -32000,
          },
        },
      ],
    });
    expect(artifact).not.toContain("private provider detail");
    data.store.close();
  });

  it("preserves capability activation failures raised while starting a provider", async () => {
    const data = await createManagedFixture();
    const adapter = new FakeManagedAdapter("claude", { failActivationAtStart: true });
    const run = coordinator(adapter, data.root, data.store).run({
      ...providerRunInput(),
      repositoryRoot: data.root,
    });

    await expect(run).rejects.toMatchObject({ code: "capability_activation_failed" });
    expect(data.store.list({ runId }).at(-1)?.payload).toMatchObject({
      failureCode: "capability_activation_failed",
      retryable: false,
    });
    data.store.close();
  });

  it("rejects a terminal signal that belongs to another provider turn", async () => {
    const data = await createManagedFixture();
    const adapter = new FakeManagedAdapter("codex", { terminalTurnId: "foreign-turn" });
    const run = coordinator(adapter, data.root, data.store).run({
      ...providerRunInput(),
      repositoryRoot: data.root,
    });

    await expect(run).rejects.toMatchObject({ code: "contract_validation_failed" });
    expect(adapter.stopReason).toBe("failed");
    expect(data.store.list({ runId }).at(-1)?.payload).toMatchObject({
      failureCode: "contract_validation_failed",
    });
    data.store.close();
  });

  it("refuses a turn whose Lervo-written text asks to copy a hash, for any adapter (ADR-0608)", async () => {
    const owner = "Copy the release commit SHA exactly into the changelog.";
    const refused = await createManagedFixture();
    const adapter = new FakeManagedAdapter("codex");
    await expect(
      coordinator(adapter, refused.root, refused.store).run({
        ...providerRunInput(),
        repositoryRoot: refused.root,
        instructions: `${owner}\nReport the result.`,
      }),
    ).rejects.toThrow();
    expect(adapter.turnRequests).toEqual([]);
    refused.store.close();
    // The same words from the owner, declared, reach the adapter with their declaration.
    const declared = await createManagedFixture();
    const accepted = new FakeManagedAdapter("codex");
    await coordinator(accepted, declared.root, declared.store).run({
      ...providerRunInput(),
      repositoryRoot: declared.root,
      instructions: `${owner}\nReport the result.`,
      untrustedInstructions: [owner, ""],
    });
    expect(accepted.turnRequests[0]).toMatchObject({ untrustedInstructions: [owner] });
    declared.store.close();
  });

  it("classifies an adapter event stream failure separately from a failed turn", async () => {
    const data = await createManagedFixture();
    const adapter = new FakeManagedAdapter("codex", { streamFailure: true });
    const run = coordinator(adapter, data.root, data.store).run({
      ...providerRunInput(),
      repositoryRoot: data.root,
    });

    await expect(run).rejects.toMatchObject({ code: "provider_stream_failed" });
    expect(adapter.stopReason).toBe("failed");
    expect(data.store.list({ runId }).at(-1)?.payload).toMatchObject({
      failureCode: "provider_stream_failed",
      retryable: false,
    });
    data.store.close();
  });

  it("fails closed before persisting signals beyond the configured provider bound", async () => {
    const data = await createManagedFixture();
    const adapter = new FakeManagedAdapter("codex", { extraToolEvents: 3 });
    const run = coordinator(adapter, data.root, data.store, undefined, undefined, undefined, 4).run(
      {
        ...providerRunInput(),
        repositoryRoot: data.root,
      },
    );

    await expect(run).rejects.toMatchObject({ code: "provider_stream_failed" });
    expect(adapter.stopReason).toBe("failed");
    expect(data.store.list({ runId }).at(-1)?.payload).toMatchObject({
      failureCode: "provider_stream_failed",
    });
    data.store.close();
  });

  it("rejects an invalid provider signal bound before starting the adapter", async () => {
    const data = await createManagedFixture();
    const adapter = new FakeManagedAdapter("codex");

    expect(() =>
      coordinator(adapter, data.root, data.store, undefined, undefined, undefined, 0),
    ).toThrow(expect.objectContaining({ code: "contract_validation_failed" }));
    expect(adapter.calls).not.toContain("start");
    expect(data.store.list({ runId })).toHaveLength(0);
    data.store.close();
  });

  it("records and stops a provider command that exceeds a zero-command boundary", async () => {
    const data = await createManagedFixture();
    const adapter = new FakeManagedAdapter("codex");
    const run = coordinator(
      adapter,
      data.root,
      data.store,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        maximumToolCalls: 1,
        maximumCommandExecutions: 0,
      },
    ).run({
      ...providerRunInput(),
      repositoryRoot: data.root,
    });

    await expect(run).rejects.toMatchObject({ code: "provider_command_limit_exceeded" });
    expect(adapter.stopReason).toBe("failed");
    expect(data.store.list({ runId }).map((event) => event.type)).toContain("command.executed");
    expect(data.store.list({ runId }).at(-1)?.payload).toMatchObject({
      failureCode: "provider_command_limit_exceeded",
      retryable: false,
    });
    data.store.close();
  });

  it.each([
    [1_001, "provider_token_limit_exceeded"],
    [1_000, null],
  ] as const)(
    "bounds turn-cumulative provider tokens to 1000 (observed %d)",
    async (usageTotalTokens, failureCode) => {
      const data = await createManagedFixture();
      const adapter = new FakeManagedAdapter("claude", { usageTotalTokens });
      const run = coordinator(
        adapter,
        data.root,
        data.store,
        undefined,
        undefined,
        undefined,
        undefined,
        { maximumTotalTokens: 1_000 },
      ).run({ ...providerRunInput(), repositoryRoot: data.root });
      if (failureCode === null) {
        await expect(run).resolves.toBeDefined();
      } else {
        await expect(run).rejects.toMatchObject({ code: failureCode });
        expect(adapter.stopReason).toBe("failed");
        expect(data.store.list({ runId }).at(-1)?.payload).toMatchObject({
          failureCode,
          retryable: false,
        });
      }
      data.store.close();
    },
  );

  it("records and stops a provider tool call that exceeds a zero-tool boundary", async () => {
    const data = await createManagedFixture();
    const adapter = new FakeManagedAdapter("claude");
    const run = coordinator(
      adapter,
      data.root,
      data.store,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        maximumToolCalls: 0,
        maximumCommandExecutions: 1,
      },
    ).run({
      ...providerRunInput(),
      repositoryRoot: data.root,
    });

    await expect(run).rejects.toMatchObject({ code: "provider_tool_limit_exceeded" });
    expect(adapter.stopReason).toBe("failed");
    expect(data.store.list({ runId }).map((event) => event.type)).toContain("tool.called");
    expect(data.store.list({ runId }).at(-1)?.payload).toMatchObject({
      failureCode: "provider_tool_limit_exceeded",
      retryable: false,
    });
    data.store.close();
  });

  it("rejects invalid provider interaction limits before starting the adapter", async () => {
    const data = await createManagedFixture();
    const adapter = new FakeManagedAdapter("claude");

    expect(() =>
      coordinator(adapter, data.root, data.store, undefined, undefined, undefined, undefined, {
        maximumToolCalls: -1,
        maximumCommandExecutions: 0,
      }),
    ).toThrow(expect.objectContaining({ code: "contract_validation_failed" }));
    expect(adapter.calls).not.toContain("start");
    data.store.close();
  });

  it("does not ignore an invalid provider signal that follows the terminal event", async () => {
    const data = await createManagedFixture();
    const adapter = new FakeManagedAdapter("claude", { postTerminalMismatch: true });
    const run = coordinator(adapter, data.root, data.store).run({
      ...providerRunInput(),
      repositoryRoot: data.root,
    });

    await expect(run).rejects.toMatchObject({ code: "contract_validation_failed" });
    expect(adapter.stopReason).toBe("failed");
    data.store.close();
  });

  it("keeps telemetry failure distinct from provider stop failure", async () => {
    const data = await createManagedFixture();
    const adapter = new FakeManagedAdapter("codex");
    const run = coordinator(adapter, data.root, failOnEventType(data.store, "adapter.stopped")).run(
      { ...providerRunInput(), repositoryRoot: data.root },
    );

    await expect(run).rejects.toMatchObject({ code: "telemetry_recording_failed" });
    expect(adapter.calls.at(-1)).toBe("stop");
    expect(data.store.list({ runId }).at(-1)?.payload).toMatchObject({
      failureCode: "telemetry_recording_failed",
    });
    data.store.close();
  });

  it("fails a run in a linked worktree that points its Git file elsewhere", async () => {
    const data = await createManagedFixture();
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.invalid", ...args], {
        cwd: data.root,
      });
    git("init", "-q");
    git("add", "AGENTS.md");
    git("commit", "-q", "-m", "base");
    const worktree = `${data.root}-linked`;
    const other = `${data.root}-other-git`;
    git("worktree", "add", "-q", worktree);
    await mkdir(resolve(worktree, ".lervo/state"), { recursive: true });
    git("clone", "-q", "--bare", data.root, other);
    git("--git-dir", other, "config", "core.bare", "false");
    try {
      const adapter = new FakeManagedAdapter("codex", {
        mutate: () => writeFile(resolve(worktree, ".git"), `gitdir: ${other}\n`),
      });
      await expect(
        coordinator(adapter, worktree, data.store).run({
          ...providerRunInput(),
          repositoryRoot: worktree,
        }),
      ).rejects.toMatchObject({ code: "unmanaged_change_detected", paths: [".git"] });
    } finally {
      data.store.close();
      for (const path of [worktree, other]) await rm(path, { recursive: true, force: true });
    }
  });

  it("retains stop failure as primary while also reporting unmanaged changes", async () => {
    const data = await createManagedFixture();
    const artifacts = new MemoryArtifactStore();
    const adapter = new FakeManagedAdapter("codex", {
      failStop: true,
      mutate: () => writeFile(resolve(data.root, "src/result.ts"), "unmanaged bytes\n"),
    });
    const run = coordinator(adapter, data.root, data.store, undefined, artifacts).run({
      ...providerRunInput(),
      repositoryRoot: data.root,
    });

    await expect(run).rejects.toMatchObject({
      code: "provider_stop_failed",
      paths: ["src/result.ts"],
      relatedFailures: expect.arrayContaining([
        expect.objectContaining({ code: "provider_stop_failed" }),
        expect.objectContaining({ code: "unmanaged_change_detected" }),
      ]),
    });
    expect(data.store.list({ runId }).map((event) => event.type)).toContain(
      "unmanaged_change.detected",
    );
    expect(data.store.list({ runId }).at(-1)?.payload).toMatchObject({
      failureCode: "provider_stop_failed",
      retryable: false,
    });
    const diagnostic = String(data.store.list({ runId }).at(-1)!.payload.diagnosticDigest);
    expect(
      JSON.parse(
        new TextDecoder().decode(await artifacts.get(`lervo-cas://sha256/${diagnostic.slice(7)}`)),
      ),
    ).toMatchObject({
      failures: expect.arrayContaining([
        { code: "provider_stop_failed", phase: "adapter_stop", retryable: false },
        { code: "unmanaged_change_detected", phase: "after_snapshot", retryable: false },
      ]),
    });
    data.store.close();
  });

  it("bounds a provider that does not finish stopping", async () => {
    const data = await createManagedFixture();
    const adapter = new FakeManagedAdapter("claude", { hangOnStop: true });
    const run = coordinator(adapter, data.root, data.store, { adapterStopMs: 10 }).run({
      ...providerRunInput(),
      repositoryRoot: data.root,
    });

    await expect(run).rejects.toMatchObject({ code: "provider_stop_failed" });
    data.store.close();
  });

  it("bounds a provider turn that never reaches a terminal signal", async () => {
    const data = await createManagedFixture();
    const adapter = new FakeManagedAdapter("claude", { hang: true });
    const run = coordinator(adapter, data.root, data.store, { providerTurnMs: 10 }).run({
      ...providerRunInput(),
      repositoryRoot: data.root,
    });

    await expect(run).rejects.toMatchObject({ code: "provider_turn_failed" });
    expect(adapter.stopReason).toBe("failed");
    data.store.close();
  });

  it("fails when a completed provider turn has no retrievable result", async () => {
    const data = await createManagedFixture();
    const adapter = new FakeManagedAdapter("claude", { failResult: true });
    const run = coordinator(adapter, data.root, data.store).run({
      ...providerRunInput(),
      repositoryRoot: data.root,
    });

    await expect(run).rejects.toMatchObject({ code: "provider_result_failed" });
    expect(adapter.stopReason).toBe("failed");
    expect(data.store.list({ runId }).map((event) => event.type)).not.toContain("run.completed");
    data.store.close();
  });

  it("fails when stored result bytes cannot be read back unchanged", async () => {
    class CorruptingArtifactStore extends MemoryArtifactStore {
      override async get(uri: string): Promise<Uint8Array> {
        const bytes = await super.get(uri);
        return Buffer.from(bytes).toString("utf8") === "fixture provider result"
          ? Buffer.from("corrupted result", "utf8")
          : bytes;
      }
    }
    const data = await createManagedFixture();
    const adapter = new FakeManagedAdapter("codex");
    const run = coordinator(
      adapter,
      data.root,
      data.store,
      undefined,
      new CorruptingArtifactStore(),
    ).run({
      ...providerRunInput(),
      repositoryRoot: data.root,
    });

    await expect(run).rejects.toMatchObject({ code: "artifact_storage_failed" });
    expect(adapter.stopReason).toBe("completed");
    expect(data.store.list({ runId }).at(-1)?.payload).toMatchObject({
      failureCode: "artifact_storage_failed",
      retryable: true,
    });
    data.store.close();
  });

  it("does not emit a dangling resource observation when descriptor storage is corrupt", async () => {
    class CorruptingDescriptorStore extends MemoryArtifactStore {
      override async get(uri: string): Promise<Uint8Array> {
        await super.get(uri);
        return Buffer.from("corrupted descriptor", "utf8");
      }
    }
    const data = await createManagedFixture();
    const adapter = new FakeManagedAdapter("codex");
    const run = coordinator(
      adapter,
      data.root,
      data.store,
      undefined,
      new CorruptingDescriptorStore(),
    ).run({ ...providerRunInput(), repositoryRoot: data.root });

    await expect(run).rejects.toMatchObject({ code: "artifact_storage_failed" });
    expect(adapter.calls).toEqual([]);
    expect(data.store.list({ runId }).map((event) => event.type)).not.toContain(
      "resource.usage.recorded",
    );
    expect(data.store.list({ runId }).at(-1)?.type).toBe("run.failed");
    data.store.close();
  });

  it("does not record adapter.stopped for a mismatched stop result", async () => {
    const data = await createManagedFixture();
    const adapter = new FakeManagedAdapter("codex", { invalidStopCoordinates: true });
    const run = coordinator(adapter, data.root, data.store).run({
      ...providerRunInput(),
      repositoryRoot: data.root,
    });

    await expect(run).rejects.toMatchObject({ code: "contract_validation_failed" });
    expect(data.store.list({ runId }).map((event) => event.type)).not.toContain("adapter.stopped");
    data.store.close();
  });
});
