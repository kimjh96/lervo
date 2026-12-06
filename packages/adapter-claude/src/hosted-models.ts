import type { HostedModels } from "@lervo/adapter-contract";

/**
 * Claude Code's model aliases by tier. An alias always names the latest model of its line, so a
 * new model needs no change here (`claude --help`, 2026-11-27). Its own module, so the
 * no-capability entry names the fast tier without loading the hosted session adapter.
 */
export const claudeHostedModels: HostedModels = {
  frontier: { model: "fable", displayName: "Fable" },
  strong: { model: "opus", displayName: "Opus" },
  balanced: { model: "sonnet", displayName: "Sonnet" },
  fast: { model: "haiku", displayName: "Haiku" },
};
