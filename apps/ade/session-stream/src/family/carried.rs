//! What the looks at a provider found, as one program leaves it to the next. The process table no
//! longer says it: a program that outlived its command may have no other tie to the provider.

use std::collections::{BTreeMap, BTreeSet};
use std::time::Instant;

use serde::{Deserialize, Serialize};

use super::commands::Commands;
use super::{Family, Root};

/// Programs by their numbers, each with its start time.
type Programs = BTreeMap<u32, String>;

/// What the looks found of a provider that runs on.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CarriedFamily {
    seen: Programs,
    /// Told that their command ended. How long each has had to end starts anew.
    told: Programs,
    stays: Programs,
    unsure: Programs,
    commands: Commands,
}

impl Family {
    /// What is known for the next program; none when no look could read the processes.
    #[must_use]
    pub fn carry(&self) -> Option<CarriedFamily> {
        let told = self.told.iter();
        (!self.blind).then(|| CarriedFamily {
            seen: self.seen.clone(),
            told: told
                .map(|(pid, (started, _))| (*pid, started.clone()))
                .collect(),
            stays: self.stays.clone(),
            unsure: self.unsure.clone(),
            commands: self.commands.clone(),
        })
    }

    /// The provider `root` with what the last program knew of it, before a look.
    #[must_use]
    pub fn carried(root: &Root, carried: CarriedFamily) -> Self {
        let now = Instant::now();
        let mut members: BTreeSet<u32> = carried.seen.keys().copied().collect();
        members.insert(root.pid);
        let told = carried.told.into_iter();
        Self {
            seen: carried.seen,
            members,
            told: told.map(|(pid, started)| (pid, (started, now))).collect(),
            stays: carried.stays,
            unsure: carried.unsure,
            commands: carried.commands,
            ..Self::unseen(root)
        }
    }
}
