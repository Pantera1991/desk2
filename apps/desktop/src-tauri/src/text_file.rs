//! The encodings of text files Desk shows and saves. Windows PowerShell writes `>` in UTF-16 with a mark (W-21).

#[derive(Debug, Clone, Copy, PartialEq)]
enum Utf16 {
    Le,
    Be,
}

/// The mark at the beginning. The one of UTF-32 LE begins the same way.
fn mark(bytes: &[u8]) -> Option<Utf16> {
    match bytes {
        [0xff, 0xfe, 0, 0, ..] => None,
        [0xff, 0xfe, ..] => Some(Utf16::Le),
        [0xfe, 0xff, ..] => Some(Utf16::Be),
        _ => None,
    }
}

fn units(bytes: &[u8], order: Utf16) -> impl Iterator<Item = u16> {
    bytes[2..].chunks_exact(2).map(move |two| match order {
        Utf16::Le => u16::from_le_bytes([two[0], two[1]]),
        Utf16::Be => u16::from_be_bytes([two[0], two[1]]),
    })
}

/// Whether a file that begins with `head` is a text and not a binary.
pub fn is_text(head: &[u8]) -> bool {
    match mark(head) {
        Some(order) => !units(head, order).any(|unit| unit == 0),
        None => !head.contains(&0),
    }
}

/// The whole text, or None when it cannot be read without a loss, so it must not be saved either.
pub fn decode(bytes: &[u8]) -> Option<String> {
    match mark(bytes) {
        Some(_) if !bytes.len().is_multiple_of(2) => None,
        Some(order) => char::decode_utf16(units(bytes, order)).collect::<Result<_, _>>().ok(),
        None => std::str::from_utf8(bytes).ok().map(str::to_string),
    }
}

/// For looking only: what cannot be read becomes a mark in the text.
pub fn decode_lossy(bytes: &[u8]) -> String {
    match mark(bytes) {
        Some(order) => char::decode_utf16(units(bytes, order)).map(|c| c.unwrap_or(char::REPLACEMENT_CHARACTER)).collect(),
        None => String::from_utf8_lossy(bytes).into_owned(),
    }
}

/// The lines of a text, each with its own end: CRLF, LF, a lone CR, or none for the last one.
fn lines(text: &str) -> Vec<(&str, &str)> {
    let mut found = Vec::new();
    let mut rest = text;
    while let Some(at) = rest.find(['\r', '\n']) {
        let end = at + if rest[at..].starts_with("\r\n") { 2 } else { 1 };
        found.push((&rest[..at], &rest[at..end]));
        rest = &rest[end..];
    }
    found.push((rest, ""));
    found
}

/// Whether two texts differ at most in the ends of their lines, which an editor does not keep.
pub fn same(a: &str, b: &str) -> bool {
    a == b || lines(a).iter().map(|line| line.0).eq(lines(b).iter().map(|line| line.0))
}

/// The most work spent on finding which lines of a file with mixed ends are the same.
const MOST_PAIRS: usize = 4_000_000;

/// `text` with the line ends of `before`. A field of a web page knows only LF, so a text from the editor comes back
/// without the CR, and every line of the file would change (W-24). In a file with mixed ends each line that stays
/// keeps its own, also when it was changed, and a new one gets the end of the line above it.
fn end_like(before: &str, text: &str) -> String {
    if !before.contains('\r') {
        return text.to_string();
    }
    let (old, new) = (lines(before), lines(text));
    let first = old[0].1;
    if old[..old.len() - 1].iter().all(|line| line.1 == first) {
        return new.iter().enumerate().flat_map(|(i, line)| [line.0, if i + 1 < new.len() { first } else { "" }]).collect();
    }
    let same = |(a, b): &(&(&str, &str), &(&str, &str))| a.0 == b.0;
    let head = old.iter().zip(&new).take_while(same).count();
    let tail = old[head..].iter().rev().zip(new[head..].iter().rev()).take_while(same).count();
    let (o, n) = (&old[head..old.len() - tail], &new[head..new.len() - tail]);
    // Which old line each new one is.
    let mut from: Vec<Option<usize>> = (0..head).map(Some).collect();
    if o.len().saturating_mul(n.len()) <= MOST_PAIRS {
        // The longest common part of the middle, counted from its end.
        let wide = n.len() + 1;
        let mut best = vec![0u32; (o.len() + 1) * wide];
        for i in (0..o.len()).rev() {
            for j in (0..n.len()).rev() {
                best[i * wide + j] = if o[i].0 == n[j].0 {
                    best[(i + 1) * wide + j + 1] + 1
                } else {
                    best[(i + 1) * wide + j].max(best[i * wide + j + 1])
                };
            }
        }
        let mut i = 0;
        for j in 0..n.len() {
            while i < o.len() && o[i].0 != n[j].0 && best[(i + 1) * wide + j] >= best[i * wide + j + 1] {
                i += 1;
            }
            let stays = i < o.len() && o[i].0 == n[j].0;
            from.push(stays.then_some(head + i));
            i += usize::from(stays);
        }
    } else {
        // Too much was changed at once to compare: the lines are taken in their order.
        from.extend(n.iter().map(|_| None));
    }
    from.extend((old.len() - tail..old.len()).map(Some));
    // A line that was changed in place is the old one of the same gap.
    let mut next = old.len();
    let mut until = vec![next; from.len()];
    for j in (0..from.len()).rev() {
        next = from[j].unwrap_or(next);
        until[j] = next;
    }
    let mut free = 0;
    for j in 0..from.len() {
        from[j] = from[j].or((free < until[j]).then_some(free));
        free = from[j].map_or(free, |i| i + 1);
    }
    let mut above = first;
    let mut out = String::with_capacity(before.len().max(text.len()));
    for (j, line) in new.iter().enumerate() {
        out.push_str(line.0);
        if j + 1 < new.len() {
            above = from[j].map(|i| old[i].1).filter(|end| !end.is_empty()).unwrap_or(above);
            out.push_str(above);
        }
    }
    out
}

/// `text` in the encoding and with the line ends that `before`, the file as it is now, has.
pub fn encode_like(before: &[u8], text: &str) -> Vec<u8> {
    let text = &decode(before).map_or_else(|| text.to_string(), |before| end_like(&before, text));
    match mark(before) {
        Some(Utf16::Le) => [0xff, 0xfe].into_iter().chain(text.encode_utf16().flat_map(u16::to_le_bytes)).collect(),
        Some(Utf16::Be) => [0xfe, 0xff].into_iter().chain(text.encode_utf16().flat_map(u16::to_be_bytes)).collect(),
        None => text.as_bytes().to_vec(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn utf_16_is_read_and_goes_back_to_the_same_bytes() {
        let text = "Zażółć\r\n🙂";
        for bytes in [encode_like(&[0xff, 0xfe], text), encode_like(&[0xfe, 0xff], text), text.as_bytes().to_vec()] {
            assert!(is_text(&bytes));
            assert_eq!(decode(&bytes).as_deref(), Some(text));
            assert_eq!(decode_lossy(&bytes), text);
            assert_eq!(encode_like(&bytes, text), bytes);
        }
        assert_eq!(encode_like(&[0xff, 0xfe], "ł"), [0xff, 0xfe, 0x42, 0x01]);
        assert_eq!(encode_like(&[0xfe, 0xff], "ł"), [0xfe, 0xff, 0x01, 0x42]);
    }

    #[test]
    fn a_saved_file_keeps_its_line_ends() {
        // The text comes from the editor, so with LF alone.
        for (before, text, after) in [
            ("a\r\nb\r\n", "a!\nb\n", "a!\r\nb\r\n"),
            ("a\r\nb", "a\nb\nc\n", "a\r\nb\r\nc\r\n"),
            ("a\nb\n", "a!\nb\nc\n", "a!\nb\nc\n"),
            ("a\rb\r", "a\nb!\n", "a\rb!\r"),
            ("a\r\nb\r\n", "a\r\nb!\r\n", "a\r\nb!\r\n"),
            ("a\r\nb\r\n", "", ""),
            // Mixed: what stays is as it was, also between two changes, and a new line goes like the one above it.
            ("a\r\nb\nc\r\nd\ne\r\n", "a!\nb\nc\nnew\nd\ne!\n", "a!\r\nb\nc\r\nnew\r\nd\ne!\r\n"),
            ("a\r\nb\nc\r\nd\n", "b\nc\nd\n", "b\nc\r\nd\n"),
            ("a\nb\r\nc", "a\nb\nc\nd", "a\nb\r\nc\r\nd"),
            ("a\r\nb\n", "a\nb\n", "a\r\nb\n"),
        ] {
            for file in [before.as_bytes().to_vec(), encode_like(&[0xff, 0xfe], before), encode_like(&[0xfe, 0xff], before)] {
                assert_eq!(decode(&encode_like(&file, text)).as_deref(), Some(after), "{before:?} + {text:?}");
            }
        }
    }

    #[test]
    fn a_long_file_with_mixed_ends_is_saved_quickly() {
        let before: String = (0..60_000).map(|i| format!("line {i}{}", if i % 3 == 0 { "\r\n" } else { "\n" })).collect();
        let text: String = (0..60_000).rev().map(|i| format!("line {i}\n")).collect();
        let since = std::time::Instant::now();
        assert_eq!(end_like(&before, &text).replace("\r\n", "\n"), text);
        assert!(since.elapsed().as_secs() < 5);
    }

    #[test]
    fn what_cannot_be_read_whole_is_not_given_for_editing() {
        assert_eq!(decode(&[0xff, 0xfe, 0x00, 0xd8]), None, "half of a pair");
        assert_eq!(decode(&[0xff, 0xfe, 0x41]), None, "half of a letter");
        assert_eq!(decode(&[b'a', 0xb3]), None, "Windows-1250");
        assert!(!is_text(&[0xff, 0xfe, 0, 0, 0x41, 0, 0, 0]), "UTF-32");
        assert!(!is_text(&[0xff, 0xfe, 0x41, 0, 0, 0]));
        assert!(!is_text(b"a\0b"));
        assert_eq!(decode_lossy(&[0xff, 0xfe, 0x41, 0, 0x00, 0xd8]), "A\u{fffd}");
    }
}
