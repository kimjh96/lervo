//! `carriesContinues` on `core.open` and `room.join` (ADR-0821), against a stand-in resident
//! process of a core that lists `session.continues` and of one that does not, and
//! `claimedSessionDigests` on both, which only a core that lists `session.claimed` hears.

// A failing setup step should stop the test at once, so this test file may unwrap.
#![allow(clippy::unwrap_used)]
#![cfg(unix)]

use lervo_core_link::CoreLink;
use lervo_session_core::ports::{Core, StreamDecoder};
use serde_json::{Map, Value, json};

/// The stand-in of `release` that collects the requests it receives in `reports`.
fn reporting(release: &str, reports: &std::path::Path) -> CoreLink {
    let path = format!("{}/tests/fake-resident.sh", env!("CARGO_MANIFEST_DIR"));
    CoreLink::new(
        path,
        vec![release.to_owned(), reports.display().to_string()],
    )
    .unwrap()
}

/// The requests a stand-in collected whose kind and, for a command, whose command are `name`.
fn collected(reports: &std::path::Path, name: &str) -> Vec<Value> {
    std::fs::read_to_string(reports)
        .unwrap_or_default()
        .lines()
        .map(|line| serde_json::from_str::<Value>(line).unwrap())
        .filter(|request| request["kind"] == name || request["command"] == name)
        .collect()
}

#[tokio::test]
async fn says_it_carries_continues_only_to_a_core_that_lists_session_continues() {
    for (release, carries) in [("joins", false), ("continuing", true)] {
        let reports = std::env::temp_dir().join(format!(
            "lervo-carries-continues-{release}-{}.log",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&reports);
        // No workspace list comes first: each request learns what the process running now
        // advertises before it is built, so the first open after a start says it too.
        let core = reporting(release, &reports);
        let refused = core.open("wsp_1", None, Vec::new()).await.unwrap_err();
        assert_eq!(refused.core_code.as_deref(), Some("workspace_not_found"));
        let Value::Object(joining) = json!({"workspaceId": "wsp_1", "agentId": "agt_arin"}) else {
            unreachable!()
        };
        core.command("room.join", joining).await.unwrap();
        // An argument the caller passed reaches a core that does not read it as little.
        let mut claimed = Map::new();
        claimed.insert("workspaceId".to_owned(), json!("wsp_1"));
        claimed.insert("agentId".to_owned(), json!("agt_arin"));
        claimed.insert("carriesContinues".to_owned(), json!(true));
        core.command("room.join", claimed).await.unwrap();

        let expected = if carries { json!(true) } else { Value::Null };
        let opens = collected(&reports, "core.open");
        assert_eq!(opens.len(), 1, "{release}");
        assert_eq!(opens[0]["workspaceId"], "wsp_1", "{release}");
        assert_eq!(opens[0]["carriesContinues"], expected, "{release}");
        let joins = collected(&reports, "room.join");
        assert_eq!(joins.len(), 2, "{release}");
        for join in &joins {
            assert_eq!(join["arguments"]["agentId"], "agt_arin", "{release}");
            assert_eq!(join["arguments"]["carriesContinues"], expected, "{release}");
        }
        let _ = std::fs::remove_file(&reports);
    }
}

#[tokio::test]
async fn names_the_sessions_other_hosts_claim_only_to_a_core_that_lists_session_claimed() {
    for (release, names) in [("continuing", false), ("claiming", true)] {
        let reports = std::env::temp_dir().join(format!(
            "lervo-claimed-sessions-{release}-{}.log",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&reports);
        let core = reporting(release, &reports);
        let digest = "0f".repeat(32);
        core.open("wsp_1", None, vec![digest.clone()])
            .await
            .unwrap_err();
        let Value::Object(joining) = json!({
            "workspaceId": "wsp_1",
            "agentId": "agt_arin",
            "claimedSessionDigests": [digest],
        }) else {
            unreachable!()
        };
        core.command("room.join", joining).await.unwrap();

        let expected = if names { json!([digest]) } else { Value::Null };
        let opens = collected(&reports, "core.open");
        assert_eq!(opens.len(), 1, "{release}");
        assert_eq!(opens[0]["claimedSessionDigests"], expected, "{release}");
        let joins = collected(&reports, "room.join");
        assert_eq!(joins.len(), 1, "{release}");
        assert_eq!(
            joins[0]["arguments"]["claimedSessionDigests"], expected,
            "{release}"
        );
        let _ = std::fs::remove_file(&reports);
    }
}

/// A decoder that heard it stays so over the program that replaces the session host, where the
/// session's file may already name the settings of its next start.
#[tokio::test]
async fn hears_of_outdated_settings_only_from_a_core_that_lists_session_renews() {
    for (release, renews) in [("claiming", false), ("renewing", true)] {
        let reports =
            std::env::temp_dir().join(format!("lervo-renews-{release}-{}.log", std::process::id()));
        let _ = std::fs::remove_file(&reports);
        let core = reporting(release, &reports);
        let Value::Object(joining) = json!({"renewsSessionId": "ses_arin"}) else {
            unreachable!()
        };
        let joined = core.command("room.join", joining).await.unwrap();
        let mut decoder = core.decoder(&joined.launch.unwrap());
        assert!(
            !decoder.settings_outdated(),
            "{release}: nobody said so yet"
        );
        decoder.output(b"finish\n").await;
        assert_eq!(decoder.settings_outdated(), renews, "{release}");
        let carried = decoder.carry().unwrap();
        let next = reporting("claiming", &reports).carried_decoder(carried);
        assert_eq!(next.unwrap().settings_outdated(), renews, "{release}");

        let expected = if renews { json!(true) } else { Value::Null };
        let opens = collected(&reports, "decoder.open");
        assert_eq!(opens[0]["renews"], expected, "{release}");
        let joins = collected(&reports, "room.join");
        let named = if renews {
            json!("ses_arin")
        } else {
            Value::Null
        };
        assert_eq!(joins[0]["arguments"]["renewsSessionId"], named, "{release}");
        let _ = std::fs::remove_file(&reports);
    }
}
