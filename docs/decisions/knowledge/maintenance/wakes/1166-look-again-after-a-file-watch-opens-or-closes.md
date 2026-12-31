# ADR-1166: Look again after a file watch opens or closes

Status: `accepted`
Decision date: 2026-12-31
Amends: [ADR-0602](../0602-wait-on-change-tokens-and-guard-idle-timers.md) (what a watched file's wake rests on)
Related: [ADR-1049](../../../coordination/work-records/looks/1049-look-again-when-a-handed-programs-end-was-left-unwritten.md) (a watch that opens and closes with each handed program), `pli_8cbc6804cd54e357e6597f70`

## Context

ADR-0602 lets an idle process wait on kernel watches and never poll. That holds only if a watch delivers every change. On macOS it does not.

All directory watches of one Node process share one event stream. Opening or closing any of them starts that stream anew, from "now". What the old stream had not delivered yet is gone, also for directories whose own watch had been open for hours.

Measured on the owner's Mac on 2026-12-31 (Node 26.5.1, load average 27), with 24 watches open for three seconds and a write to each, 48 writes per cell:

| The write, relative to the other watch | Lost when the other opens | Lost when the other closes |
| -------------------------------------- | ------------------------- | -------------------------- |
| 50 ms before or earlier                | 0                         | 0                          |
| 20 ms before                           | 38                        | 41                         |
| 5 ms before                            | 44                        | 41                         |
| at the same moment                     | 24                        | 0                          |
| 5 ms after or later                    | 0                         | 0                          |

Without another watch, 0 of 480 writes were lost. The change is lost, not late: nothing arrived within 45 seconds.

The installed core opens and closes one watch for each program an agent hands to Lervo. This repository had 298 of those on 2026-12-30, so about 600 such moments in the process that also watches the lists of the ADE. A list that missed its change stayed as it was until the next reload, and a resident that missed one waited for the next change of the same file. How often that happened in the installed product is unknown, because a lost change leaves no trace.

## Decision

1. **Every directory watch opens through `watchDirectory`** in `packages/project-storage/src/directory-watch.ts`. It knows each opening and closing in the process, a failed watch included, which is what the event stream's gap belongs to. The set of listeners is one per process for the same reason.
2. **`onWatchGap` tells of each gap, 250 ms and 2 seconds after it.** The first look makes the usual catch-up quick. The second is for a busy host, where the new stream starts late. Gaps that follow each other share a look, and the last one always gets a look of its own. Without an opening or a closing no timer runs, so an idle process stays idle.
3. **`watchFiles` compares and does not guess.** It keeps what its paths were at the last notice: file identity, size, and times. A change the watch delivers reads only the path it names. After a gap it reads all of them again, because a gap does not say what it hid, and notifies only when they differ. A directory that appeared, went, or was replaced inside a gap is followed as if its event had arrived.
4. **The watch of a repository compares its digest and its request files** (`packages/repository-knowledge-runtime/src/repository-gap-look.ts`). After a gap it reads the digest a resident's cycle is fenced on (ADR-0461) and the number and change time of the request files in `.lervo/state` (`packages/repository-knowledge-runtime/src/repository-request-marks.ts`), and notifies only when either differs from the last reading. The digest does not hold those files, yet a request can bring the resident's next wake forward. The watch's filter and this look read one list of their names, `REPOSITORY_REQUEST_NAMES` in `packages/repository-knowledge-runtime/src/repository-change-classification.ts`. One reading runs at a time, and gaps that come meanwhile get one more. A reading that fails counts as a change. A look opens no watch, so it makes no gap and cannot wake itself. After a change the watch delivered, the next gap can notify once more, and the resident's fence then ends that cycle early.
5. **The rule is the same on every system.** Linux and Windows deliver these changes, so a look there finds nothing. It costs one `stat` for each watched path, and one digest for each watched repository.

## Rejected alternatives

- **Read again in each caller.** Eight callers would each need the same repair, and the next one would not know of it.
- **Notify after every gap without comparing.** Each handed program would make every list of the ADE and every resident read again for nothing.
- **Poll the watched files.** ADR-0602 forbids it, and it would cost the Mac all day for something that happens at known moments.
- **Watch files instead of directories.** Node uses another mechanism for a single file, which has no shared stream. It cannot watch a file that does not exist yet, and it follows the old file after a rename, which is how Lervo writes.

## Consequences

- With the scenes that showed the loss, run beside the old code at a load average of about 30: writes while another watch opens, 45 of 300 lost before and 0 of 300 now; a write right after its own watch opened, 20 of 30 before and 0 of 30 now, the latest after 250 ms.
- An edit or a commit of a repository that a gap hid is found too. Edits and commits in ten repositories while another watch opened, two runs beside the old code at a load average of 49: 26 of 280 lost before, 0 of 280 now, the latest after 716 ms.
- A request file that a gap hid is found too: in twelve repositories at a load average of about 60, 0 of 108 requests and 0 of 108 edits were lost, and 108 quiet gaps notified 0 times. The code before this decision lost 47 of 108 requests.
- The digest takes 42 to 109 ms at the median in the five projects of the owner's Mac, most of it Git (load average 46). With the watches a host opens for those five, the start made 45 readings within 10 seconds, and in the 20 minutes after it no watch opened or closed, so nothing was read. Before, a gap read nothing and hid the change. How many gaps a host has in a whole day is not measured.
- A look after a gap costs one `stat` for each path below a watched tree. The trees are the role and capability sources of a project and, in the Node runtime, its assignments: at most 253 assignments and 147 role and capability files in a project on the owner's Mac on 2026-12-31 at 21:00Z, and 560 assignments in one project earlier that day. A tree that keeps history must not be watched this way.
- A watch of the ADE's lists that cannot read what it watches says so in the core's error log, once per reason (`apps/cli/src/core-link-list-changes.ts`, `apps/cli/src/core-link-list-watch-failures.ts`).
- The watches of an event store keep their FIFO channel, which has no such gap. Their directory watch only detects writers without a ping.

`packages/project-storage/test/directory-watch.test.ts` holds decision 2. `packages/repository-knowledge-runtime/test/resident-file-watch-gap.test.ts` holds decision 3 with a kernel that says nothing, and `packages/repository-knowledge-runtime/test/repository-change-watch-gap.test.ts` and `packages/repository-knowledge-runtime/test/repository-gap-look.test.ts` hold decision 4.
