# CLI bundle construction and inventory scope

`apps/cli/scripts/build-bundle.mjs` builds three JavaScript executables. `apps/cli/package.json` registers two `bin` commands, `lervo` and `lervo-node`; the third shipped file is the terminal hook, which is not a package `bin` command.

- [Build configuration and execution](cli-bundle-construction/build.md)
- [Metafile and release evidence](cli-bundle-construction/evidence.md)
- [CLI build guide: supported requirements and withdrawn implementation claims](cli-bundle-construction/implementation-evidence-boundary.md)

## Decisions

- [ADR-0085: Installed CLI artifact smoke boundary](../decisions/distribution/0085-installed-cli-smoke-boundary.md)
- [ADR-0087: Single-bundle CLI deployment unit](../decisions/distribution/0087-single-bundle-cli-deployment-unit.md)
