//! What the looks at a provider found, as one program leaves it to the next. The process table no
//! longer says it: a program that outlived its command may have no other tie to the provider.

use std::collections::{BTreeMap, BTreeSet};
use std::time::Instant;

use serde::{Deserialize, Serialize};

use super::commands::Commands;
use super::leftovers::{Told, Why};
use super::{Family, Root};

/// Programs by their numbers, each with its start time.
type Programs = BTreeMap<u32, String>;

/// The name of a program that was told, and why it was.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
struct Reason {
    name: String,
    why: Why,
}

/// What the looks found of a provider that runs on.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CarriedFamily {
    seen: Programs,
    /// Told that their command ended. How long each has had to end starts anew.
    told: Programs,
    /// What is reported of those told once they end. A program from before 2026-12-25 leaves none.
    #[serde(default)]
    reasons: BTreeMap<u32, Reason>,
    stays: Programs,
    /// Held back while a child of the provider runs, and reported.
    #[serde(rename = "unsure")]
    held: Programs,
    commands: Commands,
}

impl Family {
    /// What is known for the next program; none when no look could read the processes.
    #[must_use]
    pub fn carry(&self) -> Option<CarriedFamily> {
        let reason = |told: &Told| Reason {
            name: told.name.clone(),
            why: told.why,
        };
        let told = || self.told.iter();
        (!self.blind).then(|| CarriedFamily {
            seen: self.seen.clone(),
            told: told()
                .map(|(pid, told)| (*pid, told.started.clone()))
                .collect(),
            reasons: told().map(|(pid, told)| (*pid, reason(told))).collect(),
            stays: self.stays.clone(),
            held: self.held.clone(),
            commands: self.commands.clone(),
        })
    }

    /// The provider `root` with what the last program knew of it, before a look.
    #[must_use]
    pub fn carried(root: &Root, carried: CarriedFamily) -> Self {
        let now = Instant::now();
        let mut members: BTreeSet<u32> = carried.seen.keys().copied().collect();
        members.insert(root.pid);
        let mut reasons = carried.reasons;
        let told = carried.told.into_iter().map(|(pid, started)| {
            let Reason { name, why } = reasons.remove(&pid).unwrap_or_default();
            let at = now;
            (
                pid,
                Told {
                    started,
                    at,
                    name,
                    why,
                },
            )
        });
        let told = told.collect();
        Self {
            seen: carried.seen,
            members,
            told,
            stays: carried.stays,
            held: carried.held,
            commands: carried.commands,
            ..Self::unseen(root)
        }
    }
}
