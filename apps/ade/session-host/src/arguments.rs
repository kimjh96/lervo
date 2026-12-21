//! Command-line arguments of `lervo-session-host`.

use std::path::PathBuf;

use crate::login_path::LoginPath;

/// What the command line asks for.
#[derive(Debug, PartialEq, Eq)]
pub enum Command {
    Version,
    Serve {
        state_dir: Option<PathBuf>,
        /// The `lervo` executable that runs the resident process; `lervo` on `PATH` by default.
        lervo: Option<String>,
        /// `--without-login-path`: the shell could not give it the login shell's `PATH`.
        login_path: LoginPath,
    },
    Usage,
}

pub fn parse(arguments: &[String]) -> Command {
    match arguments {
        [flag] if flag == "--version" => Command::Version,
        [serve, options @ ..] if serve == "serve" => serve_options(options),
        _ => Command::Usage,
    }
}

fn serve_options(options: &[String]) -> Command {
    read_serve(options).unwrap_or(Command::Usage)
}

fn read_serve(options: &[String]) -> Option<Command> {
    let (mut state_dir, mut lervo, mut login_path) = (None, None, LoginPath::Given);
    let mut rest = options.iter();
    while let Some(flag) = rest.next() {
        match flag.as_str() {
            "--state-dir" if state_dir.is_none() => state_dir = Some(PathBuf::from(rest.next()?)),
            "--lervo" if lervo.is_none() => lervo = Some(rest.next()?.clone()),
            "--without-login-path" if login_path == LoginPath::Given => {
                login_path = LoginPath::Missing;
            }
            _ => return None,
        }
    }
    Some(Command::Serve {
        state_dir,
        lervo,
        login_path,
    })
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::{Command, parse};
    use crate::login_path::LoginPath;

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
                login_path: LoginPath::Given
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
                login_path: LoginPath::Given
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
                login_path: LoginPath::Missing
            }
        );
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
