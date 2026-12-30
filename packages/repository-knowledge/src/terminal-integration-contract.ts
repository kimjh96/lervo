import type {
  DurableKnowledgeUserFileOperation,
  DurableKnowledgeBinaryFileOperation,
  DurableKnowledgeDeleteOperation,
} from "./durable-apply.js";
import type { KnowledgeFileOperation } from "./types.js";

/** The providers whose sessions Lervo's terminal hooks serve; the type and the predicate follow it. */
export const PROVIDERS = ["codex", "claude"] as const;
export type TerminalIntegrationProvider = (typeof PROVIDERS)[number];

/** Whether a provider's recorded name is one whose sessions Lervo's terminal hooks serve. */
export function isTerminalIntegrationProvider(name: string): name is TerminalIntegrationProvider {
  return (PROVIDERS as readonly string[]).includes(name);
}

export interface TerminalIntegrationTarget {
  provider: TerminalIntegrationProvider;
  path: ".codex/hooks.json" | ".claude/settings.json";
  action: "create" | "update" | "unchanged" | "blocked";
  beforeHash: string | null;
  afterHash: string | null;
  /** Events with a handler that looks like Lervo's retired one but is not exactly it; left as is. */
  left?: string[];
}

export interface TerminalIntegrationBlocker {
  provider: TerminalIntegrationProvider | "runtime";
  path: string;
  code:
    | "invalid_json"
    | "invalid_hook_shape"
    | "hooks_disabled"
    | "conflicting_lervo_hook"
    | "unsafe_file"
    | "runtime_invalid";
}

export interface TerminalRuntimeAsset {
  path:
    | "native/file-sync-darwin.node"
    | "native/file-sync.json"
    | "native/cas-io-darwin.node"
    | "native/cas-io.json";
  content: Uint8Array;
}

/** A file the runtime loads beside itself, bound by the digest its banner declares (ADR-0857). */
export interface TerminalRuntimeMember {
  path: string;
  content: Uint8Array;
}

export interface TerminalRuntimeAssetBinding {
  path: TerminalRuntimeAsset["path"];
  contentHash: string;
  byteCount: number;
}

export type TerminalRuntimeOperation =
  | KnowledgeFileOperation
  | DurableKnowledgeBinaryFileOperation
  | (DurableKnowledgeDeleteOperation & { content?: never });

export interface TerminalIntegrationRuntimeTarget {
  path: ".lervo/generated/terminal-hooks/runtime-v2.mjs";
  manifestPath: ".lervo/generated/terminal-hooks/runtime-v2.json";
  action: "create" | "update" | "unchanged" | "blocked";
  beforeHash: string | null;
  afterHash: string;
  byteCount: number;
  assets?: Array<TerminalRuntimeAssetBinding & { beforeHash?: string | null }>;
  manifestBeforeHash?: string | null;
}

export interface TerminalIntegrationPlan {
  schemaVersion: 1;
  planKind: "terminal_integration";
  planId: string;
  priorApplicationEventId: string | null;
  operationId: string;
  /** Content hash binding the provider hook operations; null when only the runtime changes. */
  approvalHash: string | null;
  status: "current" | "ready" | "blocked";
  projectId: string;
  repositoryRoot: string;
  contractId: "lervo_terminal_hooks_v2";
  providers: typeof PROVIDERS;
  runtime: TerminalIntegrationRuntimeTarget;
  targets: TerminalIntegrationTarget[];
  blockers: TerminalIntegrationBlocker[];
  operations: Array<DurableKnowledgeUserFileOperation | TerminalRuntimeOperation>;
}

export interface TerminalIntegrationReceipt {
  schemaVersion: 1;
  operation: "terminal_integration_update";
  planId: string;
  operationId: string;
  projectId: string;
  approvalHash: string | null;
  contractId: TerminalIntegrationPlan["contractId"];
  targetDigests: Array<{
    provider: TerminalIntegrationProvider;
    pathDigest: string;
    afterHash: string;
  }>;
  runtimePathDigest: string;
  runtimeAfterHash: string;
  appliedAt: string;
}

export interface TerminalIntegrationInspection {
  schemaVersion: 1;
  contractId: "lervo_terminal_hooks_v2";
  status: "current" | "stale" | "blocked";
  targets: TerminalIntegrationTarget[];
  runtime: TerminalIntegrationRuntimeTarget;
  blockers: TerminalIntegrationBlocker[];
}

export const MAXIMUM_CONFIG_BYTES = 256 * 1024;
/** The host bundle budget also bounds legacy repository artifacts during migration. */
export {
  terminalHookRuntimeMaximumBytes as TERMINAL_HOOK_RUNTIME_MAXIMUM_BYTES,
  terminalHookLauncherMaximumBytes as TERMINAL_HOOK_LAUNCHER_MAXIMUM_BYTES,
} from "@lervo/runtime-security";
export const FORMAT = {
  insertSpaces: true,
  tabSize: 2,
  eol: "\n",
  insertFinalNewline: true,
} as const;
export const EVENTS = ["UserPromptSubmit", "Stop"] as const;
/**
 * The hook events registered per provider. Claude also gets `SessionStart` (ADR-0562 section 4),
 * which answers each session epoch's start, resume, clear, or compaction with the base block, and
 * `PreCompact` (ADR-0726 decision 0), which writes where the session stands before compaction.
 * Codex keeps the two events until its session-start support is confirmed.
 */
export function terminalIntegrationEvents(
  provider: TerminalIntegrationProvider,
): readonly ("SessionStart" | "PreCompact" | (typeof EVENTS)[number])[] {
  return provider === "claude" ? ["SessionStart", "PreCompact", ...EVENTS] : EVENTS;
}
export const CONTRACT_ID = "lervo_terminal_hooks_v2" as const;
export const RUNTIME_PATH = ".lervo/generated/terminal-hooks/runtime-v2.mjs" as const;

/** The file name of the host's own launcher, in its runtime store: what a hosted session's file runs. */
export const HOST_LAUNCHER_FILE = "launcher.mjs";
export const RUNTIME_MANIFEST_PATH = ".lervo/generated/terminal-hooks/runtime-v2.json" as const;
