// Speaks the judgment worker's protocol in a process of its own: each pass is ten small waits and
// then a file at the root it was asked for, or what the root's name asks for.
import { writeFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";

const failure = (name, code, message) => ({
  name,
  code,
  message,
  stack: null,
  errcode: null,
  signal: null,
  cause: null,
});
const abandoned = new Map();
process.on("message", async (request) => {
  const { id } = request;
  if (request.abandoned) return abandoned.get(id)?.();
  const root = request.call.repositoryRoot;
  if (root.endsWith("ends")) process.exit(3);
  if (root.endsWith("silent")) return;
  if (root.endsWith("arguments"))
    return process.send({ id, ok: true, result: process.argv.slice(2) });
  if (root.endsWith("gives-way"))
    return abandoned.set(id, () => process.send({ id, ok: true, result: null }));
  if (root.endsWith("fails"))
    return process.send({
      id,
      ok: false,
      failure: failure("RepositoryKnowledgeError", "agent_memory_unreadable", "It is unreadable."),
    });
  if (root.endsWith("unkept"))
    process.send({
      id,
      reported: failure("ResidentStepError", "agent_memory_step_unkept", "It was not kept."),
    });
  if (root.endsWith("reports-and-stays"))
    return process.send({
      id,
      reported: failure("ResidentStepError", "agent_memory_step_unkept", "It was not kept."),
    });
  for (let step = 0; step < 10; step += 1) await wait(5);
  if (!root.endsWith("unkept")) writeFileSync(root, `${process.pid}`);
  process.send({ id, ok: true, result: { kind: request.kind, call: request.call } });
});
process.on("disconnect", () => process.exit(0));
