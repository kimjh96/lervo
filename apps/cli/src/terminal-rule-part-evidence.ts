// ADR-0719: what each session-start part handler printed, kept until the session's next delivery.
// The base block's handler runs beside the part handlers and cannot see their answers, so it never
// counts their rules as delivered. Each part handler leaves the rules it printed, by content
// hash, keyed by the session and the transcript size at the start. The next prompt or tool call
// counts exactly those as delivered; a part that failed, printed nothing, or read other text
// leaves no evidence for a rule, which that call then sends in full.
import { lstat, readdir, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { sha256, type TerminalIntegrationProvider } from "@lervo/repository-knowledge";
import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

const DIRECTORY = [".lervo", "state", "terminal-integration", "rule-parts"] as const;
const MAXIMUM_BYTES = 64 * 1024;
/** Evidence a day old belongs to a session that made no call after its start. */
const RETENTION_MS = 24 * 60 * 60 * 1000;
const NAME = /^([a-f0-9]{32})\.(\d{1,15})\.([1-9]\d?)\.json$/u;

/** A rule as a part printed it: in full, or named by ID because no answer holds it whole. */
export interface RulePartEvidenceRule {
  ruleId: string;
  contentHash: string;
  named: boolean;
}

const sessionKey = (provider: TerminalIntegrationProvider, providerSessionId: string) =>
  sha256(`${provider}\0${providerSessionId}`).slice("sha256:".length, "sha256:".length + 32);

/** Keeps what part `part` printed at the start whose transcript size was `transcriptOffset`. */
export async function writeRulePartEvidence(input: {
  evidenceRoot: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  transcriptOffset: number;
  part: number;
  rules: readonly RulePartEvidenceRule[];
  now: Date;
}): Promise<void> {
  if (input.rules.length === 0) return;
  const name = `${sessionKey(input.provider, input.providerSessionId)}.${input.transcriptOffset}.${input.part}.json`;
  await writePrivateJsonFile(resolve(input.evidenceRoot, ...DIRECTORY, name), {
    schemaVersion: 1,
    at: input.now.toISOString(),
    rules: input.rules,
  });
}

function rulesOf(value: unknown): RulePartEvidenceRule[] {
  const rules = (value as { schemaVersion?: unknown; rules?: unknown } | null)?.rules;
  if ((value as { schemaVersion?: unknown } | null)?.schemaVersion !== 1 || !Array.isArray(rules))
    return [];
  return rules.flatMap((rule: Record<string, unknown> | null) =>
    typeof rule?.ruleId === "string" &&
    typeof rule.contentHash === "string" &&
    typeof rule.named === "boolean"
      ? [{ ruleId: rule.ruleId, contentHash: rule.contentHash, named: rule.named }]
      : [],
  );
}

/**
 * Takes the evidence of the session's start at `transcriptOffset`: returns what its parts printed
 * and removes it. Evidence of an earlier start of the session, and any a day old, is removed
 * unread; a later start's is left for that start.
 */
export async function takeRulePartEvidence(input: {
  evidenceRoot: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  transcriptOffset: number;
  now: Date;
}): Promise<RulePartEvidenceRule[]> {
  const directory = resolve(input.evidenceRoot, ...DIRECTORY);
  const names = await readdir(directory).catch(() => [] as string[]);
  const key = sessionKey(input.provider, input.providerSessionId);
  const taken: RulePartEvidenceRule[] = [];
  for (const name of names) {
    const match = NAME.exec(name);
    if (match === null) continue;
    const path = resolve(directory, name);
    const offset = Number(match[2]);
    if (match[1] === key && offset === input.transcriptOffset) {
      const file = await readPrivateJsonFile(path, MAXIMUM_BYTES);
      if (file.status === "read") taken.push(...rulesOf(file.value));
      await rm(path, { force: true });
    } else if (match[1] === key ? offset < input.transcriptOffset : await old(path, input.now))
      await rm(path, { force: true });
  }
  return taken;
}

async function old(path: string, now: Date): Promise<boolean> {
  const stats = await lstat(path).catch(() => null);
  return stats !== null && now.getTime() - stats.mtimeMs > RETENTION_MS;
}
