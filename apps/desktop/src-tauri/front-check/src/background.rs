//! Console policy shared with the desktop host. Does not apply to user terminals.
use std::{ffi::OsStr, process::Command};

pub fn command(program: impl AsRef<OsStr>) -> Command {
    #[cfg(target_os = "macos")]
    let child = Command::new(in_path(program.as_ref()));
    #[cfg(not(target_os = "macos"))]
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

/// The full path of a tool Desk starts all the time. With a bare name macOS makes a new process for every folder of
/// PATH where the tool is not, and checks each of them.
#[cfg(target_os = "macos")]
fn in_path(program: &OsStr) -> std::ffi::OsString {
    let often = ["git", "ps", "lsof"].iter().any(|name| program == *name);
    often
        .then(|| std::env::var_os("PATH"))
        .flatten()
        .and_then(|path| {
            use std::os::unix::fs::PermissionsExt;
            std::env::split_paths(&path)
                .filter(|dir| dir.is_absolute())
                .map(|dir| dir.join(program))
                .find(|file| file.metadata().is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0))
        })
        .map_or_else(|| program.to_os_string(), Into::into)
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    #[test]
    fn a_tool_started_often_goes_by_its_full_path() {
        assert!(std::path::Path::new(super::command("ps").get_program()).is_absolute());
        assert_eq!(super::command("my-own-tool").get_program(), "my-own-tool");
        assert_eq!(super::command("/bin/sh").get_program(), "/bin/sh");
    }
}
