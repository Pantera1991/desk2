//! Hears a person who begins to talk while Desk talks. What comes from the phone then is the person, the rest of Desk's own
//! voice that the phone could not take away, and the noise around. How loud that rest is depends on the phone, and is quite
//! different at the ear and on the loudspeaker, so it is measured in every call: Desk knows how loud it is itself.

use std::collections::VecDeque;
use std::time::{Duration, Instant};

/// The blocks in which the voice from the phone is looked at, 64 ms each.
pub(crate) const N: usize = 1024;
pub(crate) type Block = [f32; N];

/// The way to the phone and what it keeps in its buffer.
pub(crate) const PLAYBACK_DELAY: Duration = Duration::from_millis(200);
/// After its last word Desk can still come back from the phone.
pub(crate) const ECHO_TAIL: Duration = Duration::from_millis(250);

/// Quieter than this is nobody.
const LEAST: f32 = 0.005;
/// Someone talks when so many of the last blocks (64 ms each) are loud. Between syllables a voice is quiet for a moment,
/// and a knock is over sooner.
pub(crate) const LOUD: usize = 3;
const OF: usize = 5;
/// The first half a second of Desk in a call tells how much of it comes back.
const GRACE: u32 = 8;
/// So much louder than the noise around, and than what comes back of Desk.
const OVER_NOISE: f32 = 3.0;
const OVER_ECHO: f32 = 1.4;
/// What is kept for the recognition: the first words, and a little before them.
const KEPT: usize = 16;
const BEFORE: usize = 3;
const QUIETER: usize = 4;
/// The noise is the quietest moment of the last second and a half.
const NOISE_BLOCKS: usize = 24;
/// Loudness is compared in steps of 16 ms, over the last half a second.
const STEP: usize = 256;
const STEPS: usize = 32;
const STEP_TIME: Duration = Duration::from_millis(16);
/// Desk knows only roughly when the phone plays a sound and when it comes back: from this much before to this much after.
const EARLY: usize = 14;
const LATE: usize = 34;
/// So alike is only an echo. While its way is not known, one of the many possible delays often fits by chance.
const ALIKE: f32 = 0.8;
const ALIKE_ANYWHERE: f32 = 0.93;
/// How much of Desk comes back, before it was measured: as on a loudspeaker.
const FIRST_GAIN: f32 = 0.25;
/// For so many blocks of Desk's voice it learns quickly, and is careful.
const LEARNING: u32 = 40;
/// When the way of the echo is known so well, only Desk's loudness at that moment counts, give or take two steps.
const KNOWN: f32 = 0.55;
const AROUND: usize = 2;

fn loudness(samples: &[f32]) -> f32 {
    let level = (samples.iter().map(|s| s * s).sum::<f32>() / samples.len() as f32).sqrt();
    if level.is_finite() { level } else { 0.0 }
}

/// How loud Desk was on the phone lately, in pieces of 20 ms: when each one ends, how long it is and its loudness. Two
/// seconds are enough, with what was sent ahead.
#[derive(Default, Debug)]
pub(crate) struct Played(VecDeque<(Instant, Duration, f32)>);

const PIECES: usize = 128;

impl Played {
    pub fn push(&mut self, ends: Instant, length: Duration, level: f32) {
        if self.0.len() == PIECES {
            self.0.pop_front();
        }
        self.0.push_back((ends, length, level));
    }

    /// The phone was told to throw away what it has not played.
    pub fn cut(&mut self, now: Instant) {
        while self.0.pop_back_if(|(end, length, _)| *end >= now + *length).is_some() {}
    }

    /// The loudness in steps, the last one `EARLY` steps after `now`.
    fn steps(&self, now: Instant) -> [f32; STEPS + EARLY + LATE] {
        let mut steps = [0.0; STEPS + EARLY + LATE];
        let mut pieces = self.0.iter().rev().peekable();
        for (back, step) in steps.iter_mut().rev().enumerate() {
            let Some(at) = (now + STEP_TIME * EARLY as u32).checked_sub(STEP_TIME * back as u32) else { break };
            while pieces.next_if(|(end, length, _)| *end >= at + *length).is_some() {}
            if let Some((end, _, level)) = pieces.peek()
                && *end >= at
            {
                *step = *level;
            }
        }
        steps
    }
}

/// How alike two courses of loudness are, 1 at most. Loud moments must not decide alone.
fn alike(a: &[f32], b: &[f32]) -> f32 {
    let mean = |x: &[f32]| x.iter().map(|v| v.sqrt()).sum::<f32>() / x.len() as f32;
    let (ma, mb) = (mean(a), mean(b));
    let (mut both, mut of_a, mut of_b) = (0.0, 0.0, 0.0);
    for (x, y) in a.iter().zip(b) {
        let (x, y) = (x.sqrt() - ma, y.sqrt() - mb);
        both += x * y;
        of_a += x * x;
        of_b += y * y;
    }
    // A steady tone is like everything.
    if of_a < 1e-5 || of_b < 1e-5 { 0.0 } else { both / (of_a * of_b).sqrt() }
}

/// Someone began to talk.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Found {
    /// How much it is like Desk's own voice, whatever the delay: an echo mostly 0.85 and more, a person 0.5 to 0.8.
    pub alike: f32,
    /// Milliseconds from the first loud block of this utterance to detection.
    pub lead_ms: u32,
    level: f32,
    needed: f32,
}

pub(crate) struct CutIn {
    kept: VecDeque<Block>,
    /// How loud each of them was next to what was needed. Above 1 it was loud.
    loud: VecDeque<f32>,
    levels: VecDeque<f32>,
    steps: VecDeque<f32>,
    /// How much of Desk's loudness comes back.
    gain: f32,
    /// The same in the last sound that was taken for a person.
    suspect: f32,
    /// How loud a noise is that did not end. It is forgotten slowly.
    around: f32,
    /// How alike the two were lately for every possible delay of the echo.
    delays: [f32; EARLY + LATE + 1],
    delay: Option<usize>,
    /// Blocks measured so far, up to the point where the gain changes slowly.
    measured: u32,
}

impl CutIn {
    pub fn new() -> Self {
        Self {
            kept: VecDeque::with_capacity(KEPT), loud: VecDeque::with_capacity(KEPT), levels: VecDeque::with_capacity(NOISE_BLOCKS),
            steps: VecDeque::with_capacity(STEPS), gain: FIRST_GAIN, suspect: 0.0, around: 0.0,
            delays: [0.0; EARLY + LATE + 1], delay: None, measured: 0,
        }
    }

    fn measure(&mut self, block: &Block) -> f32 {
        fn keep(list: &mut VecDeque<f32>, most: usize, value: f32) {
            if list.len() == most {
                list.pop_front();
            }
            list.push_back(value);
        }
        for step in block.chunks(STEP) {
            keep(&mut self.steps, STEPS, loudness(step));
        }
        let level = loudness(block);
        keep(&mut self.levels, NOISE_BLOCKS, level);
        level
    }

    /// A block while Desk does not talk. Only the noise around is of interest.
    pub fn quiet(&mut self, block: &Block) {
        self.measure(block);
    }

    /// A block while Desk is tentatively hushed: updates room noise and reports whether
    /// someone clearly above the room noise is still talking.
    pub fn continues(&mut self, block: &Block) -> bool {
        let level = self.measure(block);
        self.around *= 0.99;
        let noise = if self.levels.len() < NOISE_BLOCKS / 2 {
            0.0
        } else {
            self.levels.iter().copied().fold(f32::MAX, f32::min)
        };
        let needed = LEAST.max(noise * OVER_NOISE).max(self.around * OVER_ECHO);
        level > needed
    }

    /// A block while Desk talks, or while its voice may still come back.
    pub fn hear(&mut self, block: Block, played: &Played, now: Instant) -> Option<Found> {
        let level = self.measure(&block);
        self.around *= 0.99;
        let desk = played.steps(now);
        let mine: Vec<f32> = self.steps.iter().copied().collect();
        let mut now_alike = [0.0; EARLY + LATE + 1];
        if mine.len() == STEPS {
            now_alike.iter_mut().zip(desk.windows(STEPS)).for_each(|(now, desk)| *now = alike(&mine, desk));
        }
        let near = |at: usize| self.delay.is_none_or(|delay| at.abs_diff(delay) <= AROUND + 1);
        let likeness = now_alike.iter().enumerate().filter(|(at, _)| near(*at)).fold(0.0, |most: f32, (_, now)| most.max(*now));
        let anywhere = now_alike.iter().copied().fold(0.0, f32::max);
        let loudest = self.loudest(&desk);
        let noise = if self.levels.len() < NOISE_BLOCKS / 2 { 0.0 } else { self.levels.iter().copied().fold(f32::MAX, f32::min) };
        let over = if self.measured < LEARNING { OVER_ECHO * 1.5 } else { OVER_ECHO };
        let needed = LEAST.max(noise * OVER_NOISE).max(self.around * OVER_ECHO).max(loudest * self.gain * over);
        if self.kept.len() == KEPT {
            self.kept.pop_front();
            self.loud.pop_front();
        }
        self.kept.push_back(block);
        self.loud.push_back(level / needed);

        // A person who talks says nothing about the way of the echo.
        let pace = if level > needed { 0.03 } else { 0.12 };
        self.delays.iter_mut().zip(now_alike).for_each(|(delay, now)| *delay += (now - *delay) * pace);
        let (at, known) = self.delays.iter().copied().enumerate().fold((0, 0.0), |best, one| if one.1 > best.1 { one } else { best });
        if known >= KNOWN {
            self.delay = Some(at);
        }

        let share = if loudest > 0.03 { level / loudest } else { 0.0 };
        let is_echo = (self.measured < LEARNING || share < self.gain * 3.0) && likeness >= if self.delay.is_some() { ALIKE } else { ALIKE_ANYWHERE };
        if loudest > 0.03 && (is_echo || level <= needed) {
            // The gain follows the loudest of what comes back. A quiet person must not raise it, so only what sounds like
            // Desk does that quickly, and never by much at once: two voices can be alike for a moment.
            let down = if self.measured < LEARNING { 0.12 } else { 0.04 };
            let up = if is_echo { 0.5 } else { 0.03 };
            self.gain += (share.min(self.gain * 2.0) - self.gain) * if share > self.gain { up } else { down };
            self.gain = self.gain.min(1.0);
        }
        self.measured = self.measured.saturating_add(1);
        if is_echo {
            // Still kept, as the beginning of what may follow.
            if let Some(loud) = self.loud.back_mut() {
                *loud = loud.min(1.0);
            }
        }
        if level <= needed || is_echo || self.measured < GRACE || self.loud.iter().rev().take(OF).filter(|loud| **loud > 1.0).count() < LOUD {
            return None;
        }
        let span = self
            .loud
            .iter()
            .rev()
            .take(OF)
            .enumerate()
            .filter(|(_, loud)| **loud > 1.0)
            .map(|(back, _)| back + 1)
            .max()
            .unwrap_or(LOUD);
        let lead_ms = (span as u32) * (N as u32 * 1000 / 16_000);
        self.suspect = share;
        Some(Found { alike: anywhere, lead_ms, level, needed })
    }

    /// The loudest moment of Desk that can be in the last block.
    fn loudest(&self, desk: &[f32]) -> f32 {
        let most = |steps: &[f32]| steps.iter().copied().fold(0.0, f32::max);
        let Some(delay) = self.delay else { return most(desk) };
        let end = delay + STEPS;
        most(&desk[end - N / STEP - AROUND..(end + AROUND).min(desk.len())])
    }

    /// The last sound that was loud enough had no words, or those of Desk itself. Then the phone was put on the loudspeaker,
    /// or its voice turned up, so the way of the echo is learned again.
    pub fn nobody(&mut self, desk: bool) {
        if desk {
            self.gain = self.gain.max(self.suspect).min(1.0);
            (self.delays, self.delay) = ([0.0; EARLY + LATE + 1], None);
        } else {
            self.gain = self.gain.max(self.suspect.min(self.gain * 1.3)).min(1.0);
        }
        self.loud.iter_mut().for_each(|loud| *loud = 0.0);
    }

    /// It went on for so long that it is no person who talks to Desk, but a television: only someone louder counts now.
    pub fn stays(&mut self) {
        self.around = self.levels.iter().copied().fold(self.around, f32::max);
    }

    /// The first words of whoever talks now, with what was not loud enough yet and a little before.
    pub fn take(&mut self) -> Vec<Block> {
        let mut first = self.kept.len();
        for (at, loud) in self.loud.iter().enumerate().rev() {
            if *loud > 1.0 {
                first = at;
            } else if first.saturating_sub(at) >= OF {
                break;
            }
        }
        let quieter = self.loud.iter().take(first).rev().take(QUIETER).take_while(|loud| **loud > 0.5).count();
        self.give(first.saturating_sub(quieter + BEFORE))
    }

    /// Desk is quiet now, and an answer may have begun just before: from its first sound, or the last two blocks.
    pub fn rest(&mut self) -> Vec<Block> {
        let last = self.kept.len().saturating_sub(OF);
        let first = self.loud.iter().skip(last).position(|loud| *loud > 1.0).map(|at| (last + at).saturating_sub(1));
        self.give(first.unwrap_or(usize::MAX).min(self.kept.len().saturating_sub(2)))
    }

    fn give(&mut self, from: usize) -> Vec<Block> {
        self.loud.clear();
        self.kept.drain(..).skip(from).collect()
    }

    /// Nothing comes from the phone for a while.
    pub fn pause(&mut self) {
        self.give(0);
        self.steps.clear();
    }
}

impl std::fmt::Display for Found {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "level {:.4}, needed {:.4}, like Desk {:.2}", self.level, self.needed, self.alike)
    }
}

const _: () = assert!(N % STEP == 0);

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    const RATE: usize = 16_000;

    /// The same numbers in every run.
    struct Dice(u32);
    impl Dice {
        fn next(&mut self) -> f32 {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 17;
            self.0 ^= self.0 << 5;
            self.0 as f32 / u32::MAX as f32
        }
    }

    /// Something like speech: syllables of different length and loudness, some of them only a hiss, with short gaps and a
    /// longer one between words. `level` is the mean loudness of the syllables.
    pub fn voice(seed: u32, level: f32, secs: f32) -> Vec<f32> {
        let mut dice = Dice(seed);
        let mut sound = Vec::new();
        while sound.len() < (secs * RATE as f32) as usize {
            for _ in 0..2 + (dice.next() * 3.0) as usize {
                let length = ((0.11 + 0.13 * dice.next()) * RATE as f32) as usize;
                let (pitch, loud, hiss) = (110.0 + 90.0 * dice.next(), 0.55 + 0.9 * dice.next(), dice.next() < 0.2);
                for i in 0..length {
                    let t = i as f32 / RATE as f32 * std::f32::consts::TAU * pitch;
                    let shape = (i as f32 / length as f32 * std::f32::consts::PI).sin().sqrt();
                    let tone = if hiss { 0.6 * (dice.next() - 0.5) } else { 0.5 * t.sin() + 0.35 * (2.0 * t).sin() + 0.25 * (5.0 * t).sin() };
                    sound.push(tone * shape * loud * level * 2.1);
                }
                sound.extend(std::iter::repeat_n(0.0, ((0.02 + 0.05 * dice.next()) * RATE as f32) as usize));
            }
            sound.extend(std::iter::repeat_n(0.0, ((0.08 + 0.18 * dice.next()) * RATE as f32) as usize));
        }
        sound
    }

    /// A way the sound takes: how much of Desk comes back, how late, and how much of the person is left while both talk.
    #[derive(Clone, Copy)]
    struct Route {
        back: f32,
        late: f32,
        left: f32,
    }
    const EAR: Route = Route { back: 0.02, late: 0.09, left: 0.6 };
    const LOUDSPEAKER: Route = Route { back: 0.22, late: 0.26, left: 0.7 };

    /// Desk talks all the time; `other` begins at `at` seconds. When it was heard, and what then goes to be recognized.
    fn call(ear: &mut CutIn, seed: u32, route: Route, other: &[f32], at: f32, secs: f32) -> Vec<(f32, Vec<Block>)> {
        let desk = voice(seed, 0.11, secs + 1.0);
        let mut dice = Dice(seed + 77);
        let start = Instant::now() + Duration::from_secs(5);
        let mut played = Played::default();
        for (i, frame) in desk.chunks(320).enumerate() {
            played.0.push_back((start + Duration::from_millis(20 * (i as u64 + 1) + 80), Duration::from_millis(20), loudness(frame)));
        }
        let mut found = Vec::new();
        let mut cancelled = 1.0;
        for n in 0..(secs * RATE as f32) as usize / N {
            // The clock says when the block is complete. Desk believes the phone plays 80 ms later than it does.
            let now = start + Duration::from_secs_f32(((n + 1) * N) as f32 / RATE as f32);
            let block: Block = std::array::from_fn(|i| {
                let i = n * N + i;
                if i % 800 == 0 {
                    cancelled = if dice.next() < 0.25 { 0.3 } else { 0.7 + 0.5 * dice.next() };
                }
                let echo = i.checked_sub((route.late * RATE as f32) as usize).map_or(0.0, |i| desk[i] * route.back);
                let mine = i.checked_sub((at * RATE as f32) as usize).and_then(|i| other.get(i)).map_or(0.0, |s| s * route.left);
                // The phone cuts the echo here and there, and bends it.
                (echo * 1.3).tanh() / 1.3 * cancelled + mine + 0.0012 * (dice.next() - 0.5)
            });
            if ear.hear(block, &played, now).is_some() {
                found.push((((n + 1) * N) as f32 / RATE as f32 - at, ear.take()));
                if other.is_empty() {
                    ear.nobody(true); // It was recognized as Desk's own words.
                }
            }
        }
        found
    }

    #[test]
    fn a_person_is_heard_over_desk_at_the_ear_and_on_the_loudspeaker() {
        // Quiet at the ear is far below what was needed before (0.045 in four blocks without a gap).
        for (name, route, levels) in [("ear", EAR, [(0.02, 70), (0.035, 95), (0.12, 100)].as_slice()), ("loudspeaker", LOUDSPEAKER, [(0.1, 70), (0.18, 90)].as_slice())] {
            for &(level, usual) in levels {
                // Some begin with a hiss or a quiet syllable, or just when Desk is loud, so not every voice is found at once.
                let (mut late, mut whole) = (Vec::new(), 0);
                for seed in 1..=60 {
                    let mine = voice(seed * 131, level, 2.0);
                    let found = call(&mut CutIn::new(), seed * 7919, route, &mine, 3.0 + seed as f32 * 0.013, 6.0);
                    let first = found.iter().find(|(after, _)| *after > 0.0);
                    late.push(first.map_or(f32::MAX, |(after, _)| *after));
                    // Everything since the first sound is there.
                    whole += usize::from(first.is_some_and(|(after, words)| (words.len() * N) as f32 / RATE as f32 >= *after - 0.065));
                }
                late.sort_by(f32::total_cmp);
                let (half, most) = (late[29], late[usual * 60 / 100 - 1]);
                assert!(half <= 0.3 && most <= 0.4, "{name} {level}: half in {half:.2} s, {usual}% in {most:.2} s");
                assert!(whole * 100 >= usual * 60, "{name} {level}: {whole} of 60 with their beginning");
            }
        }
    }

    #[test]
    fn desk_does_not_interrupt_itself() {
        // Where half of Desk comes back it happens in some calls, once at the beginning: then it was not measured yet.
        for (name, route, most) in [("ear", EAR, 0), ("loudspeaker", LOUDSPEAKER, 2), ("a loud phone", Route { back: 0.5, ..LOUDSPEAKER }, 12)] {
            let times: usize = (1..=40).map(|seed| call(&mut CutIn::new(), seed * 104_729, route, &[], 0.0, 15.0).len()).sum();
            assert!(times <= most, "{name}: {times} times in ten minutes");
        }
    }

    #[test]
    fn a_change_to_the_loudspeaker_is_learned_from_one_mistake() {
        let mut times = 0;
        for seed in 1..=20 {
            let mut ear = CutIn::new();
            assert_eq!(call(&mut ear, seed * 7, EAR, &[], 0.0, 6.0).len(), 0);
            let found = call(&mut ear, seed * 11, LOUDSPEAKER, &[], 0.0, 12.0).len();
            assert!(found <= 2, "{found} times");
            times += found;
        }
        assert!(times <= 28, "{times} in 20 calls");
    }

    #[test]
    fn a_knock_is_nearly_always_nobody() {
        let mut dice = Dice(5);
        for route in [EAR, LOUDSPEAKER] {
            let mut times = 0;
            for seed in 1..=40 {
                let knock: Vec<f32> = (0..1000).map(|i| (dice.next() - 0.5) * 1.6 * (-(i as f32) / 250.0).exp()).collect();
                times += call(&mut CutIn::new(), seed * 31, route, &knock, 2.0, 4.0).len();
            }
            assert!(times <= 4, "{times} of 40 knocks: Desk goes quiet for them, and on again");
        }
    }

    #[test]
    fn a_cough_is_asked_about_once_and_does_not_make_it_deaf() {
        for (route, person) in [(EAR, 0.035), (LOUDSPEAKER, 0.18)] {
            let mut heard = 0;
            for seed in 1..=20 {
                let mut dice = Dice(seed);
                let cough: Vec<f32> = (0..RATE * 3 / 10).map(|i| (dice.next() - 0.5) * 0.7 * (-(i as f32) / 2500.0).exp()).collect();
                let mut ear = CutIn::new();
                let found = call(&mut ear, seed * 53, route, &cough, 2.0, 4.0);
                assert!(found.len() <= 1, "{} times", found.len());
                if !found.is_empty() {
                    ear.nobody(false); // Desk goes on.
                }
                let found = call(&mut ear, seed * 59, route, &voice(seed * 61, person, 2.0), 1.0, 3.0);
                heard += usize::from(found.iter().any(|(after, _)| (0.0..0.5).contains(after)));
            }
            assert!(heard >= 16, "{heard} of 20 were heard a second after Desk went on");
        }
    }

    #[test]
    fn a_noise_that_stays_is_nobody_after_a_moment() {
        let mut dice = Dice(9);
        let noise: Vec<f32> = (0..RATE * 20).map(|_| (dice.next() - 0.5) * 0.12).collect();
        let found = call(&mut CutIn::new(), 3, EAR, &noise, 2.0, 20.0);
        assert!(found.iter().all(|(after, _)| *after < 2.0), "{:?}", found.iter().map(|f| f.0).collect::<Vec<_>>());
    }

    #[test]
    fn a_television_that_kept_desk_quiet_does_not_do_it_again() {
        let television = voice(21, 0.04, 6.0);
        let mut ear = CutIn::new();
        assert!(!call(&mut ear, 4, EAR, &television, 2.0, 6.0).is_empty());
        ear.stays();
        assert_eq!(call(&mut ear, 5, EAR, &television, 0.0, 3.0).len(), 0);
        assert!(!call(&mut ear, 6, EAR, &voice(22, 0.2, 2.0), 0.5, 3.0).is_empty(), "but someone louder is heard");
    }

    #[test]
    fn what_turned_out_to_be_desk_makes_it_careful() {
        let mut ear = CutIn::new();
        ear.suspect = 0.4;
        ear.nobody(true);
        assert_eq!(ear.gain, 0.4);
        ear.suspect = 5.0;
        ear.nobody(false);
        assert!(ear.gain < 0.6, "a cough does not make it deaf");
        call(&mut ear, 11, EAR, &[], 0.0, 12.0);
        assert!(ear.gain < 0.08, "and at the ear it soon hears well again: {}", ear.gain);
    }
}
