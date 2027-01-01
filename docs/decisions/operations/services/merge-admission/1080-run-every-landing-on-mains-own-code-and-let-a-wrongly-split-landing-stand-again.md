# ADR-1080: Run every landing on main's own code and let a wrongly split landing stand again

Status: `accepted`
Decision date: 2026-12-29
Amends: [ADR-1047](1047-land-passed-pull-requests-together-through-one-verified-landing.md), decision 2 (which code a driver runs) and decision 6 (how the heads of a halved landing come together again)
Amended by: [ADR-1193](1193-let-one-run-on-main-land-what-passed.md) (decision 1), [ADR-1214](1214-land-one-head-without-a-pull-request-of-its-own.md) (decision 4)
Related: `pli_12add07905711470e848700d`, `pli_ca23b5b22a477bba952d208d`, `pli_ecc4bea129cb275398e870ff`

## Context

Every requester drives the one landing queue from its own checkout, with that checkout's code.

- **A fix on `main` did not reach the drivers.** On 2026-12-28 at 13:39Z six drivers ran, and all six ran code older than `main`'s newest landing fix. An agent's checkout stays as old as its branch. Merging `main` into the branch moves its head, and a moved head needs a new approval.
- **A cause outside the heads still halved the landing.** On 2026-12-28 landing #2839 joined three pull requests and failed on one test, whose lock wait ran out when the disk was slow (`pli_0fbde7287608e4075f36fbcf`). Each head then had to land alone. The only way back was to withdraw each head and ask for it again. That was done by hand, and the same three heads merged together in #2844.

## Decision

1. **`main`'s code decides.** `landing.mjs` reads `main` from the remote and unpacks `scripts/quality/lib` and the pull request template into a temporary folder. It then runs the driver found there. It looks again before every step, and changes to the newer code when `main`'s has changed. The code of the starting checkout only loads, pauses, and prints (`landing-code.mjs`, `landing-loop.mjs`). It reads neither the arguments nor the queue.
2. **It never falls back to the checkout's code.** When `main`'s code cannot be read, the command ends with `landing_code_unread` before it asks for anything. Between two steps it says so, waits two minutes, and tries again, up to 15 times in a row. The request then stays in the queue. The same holds when a new version's driver cannot start because `gh` does not answer, with `landing_driver_unready`.
3. **What joins two versions is small and stays.** `landingDriver({ checkout, log })` answers `start(args)` and `turn(state)`. Each answers an `outcome`, or a `state` and a `pauseMs`. A newer driver reads the state of an older one.
4. **A landing whose cause is outside its heads stands again with one command.** `landing.mjs rejoin --landing <n> --cause <pli_...>` names the failed landing and the record that shows the cause. Each head that still carries that landing's limit, or waits for `main` because of it, waits without either and joins the next landing. The failed landing gets a comment that names the record. The answer gives the `land` command to run when no driver moves the queue, because the driver of a head that waited for `main` has ended. A head that a later landing limited keeps that later limit, a withdrawn head stays out, and a landing that is open goes on.

Refusing an old checkout with the next command was not taken. The next command would be to merge `main`, which costs the approval. Letting the queue itself judge a failure as unrelated was not taken either: one failure of such a test looks the same as one a head caused.

## Consequences

- **The first merge does not reach old checkouts.** A checkout from before this decision has no loader and runs its own code until it holds this one. Its writes stay readable, because the statuses and the landing's body keep their form. The limits of its version in ADR-1047 stay true for it.
- **A break in the landing code on `main` stops every driver at once.** The command says `landing_code_unread` when the code does not load. A fix merges on its own pass, without a landing.
- **Asking again hides which landing set a limit.** The requester's own request carries no link, so `rejoin` on an earlier landing then frees that later limit too. If a head did cause the later failure, this costs one more failed run.
- **A wrong `--cause` costs a run.** The landing fails again and is halved again. The tool checks the form of the record's ID, not what the record says.
- **The driver runs what `main` holds with the login of `gh`.** `main` takes only reviewed changes, and an agent's checkout comes from it as well.
- **Cost.** A step adds one `git ls-remote`. Only a new version is unpacked, about 0.7 MB, and the folder is deleted when the command ends. A command that is killed at once leaves it to the system's cleanup.
- **Rollback.** Revert the change. A driver that runs then ends with `landing_code_unread` after 15 tries, and its request stays in the queue.

## Verification

- `scripts/quality/test/landing-code.test.mjs` runs real Git. A checkout from before the landing code gets `main`'s, and neither its files nor its refs change. The code changes when `main`'s landing code changes and only then. An unreadable `main` is an error, an attempt that fails half way does not stop the next one, and nothing is left on disk. A driver that could not start is made again.
- `landing-loop.test.mjs` hands the state of one version to the next and covers an unreadable `main` before the request and between steps, and a driver that cannot start.
- `landing-rejoin.test.mjs` lands six heads with two runs after a failure outside them. It also covers a head set aside, a withdrawal at the same moment, a later limit, and each refusal.
- `landing.mjs` itself ran on 2026-12-29 from a clone whose own driver throws, against a temporary remote. It logged the commit of that remote's `main` and refused three requests with that code, one of them after reading #2847 on GitHub.
- **Not seen yet:** a landing on GitHub driven this way, and a change of version in the middle of one. After the merge, every running driver's log is read for its `landing_code` line.
