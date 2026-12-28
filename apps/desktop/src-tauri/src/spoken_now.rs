//! The date and the time that every spoken assistant gets with its instructions. A model has no clock: without this
//! it answers "jaka jest dzisiaj data" from its memory.

use chrono::{DateTime, Datelike, Local, TimeZone, Timelike};
use std::fmt::Display;

const DAYS: [&str; 7] = ["poniedziałek", "wtorek", "środa", "czwartek", "piątek", "sobota", "niedziela"];
const MONTHS: [&str; 12] = [
    "stycznia", "lutego", "marca", "kwietnia", "maja", "czerwca", "lipca", "sierpnia", "września", "października", "listopada", "grudnia",
];

fn said<Tz: TimeZone>(at: &DateTime<Tz>) -> String
where
    Tz::Offset: Display,
{
    format!(
        "Teraz jest {}, {} {} {} roku, godzina {}:{:02}, strefa UTC{}. To zegar komputera użytkownika z początku rozmowy: \
         o datę i dzień pytany odpowiadaj według niego, nigdy z pamięci.",
        DAYS[at.weekday().num_days_from_monday() as usize],
        at.day(),
        MONTHS[at.month0() as usize],
        at.year(),
        at.hour(),
        at.minute(),
        at.format("%:z"),
    )
}

pub fn line() -> String {
    said(&Local::now())
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::FixedOffset;

    #[test]
    fn says_the_day_as_a_person_would() {
        let at = FixedOffset::east_opt(3600).unwrap().with_ymd_and_hms(2026, 12, 28, 15, 5, 0).unwrap();
        assert!(said(&at).starts_with("Teraz jest poniedziałek, 28 grudnia 2026 roku, godzina 15:05, strefa UTC+01:00."));
    }
}
