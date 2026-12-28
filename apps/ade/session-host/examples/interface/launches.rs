//! How the scripted core starts its providers, which are this example itself (`providers`).

use lervo_session_core::ports::{ConversationMode, Failure, FailureCode, Launch};

/// The program that echoes what is typed into a CLI conversation, which every Mac has.
const ECHOES_TYPING: &str = "/bin/cat";

/// What a scripted session runs.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Runs {
    /// A CLI conversation, which echoes what is typed.
    Terminal,
    /// The provider that streams after each reply.
    Emit,
    /// The provider that answers each reply with the reply itself.
    Echo,
}

impl Runs {
    fn program(self) -> Result<(String, Vec<String>), Failure> {
        let argument = match self {
            Self::Terminal => return Ok((ECHOES_TYPING.to_owned(), Vec::new())),
            Self::Emit => "emit",
            Self::Echo => "echo",
        };
        let program = std::env::current_exe()
            .map_err(|_| Failure::new(FailureCode::ApplicationFailed))?
            .display()
            .to_string();
        Ok((program, vec![argument.to_owned()]))
    }
}

/// The launch of `session` in `workspace`, which writes `first` to its provider once it runs.
pub fn launch(
    session: String,
    workspace: &str,
    runs: Runs,
    first: Option<String>,
) -> Result<Launch, Failure> {
    let (program, arguments) = runs.program()?;
    Ok(Launch {
        session_id: session,
        workspace_id: workspace.to_owned(),
        mode: match runs {
            Runs::Terminal => ConversationMode::Cli,
            Runs::Emit | Runs::Echo => ConversationMode::Native,
        },
        program,
        arguments,
        environment: Vec::new(),
        working_directory: std::env::temp_dir(),
        provider: "claude".to_owned(),
        initial_input: first,
        initial_images: Vec::new(),
        environment_remove: Vec::new(),
        transcript: false,
        continues: None,
    })
}
