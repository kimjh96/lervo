# ADR-1097: Let urgent and never-failed heads land before the heads of a failed landing

Status: `accepted`
Decision date: 2026-12-29
Amends: [ADR-1047](1047-land-passed-pull-requests-together-through-one-verified-landing.md), decision 3 (the order) and decision 6 (whom the limit of a failed landing holds back); [ADR-1083](1083-join-with-git-a-head-that-github-alone-calls-a-conflict.md), decision 3 (what happens when no head joined)
Amended by: [ADR-1193](1193-let-one-run-on-main-land-what-passed.md) (the command ends once the last three steps failed)
Related: [ADR-1080](1080-run-every-landing-on-mains-own-code-and-let-a-wrongly-split-landing-stand-again.md), `pli_0d530c14e03cff98ff0f2627`, `pli_c7213aa76d3843610cf736cc`

## Context

A landing joined the lowest pull request numbers first. After a landing of several heads failed, each head carried half its size as a limit, and one limited head shrank the whole next landing to that limit.

On 2026-12-29 this kept an urgent fix out twice:

- Landing #2899 failed with seven heads. Two landed next, and five kept `limit=3`.
- #2897, whose answers were missing on screen, was asked for at 01:29:20Z. Landing #2902 opened at 01:59:45Z and joined #2850, #2880, and #2884. #2880 carried the limit, and all three had lower numbers.
- #2902 failed as well. The next one, #2904, joined #2850 alone, because all three now had `limit=1`.
- Eight heads were then withdrawn by hand to put #2897 first. Heads had been put first by hand before, for #2623 and #2882.

A head at `limit=1` that Git gives no answer for (ADR-1083) was worse. It was the whole batch each time, so no later head could land.

## Decision

1. **The turn comes from the time of the request, not from the number.** GitHub's time of the newest status of a head decides, and the number only between equal times. Asking again takes a new turn.
2. **The heads of a failed landing land only with each other.** Their limit takes no room from a head that never failed, and such a head shares no landing with one that may hold a failure. The head whose turn it is decides which of the two kinds lands.
3. **The heads of a failed landing yield for one hour.** Their turn is the time the failed landing gave them the limit, plus `FAILED_YIELD_MS`. Heads asked for within that hour go first. Later ones do not, so a steady flow of new heads cannot keep them out.
4. **An urgent head goes first.** `landing.mjs land ... --urgent <pli_...>` names the record that says why. It writes the status `Landing first (lervo-landing-v1)` on the head and leaves the request as it is, because a driver from before ADR-1080 does not read a request with a part it does not know and would close the landing. The status is a pass, so it holds back no merge. The head stays urgent when it is asked for again.
5. **A batch Git has no answer for is passed over.** When no head of a batch could join and Git gave no answer for at least one, the same step joins the next batch of the heads that are left. Nothing is written, so a head passed over keeps its turn, its limit, and its urgency, and the next landing tries it first again. The step fails only when no batch is left, so a Git that never answers ends the drivers after 15 tries, as before.

`landing-order.mjs` holds the order. Asking again for a head Git has no answer for, so that a new time put it behind the others, was tried first. An urgent head with a limit stayed first whatever its time was, so nothing behind it landed. Withdrawing the other heads by hand was the alternative in use. It ends the drivers of their owners, and it loses their limit.

## Consequences

- **An open landing is not closed for an urgent head.** It waits for that landing to end and joins the next one.
- **A head that never failed can wait longer.** It no longer shares a landing with limited heads. In the simulation below its 90th percentile went from 119 to 162 minutes, while the longest wait went from 1,800 to 708.
- **Restarting a `land` command takes a new turn.** This matters only when more than 10 heads wait, or for a head with a limit, which yields for an hour again.
- **Nothing checks how urgent a head is.** The command checks the form of the record's ID, as it does for `--review`. When everything is urgent, the time of the request decides again.
- **A driver in a checkout older than ADR-1080 still opens landings in the old order.** Where both orders run, they pick different batches and open more landings, of which the lower number stays: 1,713 instead of 1,407 in 120 random queues with two drivers of each kind. No withdrawn or failing head reached `main` in them.
- **Rollback.** Revert the change. The status on urgent heads is then ignored.

## Verification

- `scripts/quality/test/landing-order.test.mjs` covers the turn, the two kinds, the yield, and the urgent head. It also lands the others in the same step while Git has no answer for the heads that come first: one alone at `limit=1`, urgent or not, a whole group of urgent heads, and an urgent head without a limit. Before this decision the queue of the first two never moved.
- `landing-github.test.mjs` reads both statuses through a double that answers the query's own text.
- **The morning of 2026-12-29, replayed on the double.** The failures and the times of the requests are the recorded ones, and a landing takes 31 minutes, as #2901 did. The hand-made withdrawals are left out. #2897 reaches `main` 338 minutes after its request with the old order and 32 with the new one, urgent or not.
- **200 simulated days on the double.** A head arrives every 24 minutes on average, 4% of the heads fail, 12% of the landings fail for no head's reason, and a landing takes 45 minutes. These rates are chosen, not measured. Minutes from the request to `main`:

| Heads                               | Old: median, p90, longest | New: median, p90, longest |
| ----------------------------------- | ------------------------: | ------------------------: |
| Urgent (5%)                         |            82, 324, 2,344 |              73, 129, 273 |
| Never in a failed landing           |            72, 119, 1,800 |              75, 162, 708 |
| All that did not fail by themselves |            81, 345, 2,344 |            84, 364, 1,736 |

- Landings a day went from 35.6 to 34.6. No failing head reached `main` in either order. A yield of 1, 2, and 4 hours was compared over 150 days: a longer one makes the heads of a failed landing wait longer (p90 of all heads 365, 394, and 462 minutes).
- **One of two drivers whose Git never answers, 100 random queues on the double.** The heads of a failed landing reach `main` with a 90th percentile of 232 minutes, against 230 when both answer. With a new request in place of passing over it was 374.
- The scripts and their output are in the operator's local audit folder `pli_0d530c14`, not in the repository.
- **Seen on GitHub, the order of the requests:** landing #2927 (run 52456249447, merged 2026-12-29T06:42:57Z) joined #2922, #2861, and #2911 in that order. They were asked for at 05:21:19Z, 05:24:54Z, and 05:24:57Z. By number, #2861 would have come first.
- **Seen on GitHub, an urgent head:** #3252 had failed in a landing and carried `limit=1`. It was asked for again as urgent at 2026-12-31T13:34:34Z, and the next landing, #3267, opened at 13:39:58Z with it alone. It merged at 14:03:58Z.
- **Not seen yet:** a batch that Git has no answer for and that is passed over (decision 5).
