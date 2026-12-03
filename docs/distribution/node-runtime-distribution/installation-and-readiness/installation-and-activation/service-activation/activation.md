# Install and activate the Node service

On hosts with Lervo repository tools, `node:distribution:install` can verify `--expected-sha256` and install into a new target. Prepare owner-only configuration separately, then explicitly activate the Node with the service renderer and manager.

For standalone `dist/bin.js`, pass its path as `--executable` and a verified Node.js binary as `--node-executable`. Activation must not rely on ambient `PATH` or a separate launcher. The rendered definition puts the bound Node and runtime directories before standard system directories in its private `PATH`, allowing configured JavaScript provider entrypoints to execute without inheriting an interactive shell.

After preflight, render and explicitly install the existing per-repository Node service. It starts `lervo-node --config`, keeps synchronization in one process lifecycle, restarts only on failure, and writes no credentials into the service definition:

```sh
pnpm service:render --manager launchd --runtime node --instance <nfi-id> \
  --executable <absolute-installed-path>/dist/bin.js \
  --node-executable <absolute-node-path> --config <absolute-config-path> \
  --output <new-absolute-definition-path>
pnpm service:manage install --source <absolute-definition-path> --write
```

Use `--manager systemd` on Linux.

A launchd label is one per user account, whatever the home directory. Before it installs, replaces, restarts, or removes a launchd service, the manager reads where launchd loaded the job from (`launchctl print`, its `path`). When that is another home's definition, it changes nothing and fails with `service_owned_elsewhere`; `status` reports the path as `loadedFrom`. A copy of Lervo run under another home therefore never stops, replaces, or disables the service the real home runs.

When a new launchd service does not stay active, the manager boots it out, disables the label while it removes the definition, and then enables the label again. A label left disabled stays disabled across logins and refuses every later bootstrap of it.
