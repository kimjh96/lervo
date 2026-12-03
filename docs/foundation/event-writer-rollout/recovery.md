# Interrupted apply

A pending owner-only transaction blocks status, new plans, and ordinary project storage.

## By itself

When the core starts, when a checkout is activated automatically, and when `lervo upgrade --apply` starts, Lervo runs this recovery once before it activates anything. It never repeats it on a timer.

A process that activates or recovers holds a lock on `.lervo/data/event-contract.lock`, which the operating system releases when the process ends. So recovery never touches a change another process is still making: it waits up to 60 seconds for that process, and then reports `event_writer_activation_running` and changes nothing. A process of CLI 0.80.0 or earlier takes no lock, so it must be stopped first.

A recovery that fails leaves the transaction as it is. The owner's list names the repository with the reason, `event_writer_recovery_required`.

## By hand

Run explicit recovery:

```text
lervo event-contract recover --json
```

Recovery reports exactly `completed`, `rolled_back`, or `current` when nothing was pending, or fails with `event_writer_recovery_required`. It never guesses from a missing response. A transaction without its journal was already settled and only its removal was cut off, because the journal is written before the transaction appears. It is removed when the writer coordinate is whole, and refused otherwise.

Before resuming writers, run status and replay the full chain.
