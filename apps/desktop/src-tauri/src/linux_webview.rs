//! Positions embedded child webviews (Browser, Preview, File panel preview) inside
//! a `GtkOverlay` on Linux.
//!
//! Tauri 2's `Window::add_child` packs Linux child webviews into `default_vbox()`
//! (a vertical `GtkBox`) with `is_in_fixed_parent = false`, which stacks the child
//! below Desk's UI (splitting the window in half) or lets it cover the window while
//! ignoring `Webview::set_bounds`. Moving the main webview into a `GtkOverlay` and
//! attaching child webviews as overlay children positioned via `get-child-position`
//! gives exact logical coordinates and clipping on both Wayland and X11.

use crate::preview::Bounds;

/// Converts logical `Bounds` to a GTK allocation `(x, y, width, height)`.
/// Width and height are clamped to at least 1 px so GTK never receives a
/// zero or negative allocation.
pub fn bounds_to_rect(bounds: Bounds) -> (i32, i32, i32, i32) {
    let finite = |v: f64, fallback: f64| if v.is_finite() { v } else { fallback };
    let x = finite(bounds.x, 0.0).round().clamp(-32_000.0, 32_000.0) as i32;
    let y = finite(bounds.y, 0.0).round().clamp(-32_000.0, 32_000.0) as i32;
    let width = finite(bounds.width, 1.0).round().clamp(1.0, 32_000.0) as i32;
    let height = finite(bounds.height, 1.0).round().clamp(1.0, 32_000.0) as i32;
    (x, y, width, height)
}

#[cfg(target_os = "linux")]
mod gtk_impl {
    use super::bounds_to_rect;
    use crate::preview::Bounds;
    use gtk::prelude::*;
    use std::collections::HashMap;
    use std::sync::{LazyLock, Mutex};

    static BOUNDS: LazyLock<Mutex<HashMap<usize, gtk::Rectangle>>> = LazyLock::new(Default::default);

    fn widget_key(widget: &gtk::Widget) -> usize {
        widget.as_ptr() as usize
    }

    pub(super) fn ensure_overlay(
        vbox: &gtk::Box,
        exclude_child: Option<&gtk::Widget>,
    ) -> Option<gtk::Overlay> {
        for child in vbox.children() {
            if let Ok(overlay) = child.downcast::<gtk::Overlay>() {
                return Some(overlay);
            }
        }
        let exclude_key = exclude_child.map(widget_key);
        let main_child = vbox.children().into_iter().find(|child| {
            exclude_key != Some(widget_key(child)) && child.type_().name() != "GtkMenuBar"
        })?;
        let overlay = gtk::Overlay::new();
        overlay.connect_get_child_position(|_overlay, widget| {
            BOUNDS
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .get(&widget_key(widget))
                .copied()
        });
        vbox.remove(&main_child);
        overlay.add(&main_child);
        vbox.pack_start(&overlay, true, true, 0);
        main_child.show();
        overlay.show();
        Some(overlay)
    }

    pub(super) fn reparent_into_overlay(
        vbox: &gtk::Box,
        child: &gtk::Widget,
    ) -> Option<gtk::Overlay> {
        if let Some(parent) = child.parent()
            && let Ok(overlay) = parent.downcast::<gtk::Overlay>()
        {
            return Some(overlay);
        }
        let overlay = ensure_overlay(vbox, Some(child))?;
        if let Some(parent) = child
            .parent()
            .and_then(|p| p.downcast::<gtk::Container>().ok())
        {
            parent.remove(child);
        }
        // Fill the exact allocation returned by `get-child-position`; Align::Start
        // would shrink the child down to its minimum/natural size (1x1).
        child.set_halign(gtk::Align::Fill);
        child.set_valign(gtk::Align::Fill);
        child.set_hexpand(false);
        child.set_vexpand(false);
        overlay.add_overlay(child);
        let key = widget_key(child);
        child.connect_destroy(move |_| {
            BOUNDS.lock().unwrap_or_else(|e| e.into_inner()).remove(&key);
        });
        Some(overlay)
    }

    pub(super) fn place_widget(
        vbox: &gtk::Box,
        child: &gtk::Widget,
        bounds: Bounds,
    ) -> Option<gtk::Overlay> {
        let (x, y, width, height) = bounds_to_rect(bounds);
        BOUNDS
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(widget_key(child), gtk::Rectangle::new(x, y, width, height));
        let overlay = reparent_into_overlay(vbox, child);
        child.show();
        if let Some(ref overlay) = overlay {
            overlay.queue_allocate();
        } else {
            child.queue_resize();
        }
        overlay
    }

    /// Wraps a window's main webview in a `GtkOverlay` before any child webview is added.
    pub fn prepare_window(window: &tauri::Window) {
        let w = window.clone();
        let _ = window.run_on_main_thread(move || {
            if let Ok(vbox) = w.default_vbox() {
                let _ = ensure_overlay(&vbox, None);
            }
        });
    }

    /// Moves a freshly added child webview out of `default_vbox()` into the `GtkOverlay`
    /// and hides it until `show` assigns its coordinates.
    pub fn attach_child(window: &tauri::Window, child: &tauri::Webview) {
        let w = window.clone();
        let _ = child.with_webview(move |platform| {
            let widget: gtk::Widget = platform.inner().upcast();
            if let Ok(vbox) = w.default_vbox() {
                let _ = reparent_into_overlay(&vbox, &widget);
            }
            if !BOUNDS
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .contains_key(&widget_key(&widget))
            {
                widget.hide();
            }
        });
    }

    /// Places and shows a child webview at `bounds` inside its window's `GtkOverlay`.
    pub fn show(view: &tauri::Webview, bounds: Bounds) {
        let window = view.window();
        let _ = view.with_webview(move |platform| {
            let widget: gtk::Widget = platform.inner().upcast();
            if let Ok(vbox) = window.default_vbox() {
                let _ = place_widget(&vbox, &widget, bounds);
            } else {
                widget.show();
            }
        });
    }
}

#[cfg(target_os = "linux")]
pub use gtk_impl::{attach_child, prepare_window, show};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bounds_to_rect_rounds_and_clamps_non_positive_and_non_finite_values() {
        assert_eq!(
            bounds_to_rect(Bounds { x: 240.4, y: 88.6, width: 810.5, height: 640.2 }),
            (240, 89, 811, 640)
        );
        assert_eq!(
            bounds_to_rect(Bounds { x: 20_000.0, y: 0.0, width: 900.0, height: 700.0 }),
            (20_000, 0, 900, 700)
        );
        assert_eq!(
            bounds_to_rect(Bounds { x: f64::NAN, y: f64::INFINITY, width: 0.0, height: -25.0 }),
            (0, 0, 1, 1)
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn gtk_overlay_keeps_main_full_size_and_places_child_at_exact_bounds() {
        use gtk::prelude::*;

        if gtk::init().is_err() {
            // Headless environment without Xvfb/Wayland display.
            return;
        }
        let win = gtk::Window::new(gtk::WindowType::Toplevel);
        win.set_default_size(1200, 800);
        let vbox = gtk::Box::new(gtk::Orientation::Vertical, 0);
        let main_view = gtk::DrawingArea::new();
        let child_view = gtk::DrawingArea::new();
        vbox.pack_start(&main_view, true, true, 0);
        // Simulate Tauri's Window::add_child packing the child into default_vbox().
        vbox.pack_start(&child_view, true, true, 0);
        win.add(&vbox);

        let overlay = gtk_impl::place_widget(
            &vbox,
            child_view.upcast_ref(),
            Bounds { x: 300.0, y: 90.0, width: 700.0, height: 500.0 },
        )
        .expect("overlay should wrap main view");

        win.show_all();
        // Force a layout allocation at 1200x800.
        let alloc = gtk::Allocation::new(0, 0, 1200, 800);
        win.size_allocate(&alloc);
        while gtk::events_pending() {
            gtk::main_iteration();
        }

        // Main view keeps the full window size instead of being split 50/50.
        assert_eq!(main_view.allocated_width(), 1200);
        assert_eq!(main_view.allocated_height(), 800);
        // Child view is an overlay child positioned at exact requested bounds.
        assert_eq!(child_view.parent().and_then(|p| p.downcast::<gtk::Overlay>().ok()), Some(overlay.clone()));
        assert_eq!(child_view.allocated_width(), 700);
        assert_eq!(child_view.allocated_height(), 500);
        assert_eq!(child_view.translate_coordinates(&overlay, 0, 0), Some((300, 90)));

        // Repositioning updates the child without shrinking the main view.
        gtk_impl::place_widget(
            &vbox,
            child_view.upcast_ref(),
            Bounds { x: 600.0, y: 50.0, width: 550.0, height: 700.0 },
        );
        win.size_allocate(&alloc);
        while gtk::events_pending() {
            gtk::main_iteration();
        }
        assert_eq!(main_view.allocated_width(), 1200);
        assert_eq!(main_view.allocated_height(), 800);
        assert_eq!(child_view.allocated_width(), 550);
        assert_eq!(child_view.allocated_height(), 700);
        assert_eq!(child_view.translate_coordinates(&overlay, 0, 0), Some((600, 50)));

        // Parked off-screen bounds do not expand the main window or shrink the main view.
        gtk_impl::place_widget(
            &vbox,
            child_view.upcast_ref(),
            Bounds { x: 20_000.0, y: 0.0, width: 900.0, height: 700.0 },
        );
        win.size_allocate(&alloc);
        while gtk::events_pending() {
            gtk::main_iteration();
        }
        assert_eq!(main_view.allocated_width(), 1200);
        assert_eq!(main_view.allocated_height(), 800);

        win.close();
    }
}
