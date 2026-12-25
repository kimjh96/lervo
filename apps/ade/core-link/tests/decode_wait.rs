//! Reading the provider's output from a resident process under load (pli_eaaa1a59): the session
//! host waits for a late answer instead of dropping what it decoded, and a stretch of slow or
//! failed reading shows one notice, not one per chunk.

// A failing setup step should stop the test at once, so this test file may unwrap.
#![allow(clippy::unwrap_used)]
#![cfg(unix)]

use std::collections::BTreeMap;
use std::time::{Duration, Instant};

use lervo_core_link::{CoreLink, LinkDecoder, OutputPatience};
use lervo_session_core::ports::{
    ConversationMode, Core, CoreCall, Decoded, Launch, Running, StreamDecoder,
};
use lervo_session_core::status::SessionEvent;
use lervo_session_core::transcript::{Content, Input};

/// How long a test waits for what must come. A Mac under load may take seconds to start a process,
/// so this only stops a test that would hang.
const COMES: Duration = Duration::from_secs(60);
/// How long the turns of these tests stay without output before they count as ended.
const QUIET: Duration = Duration::from_millis(300);
/// How long a stand-in that was told once has to be told again, which it must not be.
const AGAIN: Duration = Duration::from_millis(300);
/// The session of these tests, as the stand-in names it in its trace.
const SESSION: &str = "s";
/// How the trace says that the session's turn ended on another process, and that none read its end.
const ENDED: &str = "turns.ended s";
const UNREAD: &str = "turns.unread s";

/// The stand-in resident process, which answers "slow" after 0.4 s, "stuck" and "late", a turn's
/// end, after 1 s, and fails "broken" at once. A read waits `most` for its answer, and a turn whose
/// output was lost ends after `quiet` without output. A test that is about neither passes [`COMES`],
/// so that a busy Mac changes nothing in it.
fn core(most: Duration, quiet: Duration) -> CoreLink {
    let path = format!("{}/tests/fake-resident.sh", env!("CARGO_MANIFEST_DIR"));
    CoreLink::new(path, vec!["current".to_owned()])
        .unwrap()
        .with_output_patience(OutputPatience {
            slow: Duration::from_millis(200),
            most,
            quiet,
        })
}

fn launch() -> Launch {
    Launch {
        session_id: SESSION.to_owned(),
        workspace_id: "w".to_owned(),
        mode: ConversationMode::Native,
        provider: "claude".to_owned(),
        program: "/opt/claude".to_owned(),
        arguments: Vec::new(),
        environment: Vec::new(),
        working_directory: std::env::temp_dir(),
        initial_input: None,
        initial_images: Vec::new(),
        environment_remove: Vec::new(),
        transcript: false,
        continues: None,
    }
}

/// The notice codes and the agent's words among `decoded`, in order, and whether output was lost.
fn shown(decoded: &[Decoded]) -> (Vec<String>, bool) {
    let mut seen = Vec::new();
    let mut lost = false;
    for item in decoded {
        match item {
            Decoded::Conversation(Input::Item { content, .. }) => match content {
                Content::LervoNotice { code, .. } => seen.push(code.clone()),
                Content::AgentMessage(text) => seen.push(format!("says {text}")),
                _ => {}
            },
            Decoded::Reset { lost: true } => lost = true,
            _ => {}
        }
    }
    (seen, lost)
}

#[tokio::test]
async fn waits_for_a_late_answer_and_says_once_that_reading_was_slow() {
    let core = core(COMES, COMES);
    let mut decoder = core.decoder(&launch());
    // The first slow answer is kept whole and told once; the next one in the stretch is not told.
    assert_eq!(
        shown(&decoder.output(b"slow\n").await),
        (
            vec!["says slow".to_owned(), "core_decoding_slow".to_owned()],
            false
        )
    );
    assert_eq!(
        shown(&decoder.output(b"slow\n").await),
        (vec!["says slow".to_owned()], false)
    );
}

/// How many turns' ends `decoded` holds.
fn turn_ends(decoded: &[Decoded]) -> usize {
    decoded
        .iter()
        .filter(|item| matches!(item, Decoded::Status(SessionEvent::TurnFinished)))
        .count()
}

/// Whether `decoded` holds a turn's end.
fn ends_turn(decoded: &[Decoded]) -> bool {
    turn_ends(decoded) > 0
}

/// `all`, what the decoder already read, with what it reads without new output each time something
/// waits, until `done`. What is waited for may be in `all` on a busy Mac. Nothing coming within
/// [`COMES`] fails the test.
async fn read_waiting(
    decoder: &mut LinkDecoder,
    mut all: Vec<Decoded>,
    done: impl Fn(&[Decoded]) -> bool,
) -> Vec<Decoded> {
    for _ in 0..5 {
        if done(&all) {
            break;
        }
        tokio::time::timeout(COMES, decoder.late()).await.unwrap();
        all.extend(decoder.output(b"").await);
    }
    all
}

#[tokio::test]
async fn shows_one_failure_for_a_stretch_of_lost_output() {
    let core = core(COMES, COMES);
    let mut decoder = core.decoder(&launch());
    let (first, lost) = shown(&decoder.output(b"broken\n").await);
    assert_eq!(first, ["core_decoding_failed"]);
    assert!(lost);
    // A second loss in the same stretch still resets, without a second notice.
    let (second, lost) = shown(&decoder.output(b"broken\n").await);
    assert!(second.is_empty(), "{second:?}");
    assert!(lost);
}

#[tokio::test]
async fn keeps_a_turn_end_that_answers_after_its_read_stopped_waiting() {
    let core = core(Duration::from_millis(300), COMES);
    let mut decoder = core.decoder(&launch());
    // The read gives up without a notice or a reset: the answer still comes.
    let (shown_now, lost) = shown(&decoder.output(b"late\n").await);
    assert!(shown_now.is_empty() && !lost, "{shown_now:?}");
    let decoded = read_waiting(&mut decoder, Vec::new(), ends_turn).await;
    assert!(ends_turn(&decoded), "{decoded:?}");
    assert_eq!(
        shown(&decoded),
        (vec!["core_decoding_slow".to_owned()], false)
    );
    // Nothing else waits.
    assert!(
        tokio::time::timeout(Duration::from_millis(500), decoder.late())
            .await
            .is_err()
    );
}

#[tokio::test]
async fn reads_a_late_answer_before_the_output_sent_after_it() {
    let core = core(Duration::from_millis(300), COMES);
    let mut decoder = core.decoder(&launch());
    // Output arrives before the late answer to the turn's end; neither is dropped.
    assert!(decoder.output(b"late\n").await.is_empty());
    let mut decoded = decoder.output(b"slow\n").await;
    let said = |all: &[Decoded]| shown(all).0.contains(&"says slow".to_owned());
    decoded = read_waiting(&mut decoder, decoded, said).await;
    let end = decoded
        .iter()
        .position(|item| matches!(item, Decoded::Status(SessionEvent::TurnFinished)));
    let words = decoded.iter().position(|item| {
        matches!(
            item,
            Decoded::Conversation(Input::Item {
                content: Content::AgentMessage(_),
                ..
            })
        )
    });
    assert!(
        end.is_some() && words.is_some() && end < words,
        "{decoded:?}"
    );
    assert!(!shown(&decoded).1, "nothing was lost: {decoded:?}");
}

#[tokio::test]
async fn ends_a_turn_whose_output_was_lost_once_its_provider_stays_quiet() {
    let core = core(COMES, QUIET);
    let mut decoder = core.decoder(&launch());
    let (_, started) = decoder.send("go").await;
    assert!(
        started
            .iter()
            .any(|item| matches!(item, Decoded::Status(SessionEvent::TurnStarted)))
    );
    let read = decoder.output(b"broken\n").await;
    let decoded = read_waiting(&mut decoder, read, ends_turn).await;
    assert_eq!(
        shown(&decoded),
        (vec!["core_decoding_failed".to_owned()], true)
    );
    assert_eq!(turn_ends(&decoded), 1, "{decoded:?}");
    // The turn ended, so nothing more waits.
    assert!(
        tokio::time::timeout(Duration::from_millis(500), decoder.late())
            .await
            .is_err()
    );
}

/// A lost answer leaves open whether the turn ended, for as long as the provider keeps writing. On
/// 2026-12-25 that held a session host to its old program for hours (pli_6acfaeae), so the doubt
/// goes to the next program, which ends the turn once its provider stays quiet.
#[tokio::test]
async fn a_turn_whose_output_was_lost_goes_on_in_the_next_program() {
    let first = core(COMES, COMES);
    let mut decoder = first.decoder(&launch());
    decoder.send("go").await;
    assert!(decoder.carry().is_ok(), "a turn alone holds nothing");
    assert!(shown(&decoder.output(b"broken\n").await).1);
    let carried = decoder.carry();
    assert!(carried.is_ok(), "{carried:?}");
    let next_core = core(COMES, QUIET);
    let mut next = next_core.carried_decoder(carried.unwrap()).unwrap();
    // It still writes, so the quiet is counted from there: without that, it would run out sooner.
    tokio::time::sleep(QUIET / 2).await;
    let wrote = Instant::now();
    let mut decoded = next.output(b"more\n").await;
    decoded = read_waiting(&mut next, decoded, ends_turn).await;
    assert!(wrote.elapsed() >= QUIET, "{:?}", wrote.elapsed());
    assert_eq!(turn_ends(&decoded), 1, "{decoded:?}");
}

/// A core that sends turns and was told that the session's turn runs, with the trace of what it was
/// asked.
async fn watching_core(release: &str, name: &str) -> (CoreLink, Trace) {
    let trace = Trace::new(name);
    let path = format!("{}/tests/fake-resident.sh", env!("CARGO_MANIFEST_DIR"));
    let core = CoreLink::new(
        path,
        vec![
            release.to_owned(),
            String::new(),
            String::new(),
            trace.0.display().to_string(),
        ],
    )
    .unwrap()
    .with_output_patience(OutputPatience {
        slow: COMES,
        most: COMES,
        quiet: QUIET,
    });
    let (sender, mut calls) = tokio::sync::mpsc::unbounded_channel();
    core.report_calls(
        Box::new(move |call| {
            let _ = sender.send(call);
        }),
        Box::new(|| Running {
            turns: vec![SESSION.to_owned()],
            ..Running::default()
        }),
    );
    core.command("workspace.list", serde_json::Map::new())
        .await
        .unwrap();
    tokio::time::timeout(COMES, async {
        while !matches!(calls.recv().await, Some(CoreCall::Watching)) {}
    })
    .await
    .unwrap();
    (core, trace)
}

/// What a stand-in was asked, in a file that goes with the test.
struct Trace(std::path::PathBuf);

impl Trace {
    fn new(name: &str) -> Self {
        let file = format!("lervo-{name}-trace-{}", std::process::id());
        let trace = Self(std::env::temp_dir().join(file));
        let _ = std::fs::remove_file(&trace.0);
        trace
    }

    /// What the stand-in was asked, in order, without its process.
    fn asked(&self) -> Vec<String> {
        std::fs::read_to_string(&self.0)
            .unwrap_or_default()
            .lines()
            .filter_map(|line| line.split_once(' '))
            .map(|(_, asked)| asked.to_owned())
            .collect()
    }

    /// Each word that the session's turn ended, as the stand-in was told it.
    fn told(&self) -> Vec<String> {
        let mut asked = self.asked();
        asked.retain(|line| line == ENDED || line == UNREAD);
        asked
    }

    /// The same once the stand-in was told at least once and had time to be told again.
    async fn told_in_the_end(&self) -> Vec<String> {
        let _ = tokio::time::timeout(COMES, async {
            while self.told().is_empty() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await;
        tokio::time::sleep(AGAIN).await;
        self.told()
    }
}

impl Drop for Trace {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// No process decoded an end that was lost, so the one that counts the turn as running hears of
/// it, also when it is the one the turn ran on (pli_c1577541).
#[tokio::test]
async fn tells_the_core_once_of_a_turn_that_ended_in_lost_output() {
    let (core, trace) = watching_core("ending", "lost-end").await;
    let mut decoder = core.decoder(&launch());
    decoder.send("go").await;
    let read = decoder.output(b"broken\n").await;
    assert!(shown(&read).1);
    let decoded = read_waiting(&mut decoder, read, ends_turn).await;
    assert_eq!(turn_ends(&decoded), 1, "{decoded:?}");
    decoder.turn_ended();
    decoder.turn_ended();
    assert_eq!(trace.told_in_the_end().await, [UNREAD]);
    // The core decodes the end of the next turn itself, so it is not told of that one.
    decoder.send("again").await;
    assert!(ends_turn(&decoder.output(b"finish\n").await));
    decoder.turn_ended();
    assert_eq!(trace.told_in_the_end().await, [UNREAD]);
}

/// As above, for a turn that a session host taking over goes on with, and that wrote to the core
/// that runs now before it fell quiet.
#[tokio::test]
async fn tells_the_next_programs_core_once_of_a_turn_that_ended_in_lost_output() {
    let lost = core(COMES, COMES);
    let mut decoder = lost.decoder(&launch());
    decoder.send("go").await;
    assert!(shown(&decoder.output(b"broken\n").await).1);
    let carried = decoder.carry().unwrap();
    let (core, trace) = watching_core("ending", "carried-lost-end").await;
    let mut next = core.carried_decoder(carried).unwrap();
    let mut decoded = next.output(b"more\n").await;
    decoded = read_waiting(&mut next, decoded, ends_turn).await;
    assert_eq!(turn_ends(&decoded), 1, "{decoded:?}");
    next.turn_ended();
    assert_eq!(trace.told_in_the_end().await, [UNREAD]);
}

/// A core from before `turns.unread` ends the link on the field, so it hears of the end without it.
#[tokio::test]
async fn tells_an_older_core_of_a_lost_end_without_saying_that_nobody_read_it() {
    let (core, trace) = watching_core("draining", "older-lost-end").await;
    let mut decoder = core.decoder(&launch());
    decoder.send("go").await;
    let read = decoder.output(b"broken\n").await;
    read_waiting(&mut decoder, read, ends_turn).await;
    decoder.turn_ended();
    assert_eq!(trace.told_in_the_end().await, [ENDED]);
}

/// The core would take the lost end for the next turn's if it heard of that turn first, and judge
/// a turn that only began (pli_aac69cff).
#[tokio::test]
async fn tells_of_a_lost_end_before_the_message_that_follows_it() {
    let (core, trace) = watching_core("ending", "lost-end-order").await;
    let mut decoder = core.decoder(&launch());
    decoder.send("go").await;
    let read = decoder.output(b"broken\n").await;
    read_waiting(&mut decoder, read, ends_turn).await;
    decoder.turn_ended();
    decoder.send("next").await;
    let asked = trace.asked();
    let last = |start: &str| asked.iter().rposition(|line| line.starts_with(start));
    assert!(last(UNREAD).is_some(), "{asked:?}");
    assert!(last(UNREAD) < last("decoder.send"), "{asked:?}");
}

/// A turn that lost output and then asked the owner, on a core that is told of lost ends.
async fn asks_after_a_loss(name: &str) -> (LinkDecoder, Trace) {
    let (core, trace) = watching_core("ending", name).await;
    let mut decoder = core.decoder(&launch());
    decoder.send("go").await;
    assert!(shown(&decoder.output(b"broken\n").await).1);
    decoder.output(b"ask\n").await;
    (decoder, trace)
}

/// Whether the decoder has something to read before several quiet times are over.
async fn reads_within_the_quiet(decoder: &mut LinkDecoder) -> bool {
    tokio::time::timeout(QUIET * 4, decoder.late())
        .await
        .is_ok()
}

/// A provider that asked is quiet for as long as the owner thinks. Its turn was ended and the core
/// told, so the next work went in as the question's answer (Nari on #2391).
#[tokio::test]
async fn a_question_that_waits_does_not_end_the_turn_that_lost_output() {
    let (mut decoder, trace) = asks_after_a_loss("asked-lost-end").await;
    assert!(!reads_within_the_quiet(&mut decoder).await);
    assert!(!ends_turn(&decoder.output(b"").await));
    // The owner's answer starts the quiet anew, so the turn does not end as they answer.
    decoder
        .answer(
            "req_1",
            &BTreeMap::from([("Which color?".to_owned(), "Blue".to_owned())]),
            "Blue",
        )
        .await
        .unwrap();
    assert!(!ends_turn(&decoder.output(b"").await));
    let decoded = read_waiting(&mut decoder, Vec::new(), ends_turn).await;
    assert_eq!(turn_ends(&decoded), 1, "{decoded:?}");
    decoder.turn_ended();
    assert_eq!(trace.told_in_the_end().await, [UNREAD]);
}

/// The end of a turn the owner stopped at its question can be lost too, and nobody answers then.
#[tokio::test]
async fn a_turn_stopped_at_its_question_ends_once_the_provider_stays_quiet() {
    let (mut decoder, _trace) = asks_after_a_loss("stopped-lost-end").await;
    let (bytes, _) = decoder.interrupt().await.unwrap();
    assert!(!bytes.is_empty());
    let decoded = read_waiting(&mut decoder, Vec::new(), ends_turn).await;
    assert_eq!(turn_ends(&decoded), 1, "{decoded:?}");
}

/// The process the turn ran on still takes it for running, and would not say that the next began.
#[tokio::test]
async fn opens_anew_for_the_message_after_an_end_nobody_read() {
    let (core, trace) = watching_core("ending", "lost-end-opens").await;
    let mut decoder = core.decoder(&launch());
    decoder.send("go").await;
    let read = decoder.output(b"broken\n").await;
    read_waiting(&mut decoder, read, ends_turn).await;
    decoder.send("next").await;
    let asked = trace.asked();
    let of = |start: &str| asked.iter().filter(|line| line.starts_with(start)).count();
    assert_eq!(of("decoder.open"), 2, "{asked:?}");
    assert_eq!(of("in_turn"), 0, "{asked:?}");
}

/// The next program would read the rest of a line without its start.
#[tokio::test]
async fn lost_output_that_ends_inside_a_line_stays_until_the_line_ends() {
    let core = core(COMES, COMES);
    let mut decoder = core.decoder(&launch());
    decoder.send("go").await;
    assert!(shown(&decoder.output(b"broken\nhalf").await).1);
    assert_eq!(decoder.carry(), Err("line_open"));
    decoder.output(b" and the rest\n").await;
    let carried = decoder.carry();
    assert!(carried.is_ok(), "{carried:?}");
}

#[tokio::test]
async fn reads_again_in_order_what_a_process_that_ended_had_not_answered() {
    let starts = std::env::temp_dir().join(format!("lervo-gone-starts-{}", std::process::id()));
    let gone = starts.with_extension("gone");
    let outputs = starts.with_extension("outputs");
    let clean = || {
        for file in [&starts, &gone, &outputs] {
            let _ = std::fs::remove_file(file);
        }
    };
    clean();
    let path = format!("{}/tests/fake-resident.sh", env!("CARGO_MANIFEST_DIR"));
    let core = CoreLink::new(
        path,
        vec![
            "current".to_owned(),
            String::new(),
            starts.display().to_string(),
        ],
    )
    .unwrap()
    .with_output_patience(OutputPatience {
        slow: Duration::from_millis(200),
        most: Duration::from_millis(300),
        quiet: Duration::from_millis(300),
    });
    let mut decoder = core.decoder(&launch());
    // "gone" waits past its read and its process ends without answering; "slow" was sent behind
    // it. Both are read again on the process that starts next, in the order they were sent, and
    // neither twice (Orin on #1184).
    let mut decoded = decoder.output(b"gone\n").await;
    decoded.extend(decoder.output(b"slow\n").await);
    let both = |all: &[Decoded]| {
        let words = shown(all).0;
        words.contains(&"says gone".to_owned()) && words.contains(&"says slow".to_owned())
    };
    decoded = read_waiting(&mut decoder, decoded, both).await;
    let words: Vec<String> = shown(&decoded)
        .0
        .into_iter()
        .filter(|word| word.starts_with("says "))
        .collect();
    assert_eq!(words, ["says gone", "says slow"], "{decoded:?}");
    // The process that starts next decodes each once, in order: "slow" never goes to it alone
    // before "gone", so the core's records count neither twice (Bora, pli_c5e7a618).
    let received = std::fs::read_to_string(&outputs).unwrap();
    let started = std::fs::read_to_string(&starts).unwrap();
    let pids: Vec<&str> = started.lines().collect();
    let next: Vec<&str> = received
        .lines()
        .filter_map(|line| line.split_once(' '))
        .filter(|(pid, _)| Some(pid) == pids.last())
        .map(|(_, data)| data)
        .collect();
    assert_eq!(next, ["Z29uZQo=", "c2xvdwo="], "{received}");
    clean();
}

/// Resolves once the link collected the one process `starts` names and failed what waited on it.
async fn ended(starts: &std::path::Path) {
    let pid = std::fs::read_to_string(starts).unwrap();
    let runs = || {
        std::process::Command::new("/bin/kill")
            .args(["-0", pid.trim()])
            .stderr(std::process::Stdio::null())
            .status()
            .unwrap()
            .success()
    };
    tokio::time::timeout(COMES, async {
        while runs() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();
    // The link's tasks run on this test's thread, so they are done with it after a turn of theirs.
    tokio::time::sleep(Duration::from_millis(100)).await;
}

#[tokio::test]
async fn reads_what_an_ended_process_left_before_a_message_and_opens_once() {
    let starts = std::env::temp_dir().join(format!("lervo-resend-starts-{}", std::process::id()));
    let reports = starts.with_extension("reports");
    let clean = || {
        for extension in ["", "gone", "outputs", "reports"] {
            let _ = std::fs::remove_file(if extension.is_empty() {
                starts.clone()
            } else {
                starts.with_extension(extension)
            });
        }
    };
    clean();
    let path = format!("{}/tests/fake-resident.sh", env!("CARGO_MANIFEST_DIR"));
    let core = CoreLink::new(
        path,
        vec![
            "current".to_owned(),
            reports.display().to_string(),
            starts.display().to_string(),
        ],
    )
    .unwrap()
    .with_output_patience(OutputPatience {
        slow: Duration::from_millis(200),
        most: Duration::from_millis(300),
        quiet: Duration::from_millis(300),
    });
    let mut decoder = core.decoder(&launch());
    // "gone" waits past its read, and its process ends without answering while the session rests.
    let mut decoded = decoder.output(b"gone\n").await;
    ended(&starts).await;
    // The owner's message goes out after "gone" is read again on the next process, on the decoder
    // that opens for both, so the message's turn is not lost to a second opening (Bora,
    // pli_2466513e).
    let (bytes, sent) = decoder.send("hi").await;
    decoded.extend(sent);
    assert_eq!(bytes, b"hi\n");
    // A next process that answers "gone" after its read shows it with a later one.
    let said = |all: &[Decoded]| shown(all).0.contains(&"says gone".to_owned());
    if !said(&decoded) {
        decoded = read_waiting(&mut decoder, decoded, said).await;
    }
    assert!(said(&decoded), "{decoded:?}");
    let opens = std::fs::read_to_string(&reports)
        .unwrap()
        .lines()
        .filter(|line| line.contains("\"decoder.open\""))
        .count();
    // Once on the process that ended, and once on the next one.
    assert_eq!(opens, 2, "{}", std::fs::read_to_string(&reports).unwrap());
    let (_, still) = decoder.send("again").await;
    assert!(
        !shown(&still).0.contains(&"says gone".to_owned()),
        "{still:?}"
    );
    clean();
}
