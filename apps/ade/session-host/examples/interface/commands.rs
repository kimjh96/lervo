//! The Lervo core's commands that the scripted core knows, each named once: the core matches on
//! these names, advertises them, and its tests send them.

pub const LIST_WORKSPACES: &str = "workspace.list";
pub const START_WORKSPACE: &str = "workspace.start";
pub const RENAME_WORKSPACE: &str = "workspace.rename";
pub const RETIRE_WORKSPACE: &str = "workspace.retire";
pub const READ_LEFT_FOLDERS: &str = "workspace.left";
pub const LIST_REPOSITORIES: &str = "repository.list";
pub const READ_PROJECTS_LOCATION: &str = "projects.location";
pub const ADD_PROJECT: &str = "project.add";
pub const RENAME_PROJECT: &str = "project.rename";
pub const UNDO_PROJECT_HOOKS: &str = "project.hooks.undo";
pub const LIST_AGENTS: &str = "agents.list";
pub const HIRE_AGENT: &str = "agent.hire";
pub const RENAME_AGENT: &str = "agent.rename";
pub const SET_AGENT_STATUS: &str = "agent.status";
pub const ROUTE_ROOM: &str = "room.route";
pub const JOIN_ROOM: &str = "room.join";
pub const READ_ATTENTION: &str = "attention.read";
pub const INTERRUPT_DECODER: &str = "decoder.interrupt";
pub const TAKE_IMAGES: &str = "decoder.images";
