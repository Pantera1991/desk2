//! Shared by the tests that open a real window.

/// Whether a test may open its window. macOS hands the keyboard to a new app for a moment, however quietly it starts,
/// so on the Mac of a person who writes something these tests run only when asked for. CI asks for them.
pub fn allowed(test: &str) -> bool {
    let asked = std::env::var_os("DESK_WINDOW_TESTS").is_some_and(|value| value == "1");
    if !asked {
        println!("{test}: skipped, it opens a real window that takes the keyboard. DESK_WINDOW_TESTS=1 runs it, as CI does.");
    }
    asked
}
