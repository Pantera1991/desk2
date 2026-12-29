//! How busy the graphics card is and which programs keep it busy. macOS only, from the registry of IOKit, which any
//! user may read; elsewhere None, and the panel says that it does not know. What the other systems offer:
//! docs/badania/karta-graficzna.md.

use std::collections::HashMap;

/// The time of the graphics card used by each process so far, in nanoseconds.
pub type Times = HashMap<u32, u64>;

/// "pid 179, WindowServer"
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn pid_of(creator: &str) -> Option<u32> {
    creator.strip_prefix("pid ")?.split(',').next()?.trim().parse().ok()
}

/// The share of the card between two readings, in %. A program that closed one of its windows on the card has used
/// less than before: that counts as nothing.
pub fn share(before: &Times, after: &Times, pid: u32, secs: f32) -> f32 {
    let used = before.get(&pid).zip(after.get(&pid)).map_or(0, |(a, b)| b.saturating_sub(*a));
    if secs > 0.0 { (used as f32 / 1e9 / secs * 100.0).min(100.0) } else { 0.0 }
}

pub use os::{busy, times};

#[cfg(target_os = "macos")]
mod os {
    use super::Times;
    use std::ffi::{CStr, c_char, c_void};

    type CFRef = *const c_void;
    const UTF8: u32 = 0x0800_0100;
    /// kCFNumberSInt64Type
    const INT64: isize = 4;

    #[link(name = "IOKit", kind = "framework")]
    unsafe extern "C" {
        fn IOServiceMatching(name: *const c_char) -> CFRef;
        fn IOServiceGetMatchingServices(port: u32, matching: CFRef, found: *mut u32) -> i32;
        fn IOIteratorNext(iterator: u32) -> u32;
        fn IOObjectRelease(object: u32) -> i32;
        fn IORegistryEntryGetChildIterator(entry: u32, plane: *const c_char, found: *mut u32) -> i32;
        fn IORegistryEntryCreateCFProperty(entry: u32, key: CFRef, allocator: CFRef, options: u32) -> CFRef;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        fn CFStringCreateWithCString(allocator: CFRef, s: *const c_char, encoding: u32) -> CFRef;
        fn CFStringGetCString(s: CFRef, buf: *mut c_char, size: isize, encoding: u32) -> u8;
        fn CFDictionaryGetValue(dict: CFRef, key: CFRef) -> CFRef;
        fn CFNumberGetValue(number: CFRef, kind: isize, value: *mut c_void) -> u8;
        fn CFArrayGetCount(array: CFRef) -> isize;
        fn CFArrayGetValueAtIndex(array: CFRef, i: isize) -> CFRef;
        fn CFGetTypeID(x: CFRef) -> usize;
        fn CFStringGetTypeID() -> usize;
        fn CFDictionaryGetTypeID() -> usize;
        fn CFNumberGetTypeID() -> usize;
        fn CFArrayGetTypeID() -> usize;
        fn CFRelease(x: CFRef);
    }

    /// Something of CoreFoundation that is ours to release.
    struct Owned(CFRef);
    impl Drop for Owned {
        fn drop(&mut self) {
            // SAFETY: made by a function that hands it over, never null (`Owned::new`).
            unsafe { CFRelease(self.0) }
        }
    }
    impl Owned {
        fn new(x: CFRef) -> Option<Self> {
            (!x.is_null()).then_some(Self(x))
        }
    }

    /// A service or an iterator of IOKit.
    struct Io(u32);
    impl Drop for Io {
        fn drop(&mut self) {
            // SAFETY: handed over by IOKit, never 0 (`Io::new`).
            unsafe { IOObjectRelease(self.0) };
        }
    }
    impl Io {
        fn new(object: u32) -> Option<Self> {
            (object != 0).then_some(Self(object))
        }

        fn next(&self) -> Option<Self> {
            // SAFETY: self is an iterator wherever this is called.
            Self::new(unsafe { IOIteratorNext(self.0) })
        }

        fn children(&self) -> Option<Self> {
            let mut found = 0;
            // SAFETY: a live entry, a C string and a place for the answer.
            let ok = unsafe { IORegistryEntryGetChildIterator(self.0, c"IOService".as_ptr(), &mut found) } == 0;
            Self::new(found).filter(|_| ok)
        }

        fn property(&self, name: &CStr) -> Option<Owned> {
            let key = key(name)?;
            // SAFETY: a live entry and a live key; the answer is ours.
            Owned::new(unsafe { IORegistryEntryCreateCFProperty(self.0, key.0, std::ptr::null(), 0) })
        }
    }

    fn key(name: &CStr) -> Option<Owned> {
        // SAFETY: a C string.
        Owned::new(unsafe { CFStringCreateWithCString(std::ptr::null(), name.as_ptr(), UTF8) })
    }

    /// A number in a dictionary.
    fn number(dict: CFRef, name: &CStr) -> Option<i64> {
        let key = key(name)?;
        // SAFETY: every type is asked before it is used as such; what a dictionary gives stays its own.
        unsafe {
            if dict.is_null() || CFGetTypeID(dict) != CFDictionaryGetTypeID() {
                return None;
            }
            let value = CFDictionaryGetValue(dict, key.0);
            if value.is_null() || CFGetTypeID(value) != CFNumberGetTypeID() {
                return None;
            }
            let mut n = 0i64;
            (CFNumberGetValue(value, INT64, (&raw mut n).cast()) != 0).then_some(n)
        }
    }

    fn text(x: &Owned) -> Option<String> {
        let mut buf = [0 as c_char; 256];
        // SAFETY: a string, checked, and a buffer with its size; on success it ends with a zero.
        unsafe {
            (CFGetTypeID(x.0) == CFStringGetTypeID() && CFStringGetCString(x.0, buf.as_mut_ptr(), buf.len() as isize, UTF8) != 0)
                .then(|| CStr::from_ptr(buf.as_ptr()).to_string_lossy().into_owned())
        }
    }

    fn cards() -> Vec<Io> {
        let mut found = 0;
        // SAFETY: the matching dictionary is taken over by the call, also when it fails.
        let ok = unsafe { IOServiceGetMatchingServices(0, IOServiceMatching(c"IOAccelerator".as_ptr()), &mut found) } == 0;
        let Some(all) = Io::new(found).filter(|_| ok) else { return vec![] };
        std::iter::from_fn(|| all.next()).collect()
    }

    /// %, of the busiest card.
    pub fn busy() -> Option<f32> {
        let of = |card: &Io| number(card.property(c"PerformanceStatistics")?.0, c"Device Utilization %");
        cards().iter().filter_map(of).max().map(|n| n.clamp(0, 100) as f32)
    }

    /// None: this Mac does not say (an Intel Mac).
    pub fn times() -> Option<Times> {
        let mut all = Times::new();
        for card in cards() {
            let Some(clients) = card.children() else { continue };
            while let Some(client) = clients.next() {
                let Some(pid) = client.property(c"IOUserClientCreator").and_then(|c| super::pid_of(&text(&c)?)) else { continue };
                let Some(queues) = client.property(c"AppUsage") else { continue };
                // SAFETY: an array, checked, read inside its bounds; `number` checks what stands in it.
                let used: i64 = unsafe {
                    if CFGetTypeID(queues.0) != CFArrayGetTypeID() {
                        continue;
                    }
                    (0..CFArrayGetCount(queues.0)).filter_map(|i| number(CFArrayGetValueAtIndex(queues.0, i), c"accumulatedGPUTime")).sum()
                };
                // A program has several clients.
                *all.entry(pid).or_default() += used.max(0) as u64;
            }
        }
        (!all.is_empty()).then_some(all)
    }
}

#[cfg(not(target_os = "macos"))]
mod os {
    pub fn busy() -> Option<f32> {
        None
    }
    pub fn times() -> Option<super::Times> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shares_the_time_of_the_card() {
        assert_eq!(pid_of("pid 179, WindowServer"), Some(179));
        assert_eq!(pid_of("WindowServer"), None);
        let before = Times::from([(1, 1_000_000_000), (2, 5_000_000_000)]);
        let after = Times::from([(1, 2_000_000_000), (2, 4_000_000_000), (3, 9_000_000_000)]);
        assert_eq!(share(&before, &after, 1, 4.0), 25.0);
        assert_eq!(share(&before, &after, 2, 4.0), 0.0, "it closed a window");
        assert_eq!(share(&before, &after, 3, 4.0), 0.0, "seen only once");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn reads_this_mac() {
        // A virtual Mac may have no card that says how busy it is.
        assert!(busy().is_none_or(|n| (0.0..=100.0).contains(&n)));
        let _ = times();
    }
}
