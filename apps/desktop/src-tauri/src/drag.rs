//! Files dropped on the window or pasted into it, by path.
//!
//! Native Finder drops now carry paths directly. Keep the pasteboard reader
//! for DOM fallback and copied files, whose paths WebKit hides.

/// Paths of the files in the last drag; empty when there were none (or off macOS).
pub fn paths() -> Vec<String> {
    #[cfg(target_os = "macos")]
    {
        mac::paths(mac::dragged())
    }
    #[cfg(not(target_os = "macos"))]
    {
        Vec::new()
    }
}

/// Paths of the copied files; empty when something else is on the clipboard (or off macOS).
pub fn copied() -> Vec<String> {
    #[cfg(target_os = "macos")]
    {
        mac::paths(objc2_app_kit::NSPasteboard::generalPasteboard())
    }
    #[cfg(not(target_os = "macos"))]
    {
        Vec::new()
    }
}

/// One line per file drag in `file-drop.log`: when a drop does nothing, it tells whether the system
/// gave it to Desk at all (no line) or the page had no place for it. Never the names of the files.
pub fn note(dir: &std::path::Path, event: &tauri::DragDropEvent) {
    use std::io::Write;
    let what = match event {
        tauri::DragDropEvent::Enter { paths, .. } => format!("over Desk, files: {}", paths.len()),
        tauri::DragDropEvent::Drop { paths, position } => {
            format!("dropped at {:.0},{:.0}, files: {}", position.x, position.y, paths.len())
        }
        _ => return,
    };
    let file = dir.join("file-drop.log");
    let long = std::fs::metadata(&file).is_ok_and(|m| m.len() > 64 * 1024);
    let log = std::fs::OpenOptions::new().create(true).write(true).append(!long).truncate(long).open(file);
    if let Ok(mut log) = log {
        let _ = writeln!(log, "{} {what}", chrono::Local::now().format("%Y-%m-%d %H:%M:%S"));
    }
}

#[cfg(test)]
#[test]
fn a_drop_is_noted_without_the_names_of_the_files() {
    let dir = tempfile::tempdir().unwrap();
    let paths = vec![std::path::PathBuf::from("/tmp/umowa.pdf")];
    let position = tauri::PhysicalPosition::new(12.0, 34.0);
    note(dir.path(), &tauri::DragDropEvent::Enter { paths: paths.clone(), position });
    note(dir.path(), &tauri::DragDropEvent::Over { position });
    note(dir.path(), &tauri::DragDropEvent::Drop { paths, position });
    let log = std::fs::read_to_string(dir.path().join("file-drop.log")).unwrap();
    assert_eq!(log.lines().count(), 2, "{log}");
    assert!(log.contains("dropped at 12,34, files: 1") && !log.contains("umowa"), "{log}");
}

#[cfg(target_os = "macos")]
mod mac {
    use objc2::{ClassType, rc::Retained};
    use objc2_app_kit::{NSPasteboard, NSPasteboardNameDrag};
    use objc2_foundation::{NSArray, NSURL};

    pub fn dragged() -> Retained<NSPasteboard> {
        NSPasteboard::pasteboardWithName(unsafe { NSPasteboardNameDrag })
    }

    pub fn paths(pb: Retained<NSPasteboard>) -> Vec<String> {
        let classes = NSArray::from_slice(&[NSURL::class()]);
        // SAFETY: an array of classes and no options is what the method takes.
        let Some(items) = (unsafe { pb.readObjectsForClasses_options(&classes, None) }) else {
            return Vec::new();
        };
        items
            .iter()
            .filter_map(|item| {
                let url = item.downcast_ref::<NSURL>().filter(|u| u.isFileURL())?;
                // A file reference (file:///.file/id=...) becomes a path here. The system splits "ż" into
                // a letter and a mark; the page and the agents compare names with the usual "ż".
                let path = url.filePathURL()?.path()?;
                Some(path.precomposedStringWithCanonicalMapping().to_string())
            })
            .collect()
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use objc2::runtime::ProtocolObject;
        use objc2_foundation::NSString;

        #[test]
        fn reads_files_but_not_text_or_web_addresses() {
            let pb = NSPasteboard::pasteboardWithUniqueName();
            pb.clearContents();
            pb.writeObjects(&NSArray::from_retained_slice(&[ProtocolObject::from_retained(NSString::from_str("tekst"))]));
            assert!(paths(pb.clone()).is_empty());

            let file = tempfile::Builder::new().prefix("umowa żółta ").suffix(".pdf").tempfile().unwrap();
            let path = file.path().canonicalize().unwrap().to_string_lossy().into_owned();
            pb.clearContents();
            pb.writeObjects(&NSArray::from_retained_slice(&[
                ProtocolObject::from_retained(NSURL::fileURLWithPath(&NSString::from_str(&path))),
                ProtocolObject::from_retained(NSURL::URLWithString(&NSString::from_str("https://example.com/a.png")).unwrap()),
            ]));
            assert_eq!(paths(pb.clone()), [path]);
            // SAFETY: takes no arguments and returns nothing; the test's own pasteboard is not used again.
            let _: () = unsafe { objc2::msg_send![&*pb, releaseGlobally] };
        }
    }
}
