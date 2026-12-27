//! Console policy shared with the desktop host. Does not apply to user terminals.
use std::{ffi::OsStr, process::Command};

pub fn command(program: impl AsRef<OsStr>) -> Command {
    let child = Command::new(program);
    #[cfg(windows)]
    let child = {
        let mut child = child;
        configure(&mut child, 0);
        child
    };
    child
}

/// Setting creation flags replaces the previous flags, including CREATE_NO_WINDOW.
#[cfg(windows)]
pub fn configure(command: &mut Command, flags: u32) {
    use std::os::windows::process::CommandExt;
    command.creation_flags(0x0800_0000 | flags);
}
