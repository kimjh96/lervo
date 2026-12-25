//! Command-line arguments of `lervo-session-host`.

use std::path::PathBuf;

use crate::login_path::LoginPath;
use crate::serve::Begin;

/// What the command line asks for.
#[derive(Debug, PartialEq, Eq)]
pub enum Command {
    Version,
    /// `--hand-over-format`: which hand-over between two programs this one reads.
    HandOverFormat,
    Serve {
        state_dir: Option<PathBuf>,
        /// The `lervo` executable that runs the resident process; `lervo` on `PATH` by default.
        lervo: Option<String>,
        /// `--without-login-path`: the shell could not give it the login shell's `PATH`.
        login_path: LoginPath,
        /// `--taking-over`: the last program of this same process left its sessions.
        begin: Begin,
    },
    Usage,
}

/// Only a session host passes this, to the one it becomes.
const TAKING_OVER: &str = "--taking-over";

/// The arguments of the program that takes over inside this process.
pub fn in_place(arguments: &[String]) -> Vec<String> {
    let mut arguments = anew(arguments);
    arguments.push(TAKING_OVER.to_owned());
    arguments
}

/// The arguments of a session host started in a process of its own.
pub fn anew(arguments: &[String]) -> Vec<String> {
    let kept = arguments.iter().filter(|argument| *argument != TAKING_OVER);
    kept.cloned().collect()
}

pub fn parse(arguments: &[String]) -> Command {
    match arguments {
        [flag] if flag == "--version" => Command::Version,
        [flag] if flag == "--hand-over-format" => Command::HandOverFormat,
        [serve, options @ ..] if serve == "serve" => serve_options(options),
        _ => Command::Usage,
    }
}

fn serve_options(options: &[String]) -> Command {
    read_serve(options).unwrap_or(Command::Usage)
}

fn read_serve(options: &[String]) -> Option<Command> {
    let (mut state_dir, mut lervo, mut login_path) = (None, None, LoginPath::Given);
    let mut begin = Begin::Anew;
    let mut rest = options.iter();
    while let Some(flag) = rest.next() {
        match flag.as_str() {
            "--state-dir" if state_dir.is_none() => state_dir = Some(PathBuf::from(rest.next()?)),
            "--lervo" if lervo.is_none() => lervo = Some(rest.next()?.clone()),
            "--without-login-path" if login_path == LoginPath::Given => {
                login_path = LoginPath::Missing;
            }
            TAKING_OVER if begin == Begin::Anew => begin = Begin::InPlace,
            _ => return None,
        }
    }
    Some(Command::Serve {
        state_dir,
        lervo,
        login_path,
        begin,
    })
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::{Command, anew, in_place, parse};
    use crate::login_path::LoginPath;
    use crate::serve::Begin;

    fn arguments(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| (*value).to_owned()).collect()
    }

    #[test]
    fn reads_each_command() {
        assert_eq!(parse(&arguments(&["--version"])), Command::Version);
        assert_eq!(
            parse(&arguments(&["serve"])),
            Command::Serve {
                state_dir: None,
                lervo: None,
                login_path: LoginPath::Given,
                begin: Begin::Anew
            }
        );
        assert_eq!(
            parse(&arguments(&[
                "serve",
                "--lervo",
                "/opt/lervo",
                "--state-dir",
                "/tmp/host"
            ])),
            Command::Serve {
                state_dir: Some(PathBuf::from("/tmp/host")),
                lervo: Some("/opt/lervo".to_owned()),
                login_path: LoginPath::Given,
                begin: Begin::Anew
            }
        );
        assert_eq!(
            parse(&arguments(&[
                "serve",
                "--without-login-path",
                "--state-dir",
                "/tmp/host"
            ])),
            Command::Serve {
                state_dir: Some(PathBuf::from("/tmp/host")),
                lervo: None,
                login_path: LoginPath::Missing,
                begin: Begin::Anew
            }
        );
    }

    #[test]
    fn a_program_that_takes_over_gets_the_same_arguments_and_the_flag_once() {
        let given = arguments(&["serve", "--state-dir", "/tmp/host"]);
        let first = in_place(&given);
        let Command::Serve {
            state_dir, begin, ..
        } = parse(&first)
        else {
            panic!("{first:?}");
        };
        assert_eq!(state_dir, Some(PathBuf::from("/tmp/host")));
        assert_eq!(begin, Begin::InPlace);
        assert_eq!(in_place(&first), first);
        assert_eq!(anew(&first), given);
    }

    #[test]
    fn rejects_anything_else() {
        for values in [
            &[][..],
            &["serve", "--state-dir"],
            &["serve", "--lervo", "a", "--lervo", "b"],
            &["serve", "--without-login-path", "--without-login-path"],
            &["serve", "--without-login-path", "yes"],
            &["--version", "extra"],
            &["run"],
        ] {
            assert_eq!(parse(&arguments(values)), Command::Usage, "{values:?}");
        }
    }
}
