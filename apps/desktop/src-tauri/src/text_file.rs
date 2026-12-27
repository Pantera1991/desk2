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

/// `text` in the encoding that `before`, the file as it is now, has.
pub fn encode_like(before: &[u8], text: &str) -> Vec<u8> {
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
