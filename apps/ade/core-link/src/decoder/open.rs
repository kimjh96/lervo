//! Opening a stream decoder on a resident process, named and routed as that process allows
//! (ADE core link, "Requests and responses").

use lervo_session_core::ports::Failure;
use lervo_session_protocol::core_link::CoreLinkResponse;
use serde_json::{Value, json};

use super::LinkDecoder;
use crate::{DECODE_DEADLINE, DECODER_DELIVERIES, DECODER_SESSION};

/// The answer to `decoder.open`, and how the decoder opened.
pub(super) struct Opened {
    pub(super) response: CoreLinkResponse,
    /// Whether the process heard the session's ID.
    pub(super) named: bool,
    /// Whether the process routes the session's mentions.
    pub(super) routed: bool,
    /// The generation of the process that answered.
    pub(super) generation: u64,
}

impl LinkDecoder {
    /// Opens the decoder in the current resident process. Only a process that advertised
    /// `decoder.session` hears the session's ID, because an older one ends the link on a field it
    /// cannot validate; when another process became current meanwhile, the decoder opens without
    /// it and the new process records no usage for it.
    ///
    /// A process that also advertised `decoder.deliveries` routes the session's mentions: the
    /// session host performs the deliveries its answers carry (Lervo ADE rooms).
    ///
    /// When the process that advertised them has ended, the one running now is asked what it
    /// advertises first, so a decoder that opens again after a restart stays named and routed.
    /// Opened unrouted, its deliveries would show as the owner's messages.
    pub(super) async fn open_decoder(&self) -> Result<Opened, Failure> {
        let opened = json!({
            "kind": "decoder.open",
            "decoderId": self.decoder_id,
            "provider": self.provider,
        });
        if let Some(answer) = self.open_named(&opened).await {
            return Ok(answer);
        }
        if self.core.advertiser_of(DECODER_SESSION).is_some() {
            self.core.refresh_advertised(None, DECODE_DEADLINE).await;
            if let Some(answer) = self.open_named(&opened).await {
                return Ok(answer);
            }
        }
        let (response, generation) = self
            .core
            .ask_on(opened, DECODE_DEADLINE, None, false)
            .await?;
        Ok(Opened {
            response,
            named: false,
            routed: false,
            generation,
        })
    }

    /// Opens the decoder with the session's ID on the process that advertised `decoder.session`,
    /// or `None` when none did or that process no longer runs.
    async fn open_named(&self, opened: &Value) -> Option<Opened> {
        let generation = self.core.advertiser_of(DECODER_SESSION)?;
        let mut named = opened.clone();
        named["sessionId"] = Value::from(self.session_id.as_str());
        let routed = self.core.advertiser_of(DECODER_DELIVERIES) == Some(generation);
        if routed {
            named["deliveries"] = Value::from(true);
        }
        let (response, _) = self
            .core
            .ask_on(named, DECODE_DEADLINE, Some(generation), false)
            .await
            .ok()?;
        Some(Opened {
            response,
            named: true,
            routed,
            generation,
        })
    }
}
