//! Rust port of `packages/front-check/src/outside.ts` + `say.ts` rules for
//! `js-error` (`from_error`) and `request-failed` (`from_request`), producing
//! bilingual `FrontText` (`pl` + `en`) and stable credential-free keys.

use crate::types::{
    FrontKind, FrontProblem, FrontProblemPlace, FrontProblemStatus, FrontRect, FrontSeverity,
    FrontText,
};

/// Shorten visible text to fit in a single sentence (matches `packages/front-check/src/say.ts::short`).
pub fn short(text: &str) -> String {
    let plain = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut chars = plain.chars();
    let head: String = chars.by_ref().take(60).collect();
    if chars.next().is_some() {
        let cut: String = head.chars().take(59).collect();
        format!("{}…", cut.trim_end())
    } else {
        plain
    }
}

fn replace_digits(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut in_digits = false;
    for ch in s.chars() {
        if ch.is_ascii_digit() {
            if !in_digits {
                out.push('#');
                in_digits = true;
            }
        } else {
            in_digits = false;
            out.push(ch);
        }
    }
    out
}

/// Numbers, long hex ids (>=8 hex chars) and quoted values differ from view to view;
/// the underlying error stays the same.
pub fn pattern(text: &str) -> String {
    // 1. Replace quoted strings ("...", '...', `...`) with `…`.
    let mut no_quotes = String::with_capacity(text.len());
    let chars: Vec<char> = text.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if c == '"' || c == '\'' || c == '`' {
            let quote = c;
            if let Some(end) = chars[i + 1..].iter().position(|&x| x == quote) {
                no_quotes.push('…');
                i += end + 2;
                continue;
            }
        }
        no_quotes.push(c);
        i += 1;
    }

    // 2. Replace >=8-char hex tokens and runs of digits with `#`.
    let mut out = String::with_capacity(no_quotes.len());
    let bytes = no_quotes.as_bytes();
    let mut j = 0;
    while j < bytes.len() {
        let b = bytes[j];
        // Check word-bounded hex token (>= 8 ASCII hex digits)
        let prev_word = j > 0 && (bytes[j - 1].is_ascii_alphanumeric() || bytes[j - 1] == b'_');
        if !prev_word && b.is_ascii_hexdigit() {
            let mut k = j;
            while k < bytes.len() && bytes[k].is_ascii_hexdigit() {
                k += 1;
            }
            let next_word = k < bytes.len() && (bytes[k].is_ascii_alphanumeric() || bytes[k] == b'_');
            if !next_word && k - j >= 8 {
                out.push('#');
                j = k;
                continue;
            }
        }
        if b.is_ascii_digit() {
            while j < bytes.len() && bytes[j].is_ascii_digit() {
                j += 1;
            }
            out.push('#');
            continue;
        }
        let ch = no_quotes[j..].chars().next().unwrap();
        out.push(ch);
        j += ch.len_utf8();
    }

    out.chars().take(160).collect()
}

/// Host and path only: strips credentials (`user:pass@`), query strings (`?token=...`),
/// and fragments (`#...`) so secrets never enter the report.
pub fn bare(address: &str) -> String {
    if let Ok(u) = url::Url::parse(address)
        && let Some(host) = u.host_str()
    {
        let host_port = match u.port() {
            Some(p) => format!("{host}:{p}"),
            None => host.to_string(),
        };
        return format!("{host_port}{}", u.path());
    }
    address
        .split(['?', '#'])
        .next()
        .unwrap_or(address)
        .to_string()
}

fn strip_urls_in_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(pos) = find_url_scheme(rest) {
        out.push_str(&rest[..pos]);
        let after = &rest[pos..];
        let end = after
            .find(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | '`' | '<' | '>' | ')'))
            .unwrap_or(after.len());
        let raw_url = &after[..end];
        out.push_str(&bare(raw_url));
        rest = &after[end..];
    }
    out.push_str(rest);
    out
}

fn find_url_scheme(s: &str) -> Option<usize> {
    let bytes = s.as_bytes();
    let mut i = 0;
    while i + 3 < bytes.len() {
        if &bytes[i..i + 3] == b"://" {
            // Walk back to start of scheme (`[a-z][a-z+.-]*`).
            let mut start = i;
            while start > 0 {
                let b = bytes[start - 1];
                if b.is_ascii_alphabetic() || b == b'+' || b == b'.' || b == b'-' {
                    start -= 1;
                } else {
                    break;
                }
            }
            if start < i && bytes[start].is_ascii_alphabetic() {
                return Some(start);
            }
        }
        i += 1;
    }
    None
}

/// Build a `js-error` `FrontProblem` matching `packages/front-check/src/outside.ts::fromError`.
pub fn from_error(message: &str, _source: Option<&str>, _line: Option<u32>) -> FrontProblem {
    let first_line = message.lines().next().unwrap_or(message);
    let stripped = first_line
        .strip_prefix("Uncaught (in promise) ")
        .or_else(|| first_line.strip_prefix("Uncaught "))
        .unwrap_or(first_line);
    let clean: String = strip_urls_in_text(stripped).chars().take(200).collect();
    let id = format!("js-error|{}", pattern(&clean));
    FrontProblem {
        id,
        kind: FrontKind::JsError,
        severity: FrontSeverity::High,
        title: FrontText {
            pl: format!("Na stronie wystąpił błąd programu: {clean}"),
            en: format!("A program error happened on the page: {clean}"),
        },
        places: Vec::new(),
        file: None,
        line: None,
        steps: None,
        status: FrontProblemStatus::New,
    }
}

/// Build a `request-failed` `FrontProblem` matching `packages/front-check/src/outside.ts::fromRequest`.
/// Returns `None` when nothing is wrong (aborted/canceled, HTTP < 400, image, or favicon).
pub fn from_request(
    url: &str,
    method: Option<&str>,
    status: Option<u16>,
    error: Option<&str>,
    resource_type: Option<&str>,
) -> Option<FrontProblem> {
    let status = status.unwrap_or(0);
    if let Some(err) = error {
        let lower = err.to_ascii_lowercase();
        if lower.contains("err_aborted") || lower.contains("cancel") {
            return None;
        }
    }
    if status > 0 && status < 400 {
        return None;
    }
    if resource_type.is_some_and(|t| t.eq_ignore_ascii_case("image")) {
        return None;
    }
    if url.to_ascii_lowercase().contains("favicon") {
        return None;
    }

    let address: String = bare(url).chars().take(160).collect();
    let method = method.unwrap_or("GET");
    let severity = if status >= 500 || status == 0 {
        FrontSeverity::High
    } else {
        FrontSeverity::Medium
    };
    let id = format!("request-failed|{}|{}|{}", method, pattern(&address), status);
    let title = if status > 0 {
        FrontText {
            pl: format!(
                "Strona nie dostała danych, o które prosiła ({address}, odpowiedź {status})."
            ),
            en: format!("The page did not get data it asked for ({address}, answer {status})."),
        }
    } else {
        FrontText {
            pl: format!("Strona nie dostała danych, o które prosiła ({address}, brak odpowiedzi)."),
            en: format!("The page did not get data it asked for ({address}, no answer)."),
        }
    };

    Some(FrontProblem {
        id,
        kind: FrontKind::RequestFailed,
        severity,
        title,
        places: Vec::new(),
        file: None,
        line: None,
        steps: None,
        status: FrontProblemStatus::New,
    })
}

/// Build a `dead-click` `FrontProblem` matching `packages/front-check/src/outside.ts::fromDeadClick`
/// and `say.ts` (exact same key, severity, and Polish/English sentences).
pub fn from_dead_click(
    selector: &str,
    slot: Option<&str>,
    text: Option<&str>,
    rect: Option<FrontRect>,
    covered_by: Option<&str>,
) -> FrontProblem {
    let cover = covered_by.filter(|s| !s.is_empty());
    let clean_text = short(text.unwrap_or(""));
    let base = replace_digits(slot.filter(|s| !s.is_empty()).unwrap_or(selector));
    let id = match cover {
        Some(_) => format!("dead-click|covered|{base}"),
        None => format!("dead-click|{base}"),
    };
    let severity = if cover.is_some() {
        FrontSeverity::High
    } else {
        FrontSeverity::Medium
    };
    let pl_target = if clean_text.is_empty() {
        "w ten element".to_string()
    } else {
        format!("„{clean_text}”")
    };
    let en_target = if clean_text.is_empty() {
        "this element".to_string()
    } else {
        format!("“{clean_text}”")
    };
    let title = FrontText {
        pl: match cover {
            Some(c) => format!("Kliknięcie {pl_target} nic nie robi, bo leży na nim coś innego ({c})."),
            None => format!("Kliknięcie {pl_target} nic nie robi."),
        },
        en: match cover {
            Some(c) => format!("Clicking {en_target} does nothing, because something else lies on it ({c})."),
            None => format!("Clicking {en_target} does nothing."),
        },
    };
    let places = match rect {
        Some(r) => vec![FrontProblemPlace {
            view: String::new(),
            rects: vec![r],
        }],
        None => Vec::new(),
    };
    FrontProblem {
        id,
        kind: FrontKind::DeadClick,
        severity,
        title,
        places,
        file: None,
        line: None,
        steps: None,
        status: FrontProblemStatus::New,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Mirroring `packages/front-check/test/outside.test.ts`!
    #[test]
    fn from_error_shape_and_bilingual_title() {
        let problem = from_error(
            "Uncaught TypeError: Cannot read properties of null (reading 'name')",
            Some("https://shop.test/app.js"),
            Some(12),
        );
        assert_eq!(problem.kind, FrontKind::JsError);
        assert_eq!(problem.severity, FrontSeverity::High);
        assert!(problem.title.pl.contains("Na stronie wystąpił błąd programu"));
        assert!(problem.title.en.contains("A program error happened on the page"));
        assert!(!problem.title.en.contains("Uncaught "));
    }

    #[test]
    fn same_error_with_different_numbers_shares_id() {
        assert_eq!(
            from_error("Order 1024 not found", None, None).id,
            from_error("Order 77 not found", None, None).id
        );
    }

    #[test]
    fn from_error_strips_credentials_and_query_secrets() {
        let problem = from_error(
            "Failed to load https://user:pass@api.shop.test/orders?token=s3cret#x now",
            Some("https://shop.test/app.js?key=s3cret"),
            None,
        );
        let serialized = serde_json::to_string(&problem).unwrap();
        assert!(!serialized.contains("s3cret"));
        assert!(!serialized.contains("pass"));
        assert!(!serialized.contains("user"));
        assert!(problem.title.en.contains("Failed to load api.shop.test/orders now"));
    }

    #[test]
    fn from_request_formats_status_and_strips_secrets() {
        let problem = from_request(
            "https://user:pass@shop.test/api/orders/1024?token=s3cret",
            None,
            Some(500),
            None,
            None,
        )
        .unwrap();
        assert_eq!(problem.kind, FrontKind::RequestFailed);
        assert_eq!(problem.severity, FrontSeverity::High);
        let serialized = serde_json::to_string(&problem).unwrap();
        assert!(!serialized.contains("s3cret"));
        assert!(!serialized.contains("pass"));
        assert!(problem.title.pl.contains("shop.test/api/orders/1024"));
        assert!(problem.title.pl.contains("odpowiedź 500"));
        assert!(problem.title.en.contains("answer 500"));
    }

    #[test]
    fn from_request_ignores_non_defects() {
        assert!(from_request("https://shop.test/a", None, Some(304), None, None).is_none());
        assert!(
            from_request("https://shop.test/a", None, None, Some("net::ERR_ABORTED"), None)
                .is_none()
        );
        assert!(from_request("https://shop.test/favicon.ico", None, Some(404), None, None).is_none());
        assert!(
            from_request("https://shop.test/sofa.png", None, Some(404), None, Some("Image"))
                .is_none()
        );
    }

    #[test]
    fn from_request_no_answer_is_high_severity_problem() {
        let problem = from_request(
            "https://shop.test/api",
            None,
            None,
            Some("net::ERR_CONNECTION_REFUSED"),
            None,
        )
        .unwrap();
        assert_eq!(problem.severity, FrontSeverity::High);
        assert!(problem.title.en.contains("no answer"));
        assert!(problem.title.pl.contains("brak odpowiedzi"));
    }

    #[test]
    fn from_dead_click_matches_packages_front_check_keys_and_sentences() {
        let rect = FrontRect {
            x: 10.0,
            y: 20.0,
            width: 120.0,
            height: 40.0,
        };
        let plain = from_dead_click(
            "div.bar > button.save:nth-of-type(2)",
            Some("div.bar>button.save"),
            Some("Dodaj do koszyka"),
            Some(rect.clone()),
            None,
        );
        assert_eq!(plain.kind, FrontKind::DeadClick);
        assert_eq!(plain.severity, FrontSeverity::Medium);
        assert_eq!(plain.id, "dead-click|div.bar>button.save");
        assert_eq!(plain.title.pl, "Kliknięcie „Dodaj do koszyka” nic nie robi.");
        assert_eq!(plain.title.en, "Clicking “Dodaj do koszyka” does nothing.");

        let covered = from_dead_click(
            "div.bar > button.save:nth-of-type(2)",
            Some("div.bar>button.save"),
            Some("Dodaj do koszyka"),
            Some(rect),
            Some("div.overlay"),
        );
        assert_eq!(covered.severity, FrontSeverity::High);
        assert_eq!(covered.id, "dead-click|covered|div.bar>button.save");
        assert_eq!(
            covered.title.pl,
            "Kliknięcie „Dodaj do koszyka” nic nie robi, bo leży na nim coś innego (div.overlay)."
        );
        assert_eq!(
            covered.title.en,
            "Clicking “Dodaj do koszyka” does nothing, because something else lies on it (div.overlay)."
        );

        // Same list row selector with different row numbers & languages shares the key.
        let r1 = from_dead_click("ul > li:nth-of-type(3) > button", None, Some("Remove"), None, None);
        let r2 = from_dead_click("ul > li:nth-of-type(12) > button", None, Some("Usuń"), None, None);
        assert_eq!(r1.id, r2.id);

        // Unnamed button still gets full sentences.
        let unnamed = from_dead_click("button.x", None, None, None, None);
        assert_eq!(unnamed.title.pl, "Kliknięcie w ten element nic nie robi.");
        assert_eq!(unnamed.title.en, "Clicking this element does nothing.");

        // Long label shortened with ellipsis to <= 60 chars.
        let long_lbl = format!("Read\n  {}", "more ".repeat(40));
        let shortened = short(&long_lbl);
        assert!(shortened.starts_with("Read more "));
        assert!(shortened.ends_with('…'));
        assert!(shortened.chars().count() <= 60);
    }
}
