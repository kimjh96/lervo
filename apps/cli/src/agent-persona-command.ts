// `lervo agent persona set|show` (pli_39b90759): the owner's words for how an agent speaks and
// acts. Every session of that agent gets them with its room block, which stays in the session's
// context for every turn and is sent again after every compaction.
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import {
  changeAgentPersona,
  listAgents,
  MAXIMUM_AGENT_PERSONA_CHARACTERS,
  validAgentPersona,
} from "@lervo/agent-workforce";

import { commandActor } from "./organization-authority.js";
import type { CliIo } from "./types.js";
import { mutateWorkforceState } from "./workforce-mutation.js";

export const agentPersonaUsage = [
  "  lervo agent persona set --agent <agent-id> (--stdin | --clear) --revision <n> --write [--root <path>] [--json]",
  "  lervo agent persona show --agent <agent-id> [--root <path>] [--json]",
].join("\n");

export async function runAgentPersonaCommand(args: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    strict: true,
    allowPositionals: true,
    options: {
      agent: { type: "string" },
      revision: { type: "string" },
      stdin: { type: "boolean" },
      clear: { type: "boolean" },
      write: { type: "boolean" },
      root: { type: "string" },
      json: { type: "boolean" },
    },
  });
  const root = resolve(io.cwd, values.root ?? ".");
  const action = positionals.join(" ");
  if (values.agent === undefined || (action !== "set" && action !== "show"))
    throw new Error(`The agent persona action is invalid.\n${agentPersonaUsage}`);
  if (action === "show") {
    const agent = (await listAgents(root, { readOnly: true })).find(
      (candidate) => candidate.agentId === values.agent,
    );
    if (agent === undefined) throw new Error("The agent does not exist.");
    const persona = agent.persona ?? null;
    io.stdout(
      values.json
        ? `${JSON.stringify({ agentId: agent.agentId, revision: agent.revision, persona }, null, 2)}\n`
        : `${persona ?? `${agent.displayName} has no persona.`}\n`,
    );
    return 0;
  }
  if (
    !values.write ||
    values.revision === undefined ||
    !/^\d+$/u.test(values.revision) ||
    values.stdin === values.clear
  )
    throw new Error(
      "Agent persona set requires the agent, --stdin or --clear, revision, and --write.",
    );
  if (values.stdin === true && io.stdin === undefined)
    throw new Error("Agent persona set --stdin needs standard input.");
  const persona = values.clear === true ? null : (await io.stdin!(64 * 1024)).replace(/\s+$/u, "");
  if (persona !== null && !validAgentPersona(persona))
    throw new Error(
      `A persona is text of 1 to ${MAXIMUM_AGENT_PERSONA_CHARACTERS} characters, lines but no other control characters.`,
    );
  const actorAgentId = commandActor();
  const agent = await mutateWorkforceState(root, (recordEvent) =>
    changeAgentPersona({
      repositoryRoot: root,
      agentId: values.agent!,
      expectedRevision: Number(values.revision),
      persona,
      recordEvent,
      ...(actorAgentId === undefined ? {} : { actorAgentId }),
    }),
  );
  io.stdout(
    values.json
      ? `${JSON.stringify(agent, null, 2)}\n`
      : persona === null
        ? `${agent.displayName} has no persona now.\n`
        : `${agent.displayName}'s persona is set; each of its sessions gets it at its next start or compaction.\n`,
  );
  return 0;
}
