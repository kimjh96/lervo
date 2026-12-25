# ADR-0863: Keep admission results for identities a resolution did not see

Status: `accepted`
Decision date: 2026-12-22
Amends: [ADR-0536](0536-admit-provider-clis-by-contract.md) (host admission cache replacement)
Amended by: [ADR-0918](0918-reuse-an-answer-whichever-path-found-its-author.md) (stored answers do not depend on the lookup `PATH`)

## Context

ADR-0536 caches admission by executable identity in one host cache that every repository's resolution shares. The identity hash covers the invocation path, real path, version, version output, content hash, and the bounded invocation environment. Under ADR-0762, the environment's `PATH` is the executable's directory followed by the login shell's `PATH`.

The login shell lookup first runs `-ilc` with a 5-second limit and then `-lc` with a 3-second limit. On the owner's Mac, the two return different `PATH` values: only `-ilc` adds `~/.local/bin`, bun, and nvm. A lookup that times out on `-ilc` under load therefore sees the same Claude file under a second identity.

Each resolution rewrote the cache with only the identities and results it observed. A result for an identity it did not observe was dropped, even though nothing about that identity had changed. When detection later returned to the first identity, its result was gone and a paid probe ran again.

On the owner's Mac, the `lervo` repository's events record Claude 2.1.337 with one content hash (`sha256:75b51a9f…`) probed at 46, 29, and 35 distinct times on 2026-12-19, 12-20, and 12-21. The host log holds no provider pause on 12-21, so pause re-probes do not explain them. The 8-call admission probe budget of ADR-0849 was spent in each 24-hour window: `lervo` 6, 8, 8, 8; `argo` 8, 8; `axli` 8, 8, 8. After the last admission at 11:34:59Z on 12-21, every probe was refused and convergence on `lervo` waited with `provider_not_admitted` until a Claude update at 23:56:47Z gave a new identity that another repository probed. The cache keeps no history, so these records do not show which identity field changed on 12-21; the code path above is the one that drops a result for unchanged bytes.

## Decision

- **A cache rewrite keeps the prior identities and results that this resolution did not observe.** The current identities come first, then prior identities this resolution did not observe, bounded to 32. Results follow the same identities and the same bound of 32.
- **A prior identity is dropped when a current identity at the same provider and invocation path shows that the file changed.** A different real path, content hash, or version replaces it. A different environment alone does not, because the file is the same.
- **A file that gives no version can show the change too.** At the same provider and invocation path, a different real path or content hash replaces the prior identity even when the version command gave no version or did not finish. On the same bytes, a version command that completed without a version replaces the identity of that same environment.
- **A version command that fails or times out on the same bytes shows nothing.** The prior identity stays, because a busy host is no evidence about the file, and dropping it would cost a new probe. That resolution selects no provider from the path, while the kept result still counts as admitted until a later resolution observes the file. A path with no executable file also drops nothing here; whoever counts the result checks that the file is still there.
- **A file that can be executed but not read shows nothing either.** Its content hash cannot be computed, so no change can be proved, and the prior identity stays.
- Reuse is still exact. A result is reused only for the identity hash it was recorded for, so a kept result never admits a changed file.

## Consequences

- A host whose login shell alternates between two `PATH` values probes each identity once, not on every alternation.
- An update or retargeted link still forces a probe before first use, and the replaced identity leaves the cache at the next rewrite.
- `background_classification` in a layout plan is no longer promised for a provider whose file was replaced by one that gives no version. One unfinished version check on an unchanged file does not withdraw the promise.
- Two files keep the promise although no resolution selects them: an unchanged file whose version check fails every time, and a replacement that cannot be read. This follows from treating a missing observation as unknown. No provider call uses either file, because admission still needs an identity from the current resolution.
- The cache can hold an identity the host no longer detects until the bound of 32 drops it or a changed file at the same path replaces it. It is never used for an identity the current resolution does not produce.

## Verification

- `packages/repository-knowledge-runtime/test/provider-cli-admission.test.ts` ("keeps an admitted result while detection alternates between two login PATHs") alternates the login `PATH` four times and expects two probes and two cached results; it expects four probes without this decision. Changing the file then expects one more probe and one cached result.
- The same file's existing exact-reuse test keeps its probe counts for changed content, a retargeted link, and a version change.
- `packages/repository-knowledge-runtime/test/provider-cli-cache-retention.test.ts` ("after a file it could not identify") checks which of these files replaces an identity. `packages/repository-knowledge-runtime/test/document-route-resolution-context.test.ts` runs the admission and then reads whether a provider is available: not after a replacement that gives no version, does not finish its version check, or changes again during it, and still after one unfinished check on the same bytes, with no second probe.
- Installed acceptance: for one UTC day after this build is installed, `provider.cli.admitted` events for one unchanged Claude content hash appear at most once per distinct identity, and the host log shows no `provider_not_admitted` wait while an admitted Claude file is unchanged.
