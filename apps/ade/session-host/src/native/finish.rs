//! What a native session does once its provider ended: ends what the provider left, reports the
//! exit to the core, and serves the ended session a while.

use std::time::Duration;

use lervo_session_core::ports::{Decoded, StreamDecoder};
use lervo_session_core::status::{EndReason, SessionEvent};
use lervo_session_core::transcript::Input;
use lervo_session_stream::StreamProcess;
use tokio::sync::{mpsc, oneshot};

use super::Native;
use super::ending::{EXIT_GRACE, Ending};
use crate::session::{Command, Left, linger, unserved};

/// How long the end of a provider that was ended waits for the core, which may be why.
const LONGEST_CLOSE: Duration = Duration::from_millis(200);

/// How the actor of an ended session leaves.
pub(super) enum Leave {
    /// It still answers for a while.
    Lingers,
    /// It rested until it stopped.
    Rested,
    /// Its provider starts again at once, and what it leaves goes here (ADR-1076).
    Renews(oneshot::Sender<Left>),
}

/// How a session came to its end.
pub(super) struct End {
    /// A stop, the session's rest, or its renewal asked for it.
    pub(super) stopped: bool,
    pub(super) leave: Leave,
    pub(super) ending: Ending,
}

impl<D: StreamDecoder> Native<D> {
    /// Ends what the provider left, reports the end, and serves the ended session a while.
    pub(super) async fn finish(
        mut self,
        mut process: StreamProcess,
        mut commands: mpsc::Receiver<Command>,
        end: End,
    ) {
        let End {
            mut stopped,
            leave,
            mut ending,
        } = end;
        // A turn the provider ran when it ended may have started what nothing ties to it any more.
        let mid_turn = self.in_turn;
        self.apply(vec![Decoded::Conversation(Input::Finish)]);
        let forced = self.show_forced().await;
        stopped |= forced;
        let (unreported, failed_at_start) = self.first_turn.end();
        if let Some(outcome) = unreported {
            self.first_turn_ended(outcome);
        }
        self.set_turn(false);
        if !matches!(leave, Leave::Renews(_)) {
            self.drop_waiting();
            self.drop_held();
        }
        process.close_input().await;
        if !forced {
            let ended = ending.finish(&mut process, &self.known, mid_turn).await;
            self.show_left(ended);
        }
        let exit = match tokio::time::timeout(EXIT_GRACE, process.wait()).await {
            Ok(exit) => exit,
            Err(_) => {
                let _ = process.kill().await;
                process.wait().await
            }
        };
        let code = exit
            .as_ref()
            .ok()
            .and_then(|exit| exit.code)
            .and_then(|code| u8::try_from(code).ok());
        // The core forgets the decoder before it hears of the exit, so the exit's report finds
        // no turn that this run still follows.
        let decoder = if forced {
            let closing = tokio::time::timeout(LONGEST_CLOSE, self.decoder.close());
            closing.await.ok().flatten()
        } else {
            self.decoder.close().await
        };
        if let Some(report) = self.on_exit.take() {
            report(code, decoder, self.fanout.background_counts());
        }
        let exited_cleanly = exit.ok().map(|exit| exit.success);
        // A run that never finished a turn ends as failed, not as one that worked and exited.
        let reason = if failed_at_start && !stopped {
            EndReason::Failed
        } else {
            EndReason::of_exit(stopped, exited_cleanly)
        };
        match leave {
            Leave::Lingers => {
                self.fanout.change(SessionEvent::Exited(reason));
                linger(&mut commands, |command| self.command(command)).await;
            }
            // It does not linger: the next attach finds none, and the interface opens it again,
            // which resumes the provider's session.
            Leave::Rested => self.fanout.change(SessionEvent::Exited(reason)),
            // Its followers hear of the session again once it runs, not of this end.
            Leave::Renews(_) => {
                for command in unserved(&mut commands) {
                    self.keep_for_next(command, &leave);
                }
                let left = self.leave_for_next();
                if let Leave::Renews(next) = leave
                    && let Err(left) = next.send(left)
                {
                    // The session host waited no longer, and starts nothing.
                    left.give_back(&self.room);
                }
                self.fanout.change(SessionEvent::Exited(reason));
            }
        }
        self.answer_unserved(&mut commands);
    }

    /// Answers what is still queued as the actor ends, which reaches no provider.
    fn answer_unserved(&mut self, commands: &mut mpsc::Receiver<Command>) {
        for command in unserved(commands) {
            self.command(command);
        }
    }
}
