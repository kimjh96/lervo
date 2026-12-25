//! Ends a command of a hosted session that takes more than its share of this computer's memory
//! (ADR-0956). It tells the core, whose next words to the agent say why, and the conversation,
//! where the person reads it. The other commands, the provider, and its turn go on. While no
//! session works, nothing is looked at.

mod judging;

use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Arc, Weak};
use std::time::{Duration, Instant};

use lervo_session_core::ports::{CommandOutgrew, ConversationMode, ConversationNotice, Core};
use lervo_session_core::transcript::NoticeValue;
use lervo_session_protocol::Identifier;
use lervo_session_stream::family::{Judgement, Large, MemoryLook, MemoryWatch, Outgrown};
use tokio::task::JoinSet;

use self::judging::Judging;
use crate::diagnostics::{Diagnostics, Field};
use crate::host::Host;
use crate::session::SessionHandle;

/// One command may take this part of the computer's memory: half. The rest is for the owner's
/// own programs, the providers, and the other commands.
const COMMAND_PART: u64 = 2;
/// How often the commands are looked at while a session works. The command that starved the owner's
/// Mac grew by about 1 GB a second (2026-12-25), so from an eighth of the limit, where the looks
/// become frequent, one cannot reach the end of the memory between two looks.
const PACE: Duration = Duration::from_secs(5);
/// How often while only terminal sessions run. One never says whether it works, so it counts as
/// working while it runs, and at `PACE` the looks alone would cost more than twenty idle sessions
/// may. A command that grows by 1 GB a second still cannot reach the end of the memory between
/// two looks.
const TERMINAL_PACE: Duration = Duration::from_secs(10);
/// How often while a session's commands hold enough to come near the limit.
const NEAR_PACE: Duration = Duration::from_millis(500);
/// How long a command that was asked to end may take before it is killed.
const GRACE: Duration = Duration::from_secs(1);
/// The code the conversation's line and the agent's note share.
const OUTGREW_CODE: &str = "command_outgrew_memory";
const BYTES_PER_MEGABYTE: u64 = 1024 * 1024;

/// The sessions that work now.
struct Working {
    /// Each with its provider's first process.
    providers: Vec<(Identifier, u32)>,
    pace: Duration,
}

/// Watches the commands of every working session until the host ends. `memory` is this
/// computer's, or `None` where the system does not say; then no command is watched. `judge` measures
/// one command and may take long. Neither the looks nor another command wait for it.
pub(crate) async fn follow<C: Core, J>(host: Weak<Host<C>>, memory: Option<u64>, judge: J)
where
    J: Fn(Large) -> Judgement + Clone + Send + 'static,
{
    let Some(diagnostics) = host.upgrade().map(|host| host.diagnostics.clone()) else {
        return;
    };
    let Some(limit) = memory.map(|memory| memory / COMMAND_PART) else {
        unwatched(&diagnostics, "memory_unknown");
        return;
    };
    let mut watch = MemoryWatch::new(limit);
    let mut judging = Judging::default();
    let mut said = BTreeSet::new();
    loop {
        let Some(working) = working(&host).await else {
            return;
        };
        let providers: Vec<u32> = working
            .providers
            .iter()
            .map(|(_, provider)| *provider)
            .collect();
        let looked = tokio::task::spawn_blocking(move || {
            let look = watch.look(&providers);
            (watch, look)
        });
        let Ok((back, look)) = looked.await else {
            unwatched(&diagnostics, "task_failed");
            return;
        };
        watch = back;
        let near = look.as_ref().is_some_and(|look| look.near);
        let causes = unseen(look.as_ref());
        for large in judging.unjudged(look.map(|look| look.large).unwrap_or_default()) {
            let session = working
                .providers
                .iter()
                .find(|(_, provider)| *provider == large.provider);
            if let Some((session, _)) = session {
                let (host, session, judge) = (host.clone(), session.clone(), judge.clone());
                judging.begin(large.command, settle(host, session, large, limit, judge));
            }
        }
        let rest = tokio::time::sleep(if near { NEAR_PACE } else { working.pace });
        tokio::pin!(rest);
        loop {
            let mut causes = causes.clone();
            causes.extend(judging.unmeasured().then_some("command_unmeasured"));
            // Each is said once, not at every look, until it is over.
            for cause in causes.difference(&said) {
                unwatched(&diagnostics, cause);
            }
            said = causes;
            tokio::select! {
                () = &mut rest => break,
                () = judging.one_settled() => {}
            }
        }
    }
}

/// Judges `large`, a command of `session`, and ends it at once when it outgrew `limit`. Returns
/// whether somebody could tell what it takes.
async fn settle<C: Core, J>(
    host: Weak<Host<C>>,
    session: Identifier,
    large: Large,
    limit: u64,
    judge: J,
) -> bool
where
    J: Fn(Large) -> Judgement + Send + 'static,
{
    match tokio::task::spawn_blocking(move || judge(large)).await {
        Ok(Judgement::Outgrown(outgrown)) => {
            end(host, session, outgrown, limit).await;
            true
        }
        Ok(Judgement::Within) => true,
        Ok(Judgement::Unmeasured) | Err(_) => false,
    }
}

/// The sessions that work now, once there is one, or `None` once the host ended.
async fn working<C: Core>(host: &Weak<Host<C>>) -> Option<Working> {
    loop {
        let (providers, pace, joined, mut waits) = {
            let host = host.upgrade()?;
            let registry = host.registry();
            let provider = |(session, handle): (&Identifier, &SessionHandle)| {
                Some((session.clone(), handle.working_provider()?))
            };
            let providers: Vec<_> = registry.sessions.iter().filter_map(provider).collect();
            let turns = registry.sessions.values().any(|handle| {
                handle.mode == ConversationMode::Native && handle.working_provider().is_some()
            });
            let mut waits = JoinSet::new();
            if providers.is_empty() {
                // One that works under a provider without a number is not waited for: it is never
                // looked at, and its wait would end at once.
                let resting = registry.sessions.values();
                let resting = resting.filter(|handle| handle.is_running() && !handle.is_occupied());
                for handle in resting {
                    let handle = handle.clone();
                    waits.spawn(async move { handle.occupied().await });
                }
            }
            let pace = if turns { PACE } else { TERMINAL_PACE };
            (providers, pace, Arc::clone(&registry.joined), waits)
        };
        if !providers.is_empty() {
            return Some(Working { providers, pace });
        }
        tokio::select! {
            () = joined.notified() => {}
            Some(_) = waits.join_next() => {}
        }
    }
}

/// Ends `outgrown`, a command of `session`, then records it, tells the core, and shows it in the
/// conversation.
async fn end<C: Core>(host: Weak<Host<C>>, session: Identifier, outgrown: Outgrown, limit: u64) {
    let started = Instant::now();
    let (pid, program, bytes) = (
        outgrown.largest.pid,
        outgrown.largest.name.clone(),
        outgrown.bytes,
    );
    let ended = tokio::task::spawn_blocking(move || outgrown.end(GRACE)).await;
    let ended = ended.unwrap_or(false);
    let took = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
    let Some(host) = host.upgrade() else {
        return;
    };
    host.diagnostics.record(
        "session.command_outgrew",
        &[
            ("session", Field::Code(session.as_str())),
            ("pid", Field::Number(u64::from(pid))),
            ("program", Field::Program(&program)),
            ("megabytes", Field::Number(bytes / BYTES_PER_MEGABYTE)),
            ("limitMegabytes", Field::Number(limit / BYTES_PER_MEGABYTE)),
            ("tookMs", Field::Number(took)),
            ("ended", Field::Number(u64::from(ended))),
        ],
    );
    let outgrew = CommandOutgrew {
        session_id: session.as_str().to_owned(),
        program,
        bytes,
        limit_bytes: limit,
        ended,
    };
    let notice = notice(&outgrew);
    let core = Arc::clone(&host.core);
    // The core may be starting; the looks go on meanwhile, and the conversation hears at once.
    tokio::spawn(async move { core.command_outgrew(&outgrew).await });
    host.show_notice(notice).await;
}

/// The conversation's line of the ended command, where the person reads that it did not fail by
/// itself.
fn notice(outgrew: &CommandOutgrew) -> ConversationNotice {
    let bytes = |bytes: u64| NoticeValue::Integer(i64::try_from(bytes).unwrap_or(i64::MAX));
    ConversationNotice {
        session: outgrew.session_id.clone(),
        code: OUTGREW_CODE.to_owned(),
        parameters: BTreeMap::from([
            (
                "program".to_owned(),
                NoticeValue::Text(outgrew.program.clone()),
            ),
            ("bytes".to_owned(), bytes(outgrew.bytes)),
            ("limitBytes".to_owned(), bytes(outgrew.limit_bytes)),
            ("ended".to_owned(), NoticeValue::Flag(outgrew.ended)),
        ]),
        created_at_ms: crate::clock::now_ms(),
    }
}

/// Why a look left commands unjudged, as codes.
fn unseen(look: Option<&MemoryLook>) -> BTreeSet<&'static str> {
    let cause = match look {
        None => Some("process_table_unreadable"),
        Some(look) => look.unsure.then_some("provider_unknown"),
    };
    cause.into_iter().collect()
}

fn unwatched(diagnostics: &Diagnostics, cause: &'static str) {
    diagnostics.record(
        "session.command_memory_unwatched",
        &[("cause", Field::Code(cause))],
    );
}

#[cfg(test)]
mod tests;
