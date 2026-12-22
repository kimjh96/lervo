import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";

import { execFile } from "@lervo/bounded-process";
import {
  AGENT_MEMORY_WAIT_EVENTS,
  type AgentMemoryEvidence,
  type AgentMemoryRef,
  type AgentMemoryWait,
  type Anchor,
} from "@lervo/repository-knowledge";

import { AgentMemoryError } from "./agent-memory-store.js";

/** A reference resolved against the checkout: a file's content hash, a pull request's repository. */
export type ResolvedAgentMemoryRef = AgentMemoryEvidence & { commit?: string };

/** The GitHub repository of the checkout's `origin` remote, such as `owner/name`, or null. */
export function originGitHubRepository(root: string): Promise<string | null> {
  return new Promise((resolveRun) => {
    execFile(
      "git",
      ["remote", "get-url", "origin"],
      { cwd: root, timeout: 10_000 },
      (error, out) => {
        const match =
          error === null
            ? /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/u.exec(out.trim())
            : null;
        resolveRun(match?.[1] ?? null);
      },
    );
  });
}

/**
 * Resolves `refs` against the checkout at `root`. A bare pull request number names the `origin`
 * remote's repository; a file takes its current content hash. A reference that cannot resolve
 * refuses the entry (`agent_memory_invalid`), never guessed.
 */
export async function resolveAgentMemoryRefs(
  root: string,
  refs: readonly AgentMemoryRef[],
  repository: () => Promise<string | null> = () => originGitHubRepository(root),
): Promise<ResolvedAgentMemoryRef[]> {
  let origin: string | null | undefined;
  const resolved: ResolvedAgentMemoryRef[] = [];
  for (const ref of refs) {
    if (ref.kind === "pull_request") {
      const named =
        ref.repository ?? (origin === undefined ? (origin = await repository()) : origin);
      if (named === null)
        throw new AgentMemoryError(
          "agent_memory_invalid",
          `The origin remote names no GitHub repository; name pr:<owner>/<repo>#${ref.number}.`,
        );
      resolved.push({ ...ref, repository: named });
    } else if (ref.kind === "file") {
      const absolute = resolve(root, ref.path);
      const inside = relative(root, absolute);
      if (isAbsolute(ref.path) || inside.startsWith("..") || isAbsolute(inside))
        throw new AgentMemoryError(
          "agent_memory_invalid",
          `file:${ref.path} is outside the checkout.`,
        );
      const bytes = await readFile(absolute).catch(() => {
        throw new AgentMemoryError("agent_memory_invalid", `file:${ref.path} cannot be read.`);
      });
      const digest = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
      resolved.push({ kind: "file", path: inside.split("\\").join("/"), sha256: digest });
    } else resolved.push(ref);
  }
  return resolved;
}

/** The evidence a resolved reference is. A pull request is none (ADR-0700). */
export function agentMemoryEvidenceOf(ref: ResolvedAgentMemoryRef): AgentMemoryEvidence {
  if (ref.kind !== "pull_request") return ref;
  throw new AgentMemoryError(
    "agent_memory_invalid",
    "A pull request is not evidence; name a commit, a tag, a file, or a done plan item.",
  );
}

/** What closes a commitment: a plan item or a tag, never a pull request (ADR-0700). */
export function agentMemoryCloseOf(ref: ResolvedAgentMemoryRef): Anchor {
  if (ref.kind === "plan_item" || ref.kind === "tag") return agentMemoryAnchorOf(ref);
  throw new AgentMemoryError(
    "agent_memory_invalid",
    "A commitment closes on a plan item or a tag.",
  );
}

/** The anchor a resolved reference is; a commit is evidence only. */
export function agentMemoryAnchorOf(ref: ResolvedAgentMemoryRef): Anchor {
  switch (ref.kind) {
    case "commit":
      throw new AgentMemoryError(
        "agent_memory_invalid",
        "A commit is evidence, not an anchor; anchor its plan item or tag.",
      );
    case "pull_request":
      return {
        kind: "pull_request",
        repository: ref.repository,
        number: ref.number,
        ...(ref.commit === undefined ? {} : { commit: ref.commit }),
      };
    case "tag":
      return { kind: "tag", name: ref.name };
    case "plan_item":
    case "file":
      return ref;
  }
}

/**
 * `room_answered:<agent-id>` as a commitment's wait that begins at `since` (ADR-0700). A wait on a
 * pull request, its checks, a review, or a tag is refused (`agent_memory_wait_retired`): Lervo does
 * not watch GitHub to wake an agent. Anything else it cannot read is `agent_memory_invalid`.
 */
export function resolveAgentMemoryWait(
  text: string,
  options: { since: string; conversationId: string | null },
): AgentMemoryWait {
  const colon = text.indexOf(":");
  const event = text.slice(0, colon);
  if (event === "room_answered")
    return {
      event,
      anchor: null,
      fromAgentId: text.slice(colon + 1),
      conversationId: options.conversationId,
      since: options.since,
    };
  if ((AGENT_MEMORY_WAIT_EVENTS as readonly string[]).includes(event))
    throw new AgentMemoryError(
      "agent_memory_wait_retired",
      `Lervo no longer watches ${event} to wake an agent. Wait for a teammate's answer instead: room_answered:<agent-id>.`,
    );
  throw new AgentMemoryError(
    "agent_memory_invalid",
    "A wait is room_answered:<agent-id>, the teammate whose answer it waits on.",
  );
}
