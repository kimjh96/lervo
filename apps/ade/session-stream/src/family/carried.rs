//! What the looks at a provider found, as one program leaves it to the next. The process table no
//! longer says it: a program that outlived its command may have no other tie to the provider.

use std::collections::{BTreeMap, BTreeSet};
use std::time::Instant;

use serde::{Deserialize, Serialize};

use super::commands::Commands;
use super::leftovers::{Told, Why};
use super::table::{Zone, starts};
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

impl CarriedFamily {
    /// What a program from before 2026-12-27 left of `root`, which kept start times in the host's
    /// zone, with starts in UTC. `None` when nobody can tell its processes now. A blocking call.
    #[must_use]
    pub fn from_host_zone(self, root: &Root) -> Option<Self> {
        // In this order: a process that has a carried start in the later table ran in the earlier
        // one too, so the earlier one tells its start and not that of a process before it.
        let in_utc = starts(Zone::Utc)?;
        let in_host_zone = starts(Zone::Host)?;
        self.moved(root, &in_host_zone, &in_utc)
    }

    /// The same programs with the starts `to` has in place of those `from` has. A start that `from`
    /// does not have is of a process that ended, and stays: that a command ended is known by it.
    /// `None` when `root`, which runs, started at another time than `from` says: the starts were
    /// then not read as `from` was, and none of them tells whether its process runs.
    fn moved(mut self, root: &Root, from: &Programs, to: &Programs) -> Option<Self> {
        let read_alike = |started| from.get(&root.pid) == Some(started);
        if !self.seen.get(&root.pid).is_none_or(read_alike) {
            return None;
        }
        let programs = [
            &mut self.seen,
            &mut self.told,
            &mut self.stays,
            &mut self.held,
        ];
        let programs = programs.into_iter().flatten();
        for (pid, started) in programs.chain(self.commands.children_mut()) {
            if from.get(pid) == Some(started)
                && let Some(moved) = to.get(pid)
            {
                started.clone_from(moved);
            }
        }
        Some(self)
    }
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
