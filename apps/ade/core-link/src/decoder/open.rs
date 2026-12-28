//! Opening a stream decoder on a resident process, named and routed as that process allows, and
//! naming one that opened unnamed (ADE core link, "Requests and responses" and "Failure
//! meaning").

use lervo_session_core::ports::{CoreReport, Failure, FailureCode};
use lervo_session_protocol::core_link::CoreLinkResponse;
use serde_json::{Value, json};

use base64::Engine;
use base64::engine::general_purpose::STANDARD;

use super::LinkDecoder;
use crate::advertised::Ask;
use crate::link::{LinkError, Route};
use crate::names::{
    DECODER_HELD_ANSWERS, DECODER_IN_TURN, DECODER_PEER_ORIGIN, DECODER_PEER_SENDER,
    DECODER_STOP_INPUT, SESSION_RENEWS,
};
use crate::{
    DECODE_DEADLINE, DECODER_DELIVERIES, DECODER_SESSION, SESSION_ACTIVITY, SESSION_BACKGROUND,
    failures,
};

/// The answer to `decoder.open`, and how the decoder opened.
struct Opened {
    response: CoreLinkResponse,
    /// Whether the process heard the session's ID.
    named: bool,
    /// Whether the process routes the session's mentions.
    routed: bool,
    /// The generation of the process that answered.
    generation: u64,
    /// Why the decoder opened short of named and routed, for the diagnostics log.
    unrouted: Option<&'static str>,
    /// Whether the process heard that a turn runs.
    carried: bool,
}

impl LinkDecoder {
    /// Whether `request` may go to the decoder as it stands. Unless it holds its process
    /// (`holding`), the decoder opens again on the current process when another one became
    /// current. Output behind a kept request is read again with it, never alone on a decoder
    /// opened anew.
    pub(super) fn may_send(&mut self, request: &Value) -> Result<(), Failure> {
        if self.open && !self.holding() && self.generation != self.core.link.current_generation() {
            self.open = false;
        }
        if !self.open && request["kind"] == "decoder.output" && self.kept() > 0 {
            return Err(self.keep_again());
        }
        Ok(())
    }

    /// Makes the decoder ready for a request: opens it when it is not open, and names an open one
    /// that its process can name by now.
    pub(super) async fn ready(&mut self) -> Result<(), Failure> {
        if self.open {
            self.name_in_place().await;
            return Ok(());
        }
        let opened = self.open_decoder().await?;
        match opened.response {
            CoreLinkResponse::DecoderDecodedResponse(response) => {
                // Kept while the next process is slow or gone: the provider is the same.
                if let Some(stop) = response.stop_input {
                    self.stop_input = STANDARD.decode(stop.to_string()).ok();
                }
                // Kept as well: only another start of the provider changes what it runs on, and by
                // then the session's file may name settings that this one did not start from.
                self.outdated |= response.settings_outdated == Some(true);
                // The last decoder's state went with it; what it showed may no longer hold.
                if self.opened_before {
                    self.reset = Some(self.reset.unwrap_or(false) || self.mid_line);
                    self.report_move(opened.generation, opened.carried);
                }
                (self.streaming, self.asking) = (false, false);
                self.question_over();
                self.opened_before = true;
                self.open = true;
                self.generation = opened.generation;
                self.named = opened.named;
                self.routed = opened.routed;
                self.report_routing(opened.unrouted);
                Ok(())
            }
            CoreLinkResponse::CoreFailedResponse(response) => {
                Err(failures::from_core(&response.code, None))
            }
            CoreLinkResponse::CoreResultResponse(_)
            | CoreLinkResponse::TranscriptPageResponse(_)
            | CoreLinkResponse::CoreChangedMessage(_)
            | CoreLinkResponse::CoreTurnsMessage(_)
            | CoreLinkResponse::CoreNoticesMessage(_) => {
                Err(Failure::new(FailureCode::ApplicationFailed))
            }
        }
    }

    /// Opens the decoder in the current resident process. Only a process that advertised
    /// `decoder.session` hears the session's ID, because an older one ends the link on a field it
    /// cannot validate. A process that also advertised `decoder.deliveries` routes the session's
    /// mentions: the session host performs the deliveries its answers carry (Lervo ADE rooms).
    ///
    /// The process running now is asked what it advertises first whenever the record does not
    /// describe it: after the process that advertised ended, and before a process has answered
    /// any workspace list. A decoder that opens after a restart therefore stays named and routed.
    /// Opened unrouted, its turns would deliver nothing, and a turn delivered to it would show as
    /// the owner's message.
    ///
    /// The decoder opens unnamed only when the process does not advertise `decoder.session`, or
    /// when it could not be asked within the deadline; the diagnostics log then says which.
    async fn open_decoder(&self) -> Result<Opened, Failure> {
        // The process ended, or another became current, twice while this decoder opened.
        let mut unrouted = "process_replaced";
        for _ in 0..2 {
            let learned = self.core.learn_current(DECODE_DEADLINE, Ask::Once).await;
            if learned.is_err() {
                unrouted = "advertisement_unknown";
                break;
            }
            let Some(generation) = self.core.advertiser_of(DECODER_SESSION) else {
                unrouted = "session_unadvertised";
                break;
            };
            let routed = self.core.advertiser_of(DECODER_DELIVERIES) == Some(generation);
            let opening = self.opening(true, routed, Some(generation));
            let carried = opening.get("inTurn").is_some();
            let answer = self
                .core
                .ask_along(opening, DECODE_DEADLINE, Route::Only(generation), false)
                .await;
            match answer {
                Ok((response, _)) => {
                    return Ok(Opened {
                        response,
                        named: true,
                        routed,
                        generation,
                        unrouted: (!routed).then_some("deliveries_unadvertised"),
                        carried,
                    });
                }
                // The process ended, or another became current, since the record was read: ask
                // the one that runs now, starting it first when none does.
                Err(LinkError::Replaced | LinkError::Unavailable) => {}
                // A process that is only slow would open the decoder unrouted if asked again
                // without the session's ID, so the request fails instead.
                Err(error @ (LinkError::Timeout | LinkError::NotStarted(_))) => {
                    return Err(failures::from_link(&error));
                }
            }
        }
        let (response, generation) = self
            .core
            .ask_on(
                self.opening(false, false, None),
                DECODE_DEADLINE,
                None,
                false,
            )
            .await?;
        Ok(Opened {
            response,
            named: false,
            routed: false,
            generation,
            unrouted: Some(unrouted),
            carried: false,
        })
    }

    /// The `decoder.open` request, with the session's ID when `named` and `deliveries` when
    /// `routed`. It asks for the background work and the turn's activity only of the process of
    /// `generation`, when that process advertised them: another would end the link on a field it
    /// cannot validate. Inside a turn it says so to a process that advertised `decoder.in_turn`,
    /// which then stops the turn and judges its end.
    fn opening(&self, named: bool, routed: bool, generation: Option<u64>) -> Value {
        let mut opening = json!({
            "kind": "decoder.open",
            "decoderId": self.decoder_id,
            "provider": self.provider,
        });
        if named {
            opening["sessionId"] = Value::from(self.session_id.as_str());
        }
        if routed {
            opening["deliveries"] = Value::from(true);
        }
        if let Some(generation) = generation {
            for (name, field) in [
                (SESSION_BACKGROUND, "background"),
                (SESSION_ACTIVITY, "activity"),
                (DECODER_STOP_INPUT, "stopInput"),
                (DECODER_PEER_ORIGIN, "peerOrigin"),
                (DECODER_PEER_SENDER, "peerSender"),
                (DECODER_HELD_ANSWERS, "heldAnswers"),
                (SESSION_RENEWS, "renews"),
            ] {
                if self.core.advertised_by(generation, name) {
                    opening[field] = Value::from(true);
                }
            }
            if self.in_turn && self.core.advertised_by(generation, DECODER_IN_TURN) {
                opening["inTurn"] = Value::from(true);
            }
        }
        opening
    }

    /// Reports a decoder that opened again on another process inside a turn, and whether that
    /// process heard that the turn runs. What only the last process knew of the turn is lost
    /// there, such as tool calls waiting for their results (ADE core link, "Drain").
    fn report_move(&self, to: u64, carried: bool) {
        if !self.in_turn || to == self.generation {
            return;
        }
        self.core.report(CoreReport::DecoderMoved {
            session_id: self.session_id.clone(),
            from: self.generation,
            to,
            carried,
        });
    }

    /// Names and routes an open, unnamed decoder on its own process, in the middle of a turn or
    /// not, once that process is known to advertise `decoder.deliveries`.
    ///
    /// This is safe only there. Every release that advertises `decoder.deliveries` keeps a
    /// decoder it knows unnamed when the session host names it, with its turn, its line, and the
    /// usage it holds. Releases 0.50.0 and 0.51.0 advertise `decoder.session` alone and replace
    /// the decoder instead, and every release replaces a decoder it already knows by a session's
    /// ID. Either would lose the running turn's state, so a decoder on a process that advertises
    /// `decoder.session` alone, and one that opened named but unrouted, wait for the next turn.
    async fn name_in_place(&mut self) {
        if self.named
            || !self.core.advertised_by(self.generation, DECODER_SESSION)
            || !self.core.advertised_by(self.generation, DECODER_DELIVERIES)
        {
            return;
        }
        let answer = self
            .core
            .ask_along(
                self.opening(true, true, Some(self.generation)),
                DECODE_DEADLINE,
                Route::Holder(self.generation),
                false,
            )
            .await;
        // A failure leaves the decoder as it was; the request that follows meets the same process.
        if let Ok((CoreLinkResponse::DecoderDecodedResponse(_), _)) = answer {
            self.named = true;
            self.routed = true;
            self.report_routing(None);
        }
    }

    /// Reports a decoder that is open short of named and routed, with why, and one that was
    /// reported so and is routed again.
    fn report_routing(&mut self, unrouted: Option<&'static str>) {
        let session_id = self.session_id.clone();
        let generation = self.generation;
        match unrouted {
            Some(reason) => {
                self.reported_unrouted = true;
                self.core.report(CoreReport::DecoderUnrouted {
                    session_id,
                    generation,
                    named: self.named,
                    reason,
                });
            }
            None if self.reported_unrouted => {
                self.reported_unrouted = false;
                self.core.report(CoreReport::DecoderRerouted {
                    session_id,
                    generation,
                });
            }
            None => {}
        }
    }
}
