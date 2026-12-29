// Speaks the projection worker's protocol in a process of its own: each refresh is ten small waits
// and then a file, or what the root's name asks for.
import { writeFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";

process.on("message", async ({ id, root, abandoned }) => {
  if (abandoned) return;
  if (root.endsWith("ends")) process.exit(3);
  if (root.endsWith("silent")) return;
  if (root.endsWith("fails"))
    return process.send({
      id,
      ok: false,
      name: "RepositorySnapshotError",
      code: "git_ignored_paths_unavailable",
      message: "Git ignored paths are unavailable.",
    });
  for (let step = 0; step < 10; step += 1) await wait(5);
  writeFileSync(root, `${process.pid}`);
  process.send({ id, ok: true });
});
process.on("disconnect", () => process.exit(0));
