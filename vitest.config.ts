import { availableParallelism } from "node:os";
import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

const fromRoot = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const localWorkers = Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2)));

export default defineConfig({
  resolve: {
    alias: {
      "@lervo/agent-organization": fromRoot("./packages/agent-organization/src/index.ts"),
      "@lervo/application-contract": fromRoot("./packages/application-contract/src/index.ts"),
      "@lervo/conversation-deliberation-contract": fromRoot(
        "./packages/conversation-deliberation-contract/src/index.ts",
      ),
      "@lervo/filesystem-durability": fromRoot("./packages/filesystem-durability/src/index.ts"),
      "@lervo/hub-runtime": fromRoot("./apps/hub-runtime/src/index.ts"),
      "@lervo/node-work-admission": fromRoot("./packages/node-work-admission/src/index.ts"),
      "@lervo/request-grounding": fromRoot("./packages/request-grounding/src/index.ts"),
      "@lervo/agent-workforce": fromRoot("./packages/agent-workforce/src/index.ts"),
      "@lervo/adapter-contract/shell": fromRoot("./packages/adapter-contract/src/shell.ts"),
      "@lervo/adapter-contract": fromRoot("./packages/adapter-contract/src/index.ts"),
      "@lervo/session-host-contract": fromRoot("./packages/session-host-contract/src/index.ts"),
      // A subpath alias comes before its package's, which would otherwise match it as a prefix.
      "@lervo/adapter-claude/claims": fromRoot("./packages/adapter-claude/src/hosted-claims.ts"),
      "@lervo/adapter-claude/shell-commands": fromRoot(
        "./packages/adapter-claude/src/shell-command-reading.ts",
      ),
      "@lervo/adapter-claude/knowledge": fromRoot(
        "./packages/adapter-claude/src/knowledge-reading.ts",
      ),
      "@lervo/adapter-claude/no-capability-json": fromRoot(
        "./packages/adapter-claude/src/no-capability-json-invocation.ts",
      ),
      "@lervo/adapter-claude/transcript-activity": fromRoot(
        "./packages/adapter-claude/src/transcript-activity.ts",
      ),
      "@lervo/adapter-claude": fromRoot("./packages/adapter-claude/src/index.ts"),
      "@lervo/adapter-codex/knowledge": fromRoot(
        "./packages/adapter-codex/src/knowledge-reading.ts",
      ),
      "@lervo/adapter-codex": fromRoot("./packages/adapter-codex/src/index.ts"),
      "@lervo/cas": fromRoot("./packages/cas/src/index.ts"),
      "@lervo/capabilities": fromRoot("./packages/capabilities/src/index.ts"),
      "@lervo/context": fromRoot("./packages/context/src/index.ts"),
      "@lervo/context-delivery": fromRoot("./packages/context-delivery/src/index.ts"),
      "@lervo/context-coverage": fromRoot("./packages/context-coverage/src/index.ts"),
      "@lervo/conversation-contract": fromRoot("./packages/conversation-contract/src/index.ts"),
      "@lervo/conversation-control": fromRoot("./packages/conversation-control/src/index.ts"),
      "@lervo/conversation-deliberation-sqlite": fromRoot(
        "./packages/conversation-deliberation-sqlite/src/index.ts",
      ),
      "@lervo/conversation-responder": fromRoot("./packages/conversation-responder/src/index.ts"),
      "@lervo/deliberation": fromRoot("./packages/deliberation/src/index.ts"),
      "@lervo/deliberation-runtime": fromRoot("./packages/deliberation-runtime/src/index.ts"),
      "@lervo/diagnostics": fromRoot("./packages/diagnostics/src/index.ts"),
      "@lervo/core": fromRoot("./packages/core/src/index.ts"),
      "@lervo/documents": fromRoot("./packages/documents/src/index.ts"),
      "@lervo/event-contract": fromRoot("./packages/event-contract/src/index.ts"),
      "@lervo/event-store-sqlite": fromRoot("./packages/event-store-sqlite/src/index.ts"),
      "@lervo/environment": fromRoot("./packages/environment/src/index.ts"),
      "@lervo/environment-adapter-tailscale": fromRoot(
        "./packages/environment-adapter-tailscale/src/index.ts",
      ),
      "@lervo/execution-contract": fromRoot("./packages/execution-contract/src/index.ts"),
      "@lervo/execution-observability": fromRoot("./packages/execution-observability/src/index.ts"),
      "@lervo/hub": fromRoot("./apps/hub/src/index.ts"),
      "@lervo/hub-command": fromRoot("./packages/hub-command/src/index.ts"),
      "@lervo/hub-policy": fromRoot("./packages/hub-policy/src/index.ts"),
      "@lervo/hub-control": fromRoot("./packages/hub-control/src/index.ts"),
      "@lervo/hub-sync": fromRoot("./packages/hub-sync/src/index.ts"),
      "@lervo/hub-sync-sqlite": fromRoot("./packages/hub-sync-sqlite/src/index.ts"),
      "@lervo/hub-trace": fromRoot("./packages/hub-trace/src/index.ts"),
      "@lervo/interaction": fromRoot("./packages/interaction/src/index.ts"),
      "@lervo/interaction-sqlite": fromRoot("./packages/interaction-sqlite/src/index.ts"),
      "@lervo/knowledge-graph": fromRoot("./packages/knowledge-graph/src/index.ts"),
      "@lervo/sqlite-connection": fromRoot("./packages/sqlite-connection/src/index.ts"),
      "@lervo/managed-provider-host": fromRoot("./packages/managed-provider-host/src/index.ts"),
      "@lervo/node-runtime": fromRoot("./apps/node-runtime/src/index.ts"),
      "@lervo/orchestrator": fromRoot("./packages/orchestrator/src/index.ts"),
      "@lervo/policy": fromRoot("./packages/policy/src/index.ts"),
      "@lervo/policy-contract": fromRoot("./packages/policy-contract/src/index.ts"),
      "@lervo/policy-sqlite": fromRoot("./packages/policy-sqlite/src/index.ts"),
      "@lervo/project": fromRoot("./packages/project/src/index.ts"),
      "@lervo/project-storage": fromRoot("./packages/project-storage/src/index.ts"),
      "@lervo/provider-writing-evaluator": fromRoot(
        "./packages/provider-writing-evaluator/src/index.ts",
      ),
      "@lervo/remote-command": fromRoot("./packages/remote-command/src/index.ts"),
      "@lervo/remote-command-contract": fromRoot("./packages/remote-command-contract/src/index.ts"),
      "@lervo/remote-command-sqlite": fromRoot("./packages/remote-command-sqlite/src/index.ts"),
      "@lervo/repository-registry": fromRoot("./packages/repository-registry/src/index.ts"),
      "@lervo/repository-knowledge/workstream": fromRoot(
        "./packages/repository-knowledge/src/workstream.ts",
      ),
      "@lervo/repository-knowledge": fromRoot("./packages/repository-knowledge/src/index.ts"),
      "@lervo/repository-context": fromRoot("./packages/repository-context/src/index.ts"),
      "@lervo/repository-knowledge-runtime": fromRoot(
        "./packages/repository-knowledge-runtime/src/index.ts",
      ),
      "@lervo/repository-knowledge-compiler": fromRoot(
        "./packages/repository-knowledge-compiler/src/index.ts",
      ),
      "@lervo/roles": fromRoot("./packages/roles/src/index.ts"),
      "@lervo/runtime-security": fromRoot("./packages/runtime-security/src/index.ts"),
      "@lervo/search": fromRoot("./packages/search/src/index.ts"),
      "@lervo/search-adapter-lexical-v2": fromRoot(
        "./packages/search-adapter-lexical-v2/src/index.ts",
      ),
      "@lervo/search-local": fromRoot("./packages/search-local/src/index.ts"),
      "@lervo/schemas": fromRoot("./packages/schemas/src/index.ts"),
      "@lervo/skills": fromRoot("./packages/skills/src/index.ts"),
      "@lervo/storage-contract": fromRoot("./packages/storage-contract/src/index.ts"),
      "@lervo/sync": fromRoot("./packages/sync/src/index.ts"),
      "@lervo/sync-contract": fromRoot("./packages/sync-contract/src/index.ts"),
      "@lervo/verification": fromRoot("./packages/verification/src/index.ts"),
      "@lervo/verification-contract": fromRoot("./packages/verification-contract/src/index.ts"),
      "@lervo/writing": fromRoot("./packages/writing/src/index.ts"),
      "@lervo/writing-contract": fromRoot("./packages/writing-contract/src/index.ts"),
      "@lervo/workspace-host": fromRoot("./packages/workspace-host/src/index.ts"),
      "@lervo/workspace-host-git": fromRoot("./packages/workspace-host-git/src/index.ts"),
      "@lervo/workspace-host-orca": fromRoot("./packages/workspace-host-orca/src/index.ts"),
      "@lervo/work-controller": fromRoot("./packages/work-controller/src/index.ts"),
      "@lervo/workspace-reservation-hub": fromRoot(
        "./packages/workspace-reservation-hub/src/index.ts",
      ),
    },
  },
  test: {
    globalSetup: [
      "./packages/schemas/scripts/generate-validators.mjs",
      "./scripts/quality/lib/test-compile-cache-directory.mjs",
    ],
    include: ["apps/**/*.test.ts", "packages/**/*.test.ts", "scripts/**/*.test.mjs"],
    // The ADR-0503 validators are self-contained generated ES modules; the full set is about
    // 6 MB. Inlined, vite-node rewrites them and every isolated test process compiles that copy
    // inside one wrapper function, about four times slower than Node's loader on the same bytes.
    server: { deps: { external: [/\/packages\/schemas\/dist\/generated\/[^/]+\.js$/] } },
    setupFiles: [
      "./scripts/quality/lib/test-compile-cache.mjs",
      "./scripts/quality/lib/test-user-state-isolation.mjs",
      "./scripts/quality/lib/test-worker-orphan-exit.mjs",
    ],
    // Locally, at most four workers and half the cores: a worker can hold about 4 GB, and the
    // default of one per core but one filled a 24 GB Mac (pli_ac323b1f). CI names its own count.
    ...(process.env.CI === "true" ? {} : { maxWorkers: localWorkers, minWorkers: 1 }),
  },
});
