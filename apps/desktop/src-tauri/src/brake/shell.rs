//! Takes a shell command apart into the simple commands it would run.
//!
//! What stands in quotes is a word and never a command, so the text of a commit may speak of "rm -rf". This is not a whole
//! shell: what cannot be known from the text (a variable from outside, the output of a program) stays marked as unknown.

use std::cell::Cell;
use std::collections::{HashMap, HashSet};

/// A `$` that the shell leaves alone: it stood in single quotes or after a backslash.
const LITERAL: char = '\u{1}';
/// Before the number of a substitution, written as one character from `SUB_BASE` on.
const SUB: char = '\u{2}';
const SUB_BASE: u32 = 0xE000;
/// Stands in an expanded word for the part that nobody can know from the text.
pub const UNKNOWN: char = '\u{0}';
/// One word can become many (`for d in a b c`); more than this says nothing new.
const MOST: usize = 4096;
/// Brackets in brackets, and brackets that turned out to be something else: past this the text is not read to its end.
const DEEPEST: usize = 16;
const MOST_TRIES: usize = 100;
/// Words a command can follow at once, those that open a group, and those that close one.
pub(super) const KEYWORDS: [&str; 14] = ["if", "then", "elif", "else", "while", "until", "do", "for", "select", "time", "!", "{", "coproc", "}"];
const OPENERS: [&str; 7] = ["if", "while", "until", "for", "select", "case", "{"];
const CLOSERS: [&str; 4] = ["fi", "done", "esac", "}"];
const SHELLS: [&str; 6] = ["sh", "bash", "zsh", "dash", "ksh", "fish"];

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Dialect {
    Posix,
    PowerShell,
}

#[derive(Debug, PartialEq)]
pub enum Item {
    /// A subshell begins or ends: a `cd` inside does not reach the outside.
    Open,
    Close,
    Cmd(Cmd),
    /// Stands alone: the text was too nested to be taken apart.
    TooDeep,
    /// An ambiguous construct was seen; rules check raw text for unrecognized dangerous commands.
    Suspect,
}

#[derive(Debug, Default, PartialEq, Clone)]
pub struct Cmd {
    /// Still with `$name` in them; see `Vars::expand`.
    pub words: Vec<String>,
    /// Commands inside `$(…)`, backticks and `<(…)`, in the order of their marks.
    pub subs: Vec<String>,
    /// Its input comes from the command before it.
    pub piped: bool,
    /// It stands behind `&&`: it runs only when the command before it did.
    pub and: bool,
    /// Files it writes with `>` or `>>`.
    pub writes: Vec<String>,
    /// The text of a here-document or a here-string.
    pub input: Option<String>,
}

struct Lexer<'a> {
    src: &'a [char],
    i: usize,
    dialect: Dialect,
    items: Vec<Item>,
    cmd: Cmd,
    word: String,
    in_word: bool,
    /// The word has a quote or an escape in it, so it is no keyword.
    quoted: bool,
    /// The name of the command was read; behind `case` also how many words came after it.
    named: bool,
    after_case: Option<usize>,
    /// The brackets of `x=(…)`, where no word is a command or a keyword.
    list: Option<usize>,
    /// The first bracket behind the name of a command: a pattern in zsh, where `#` begins no comment.
    glob: Option<usize>,
    /// The next word belongs to a redirection.
    redirect: Option<Redirect>,
    waiting: Vec<HereDoc>,
    /// Where the text goes on behind a `\` at the end of a line, and the character before that `\`.
    joined: Option<(usize, char)>,
    /// One without an end was met before; its lines are commands already.
    endless: bool,
    /// Subshells open here, and each `case` with the number it stands in.
    open: usize,
    cases: Vec<Case>,
    /// It reads `$(…)` and stops at the bracket that closes it.
    inside: bool,
    depth: usize,
    deep: bool,
    suspect: bool,
    saw_case: bool,
    /// Shared by the lexers of one text.
    tries: &'a Cell<usize>,
}

/// A here-document whose text begins after this line.
struct HereDoc {
    end: String,
    tabs: bool,
    quoted: bool,
    /// The place in `items` its command gets.
    at: usize,
}

struct Case {
    open: usize,
    /// It stands before the `)` of a pattern, with this many brackets open in it.
    pattern: bool,
    nested: usize,
    /// Whether the first open `(` of this pattern started at word start (optional leading `(`).
    leading: bool,
    /// `case x { … }` of zsh.
    braces: bool,
}

#[derive(Clone, Copy, PartialEq)]
enum Redirect {
    Write,
    Read,
    HereString,
}

pub fn parse(src: &str, dialect: Dialect) -> Vec<Item> {
    let chars: Vec<char> = src.chars().map(|c| if matches!(c, LITERAL | SUB | UNKNOWN) { ' ' } else { c }).collect();
    let tries = Cell::new(0);
    let mut lexer = Lexer::new(&chars, 0, dialect, &tries);
    lexer.run();
    if lexer.deep {
        vec![Item::TooDeep]
    } else {
        if lexer.suspect {
            lexer.items.push(Item::Suspect);
        }
        lexer.items
    }
}

impl<'a> Lexer<'a> {
    fn new(src: &'a [char], i: usize, dialect: Dialect, tries: &'a Cell<usize>) -> Self {
        Lexer {
            src, i, dialect, tries, items: Vec::new(), cmd: Cmd::default(), word: String::new(), in_word: false, quoted: false, named: false,
            after_case: None, list: None, glob: None, redirect: None, waiting: Vec::new(), joined: None, endless: false, open: 0, cases: Vec::new(), inside: false, depth: 0, deep: false, suspect: false, saw_case: false,
        }
    }

    fn at(&self, ahead: usize) -> Option<char> {
        self.src.get(self.i + ahead).copied()
    }

    /// The character before this one, as the shell sees it: lines that go on are one line.
    fn before(&self) -> char {
        match self.joined {
            Some((i, c)) if i == self.i => c,
            _ => self.i.checked_sub(1).map_or(' ', |i| self.src[i]),
        }
    }

    fn push(&mut self, c: char) {
        self.word.push(c);
        self.in_word = true;
    }

    fn end_word(&mut self) {
        let plain = !std::mem::take(&mut self.quoted);
        if !std::mem::take(&mut self.in_word) {
            return;
        }
        let word = std::mem::take(&mut self.word);
        match self.redirect.take() {
            None => {
                self.after_case = self.after_case.map(|words| words + 1);
                let patterns = plain && matches!(word.as_str(), "in" | "{") && self.after_case == Some(2);
                if plain && !self.named {
                    // `(esac)` is a pattern.
                    if self.cases.last().is_some_and(|case| case.nested == 0 && (word == "esac" || (word == "}" && case.braces && case.pattern))) {
                        self.cases.pop();
                    }
                    self.after_case = (word == "case" && self.dialect == Dialect::Posix).then_some(0);
                }
                // What follows `for` is a name.
                let time = word == "-p" && self.cmd.words.last().is_some_and(|w| w == "time");
                self.named |= !plain || matches!(word.as_str(), "for" | "select") || !(time || KEYWORDS.contains(&word.as_str()));
                let braces = word == "{";
                self.cmd.words.push(word);
                if patterns {
                    self.end_cmd(false);
                    self.saw_case = true;
                    self.cases.push(Case { open: self.open, pattern: true, nested: 0, leading: false, braces });
                }
            }
            Some(Redirect::Write) => self.cmd.writes.push(word),
            Some(Redirect::Read) => {}
            Some(Redirect::HereString) => self.cmd.input = Some(word),
        }
    }

    fn in_pattern(&self) -> bool {
        self.cases.last().is_some_and(|case| case.pattern && case.open == self.open)
    }

    fn end_cmd(&mut self, pipe: bool) {
        self.end_word();
        self.redirect = None;
        (self.named, self.after_case) = (self.list == Some(self.open), None);
        let cmd = std::mem::take(&mut self.cmd);
        self.cmd.piped = pipe;
        if !cmd.words.is_empty() || !cmd.subs.is_empty() || !cmd.writes.is_empty() || self.waiting.iter().any(|doc| doc.at == self.items.len()) {
            self.items.push(Item::Cmd(cmd));
        }
    }

    /// A quote, an escape or a substitution, which are the same wherever a word can stand. False when `c` is none.
    fn piece(&mut self, c: char) -> bool {
        let posix = self.dialect == Dialect::Posix;
        let next = self.at(1);
        match c {
            '\\' | '`' if (c == '\\') == posix => {
                match next {
                    Some('\n') => self.joined = Some((self.i + 2, self.before())),
                    None => {}
                    Some('$') => self.push(LITERAL),
                    Some(next) => self.push(next),
                }
                self.i += 2;
            }
            '$' if posix && next == Some('\'') => self.ansi(),
            // The same as `"…"` in bash.
            '$' if posix && next == Some('"') => self.i += 1,
            '$' if posix && next == Some('[') && self.arithmetic(2, ']') => self.push(UNKNOWN),
            '$' if posix && next == Some('{') => return self.parameter(),
            '\'' => self.single(),
            '"' => self.double(),
            '`' => self.substitution(1, '`'),
            '$' if next == Some('(') => self.substitution(2, ')'),
            '<' | '>' if posix && next == Some('(') => self.substitution(2, ')'),
            _ => return false,
        }
        // A line that goes on inside a word quotes nothing.
        self.quoted |= !(c == '\\' && next == Some('\n'));
        true
    }

    fn run(&mut self) {
        let posix = self.dialect == Dialect::Posix;
        while let Some(c) = self.at(0) {
            if self.piece(c) {
                continue;
            }
            match c {
                '@' if !posix && !self.in_word && matches!(self.at(1), Some('\'' | '"')) => self.here_text(),
                '[' if posix && self.may_be_array() && self.arithmetic(1, ']') => self.push('+'),
                // `(#i)a` and `(#)` are patterns in zsh.
                '#' if posix && !self.in_word && !self.in_pattern() && self.no_comment() => self.give_up(),
                // Behind a carriage return it is a letter: that is no space to bash, zsh and `sh`.
                '#' if !self.in_word && !(posix && self.before() == '\r') && !(self.in_pattern() && self.before() == '(') => {
                    while self.at(0).is_some_and(|c| c != '\n') {
                        self.i += 1;
                    }
                }
                ' ' | '\t' | '\r' => {
                    self.end_word();
                    self.i += 1;
                }
                '\n' => {
                    self.end_word();
                    // The patterns of a `case` and its `in` may stand on lines of their own, but no line ends in a pattern.
                    if self.in_pattern() && !self.cmd.words.is_empty() {
                        self.cases.pop();
                    }
                    if !self.waiting.is_empty() || !(self.in_pattern() || self.after_case == Some(1)) {
                        self.end_cmd(false);
                    }
                    self.i += 1;
                    self.here_documents();
                }
                '&' if self.at(1) == Some('>') => {
                    self.end_word();
                    self.i += 1;
                }
                '>' | '<' => self.redirection(c),
                ';' | '&' | '|' => {
                    self.end_word();
                    if c == '|' && self.in_pattern() {
                        self.end_of_pattern();
                        self.named = true;
                        self.i += 1;
                        continue;
                    }
                    let twice = self.at(1) == Some(c);
                    self.end_cmd(c == '|' && !twice);
                    self.cmd.and = c == '&' && twice;
                    self.i += if twice { 2 } else { 1 };
                    // `|&` is a pipe too.
                    if c == '|' && !twice && self.at(0) == Some('&') {
                        self.i += 1;
                    }
                    // `;;`, `;&`, `;;&` and `;|`: the next pattern of a `case`.
                    let more = matches!(self.at(0), Some('&' | '|'));
                    if c == ';' && (twice || more) && let Some(case) = self.cases.last_mut().filter(|case| case.open == self.open) {
                        case.pattern = true;
                        case.nested = 0;
                        case.leading = false;
                        self.i += usize::from(more);
                    }
                }
                '(' | ')' => {
                    let attached = self.in_word;
                    let list = c == '(' && self.in_word && self.word.len() > 1 && self.word.ends_with('=');
                    if list && posix && self.at(1) == Some('(') {
                        self.give_up();
                        break;
                    }
                    self.end_word();
                    // Zsh takes the `-p` of `time` for the name of a command.
                    let behind = self.named || self.redirect.is_some() || self.cmd.words.last().is_some_and(|w| w == "-p");
                    if self.in_pattern() {
                        self.bracket_of_pattern(c, attached);
                    } else if c == '(' && posix && self.at(1) == Some('(') && (!self.named || self.cmd.words.last().is_some_and(|w| w == "for")) && self.arithmetic(2, ')') {
                        self.push(UNKNOWN);
                        self.end_cmd(false);
                    } else if c == ')' && self.inside && self.open == 0 {
                        return self.end_cmd(false);
                    } else {
                        self.end_cmd(false);
                        // Behind `x=(…)` the same command goes on, and no keyword can come.
                        let listed = c == ')' && self.list == Some(self.open);
                        let glob = c == '(' && behind && !list;
                        self.items.push(if c == '(' { Item::Open } else { Item::Close });
                        self.open = if c == '(' { self.open + 1 } else { self.open.saturating_sub(1) };
                        self.cases.retain(|case| case.open <= self.open);
                        self.list = if list { Some(self.open) } else { self.list.filter(|open| *open <= self.open) };
                        self.glob = self.glob.filter(|open| *open <= self.open).or(glob.then_some(self.open));
                        self.named = listed || self.list == Some(self.open);
                        self.i += 1;
                    }
                }
                '{' | '}' if !posix => {
                    self.end_cmd(false);
                    self.i += 1;
                }
                _ => {
                    self.push(c);
                    self.i += 1;
                }
            }
        }
        self.end_cmd(false);
        if self.inside || self.open > 0 || !self.cases.is_empty() {
            self.cut_off();
        }
    }

    /// Whether `#` may be a letter here for one of the shells.
    fn no_comment(&self) -> bool {
        let before = self.before();
        self.glob.is_some() || "()".contains(before) || ((self.inside || self.open > 0) && ";&|<>".contains(before))
    }

    /// The text ends in the middle of something: no shell would run that, so an end was missed on the way.
    fn cut_off(&mut self) {
        if self.dialect == Dialect::Posix {
            self.give_up();
        }
    }

    /// The `)` behind a pattern of a `case` begins its commands and closes nothing.
    fn bracket_of_pattern(&mut self, c: char, attached: bool) {
        self.i += 1;
        let Some(case) = self.cases.last_mut() else { return };
        if c == '(' {
            if case.nested == 0 && !attached && self.cmd.words.is_empty() {
                case.leading = true;
            }
            case.nested += 1;
            return;
        }
        let nested = case.nested;
        let leading = case.leading;
        case.nested = nested.saturating_sub(1);
        if nested >= 2 || (nested == 1 && !leading) {
            return;
        }
        if nested == 1 && leading {
            // `(a|b)*)`, `(a|b)'')` and `(a|b) )` in zsh go on behind the inner `)`, while `(a) ls` ends the pattern.
            let mut j = self.i;
            let mut had_word = false;
            while let Some(&ch) = self.src.get(j) {
                if ch == '\'' {
                    had_word = true;
                    j += 1;
                    while self.src.get(j).is_some_and(|&q| q != '\'') {
                        j += 1;
                    }
                    j += usize::from(self.src.get(j) == Some(&'\''));
                } else if ch == '"' {
                    had_word = true;
                    j += 1;
                    while let Some(&q) = self.src.get(j) {
                        j += 1;
                        if q == '\\' && self.src.get(j).is_some() {
                            j += 1;
                        } else if q == '"' {
                            break;
                        }
                    }
                } else if ch == '\\' && self.src.get(j + 1).is_some() {
                    had_word = true;
                    j += 2;
                } else if ch.is_whitespace() || ";&|<>()".contains(ch) {
                    break;
                } else {
                    had_word = true;
                    j += 1;
                }
            }
            let goes_on = if had_word {
                self.src.get(j) == Some(&')')
            } else {
                while matches!(self.src.get(j), Some(' ' | '\t')) {
                    j += 1;
                }
                self.src.get(j) == Some(&')')
            };
            if goes_on {
                case.leading = false;
                return;
            }
        }
        case.leading = false;
        case.pattern = false;
        self.end_of_pattern();
    }

    /// A pattern is one word and no command. More words are none, whatever they stand behind.
    fn end_of_pattern(&mut self) {
        if self.cmd.words.len() < 2 {
            self.cmd.words.clear();
        }
        self.end_cmd(false);
    }

    /// Reads something that may turn out to be something else: then nothing was read.
    fn attempt(&mut self, read: impl FnOnce(&mut Self) -> bool) -> bool {
        let (i, word, in_word, subs) = (self.i, self.word.len(), self.in_word, self.cmd.subs.len());
        self.depth += 1;
        if self.depth > DEEPEST {
            self.give_up();
        }
        let done = read(self);
        self.depth -= 1;
        if !done && !self.deep {
            self.word.truncate(word);
            self.cmd.subs.truncate(subs);
            (self.i, self.in_word) = (i, in_word);
            self.tried();
        }
        done && !self.deep
    }

    fn tried(&mut self) {
        self.tries.set(self.tries.get() + 1);
        if self.tries.get() > MOST_TRIES {
            self.give_up();
        }
    }

    fn give_up(&mut self) {
        self.deep = true;
        self.i = self.src.len();
    }

    /// From an opened `((`, `$((`, `$[` or `a[` to its end. There `<<` is a shift and `rm` a number; only the commands it
    /// runs are kept. Two subshells can begin with `((` too, but they do not close with `))`. Bash, zsh and `sh` do not agree
    /// about all of it: what no number has in it, and one of them could run, is not taken apart at all.
    fn arithmetic(&mut self, opening: usize, close: char) -> bool {
        let counts = opening == 2 && self.cmd.words.last().is_some_and(|w| w == "for");
        let start = self.i + opening;
        self.attempt(|lexer| {
            let closes = lexer.number(opening, close, counts);
            // A quote without its pair hides the end from this reading, and not from the shell.
            let hidden = match closes {
                None => lexer.src[start.min(lexer.src.len())..].iter().any(|c| matches!(c, '\'' | '"')),
                Some(closes) => !closes && opening != 1 && [true, false].iter().any(|escapes| lexer.ends_bare(start, close, *escapes)),
            };
            if hidden {
                lexer.give_up();
            }
            closes == Some(true)
        })
    }

    /// Whether it closes when quotes are letters like any other, and has one. Zsh does not always count a bracket behind `\`.
    fn ends_bare(&self, start: usize, close: char, escapes: bool) -> bool {
        let (mut depth, mut quote, mut escaped) = (0, false, false);
        for (i, c) in self.src.iter().enumerate().skip(start) {
            quote |= matches!(c, '\'' | '"');
            if std::mem::take(&mut escaped) {
                continue;
            }
            escaped = escapes && *c == '\\';
            if matches!(c, '(' | '[') && (*c == '(') == (close == ')') {
                depth += 1;
            } else if *c == close && depth > 0 {
                depth -= 1;
            } else if *c == close {
                return quote && (close == ']' || self.src.get(i + 1) == Some(&')'));
            }
        }
        false
    }

    /// Reads it for `arithmetic`: whether it closes the right way, and nothing when it has no end.
    fn number(&mut self, opening: usize, close: char, counts: bool) -> Option<bool> {
        let (word, mut depth, mut odd, mut marks) = (self.word.len(), 0, false, String::new());
        self.i += opening;
        let start = self.i;
        while let Some(c) = self.at(0) {
            let quote = self.word.len();
            match c {
                // Zsh counts a bracket behind this and in quotes, and bash does not.
                '\\' => {
                    odd |= self.at(1).is_some_and(|c| "()[]".contains(c));
                    self.i += 2;
                }
                '\'' => {
                    let text: String = self.src[self.i + 1..].iter().take_while(|c| **c != '\'').collect();
                    self.i += text.chars().count() + 2;
                    odd |= text.contains(['(', ')', '[', ']', '`']);
                }
                '"' => {
                    self.double();
                    odd |= self.word.get(quote..).is_some_and(|text| text.contains(['(', ')', '[', ']']));
                }
                '`' => self.substitution(1, '`'),
                '$' if self.at(1) == Some('\'') => {
                    self.ansi();
                    odd = true;
                }
                '$' if self.at(1) == Some('(') => self.substitution(2, ')'),
                _ => {
                    // A comment; the one in `16#ff` has no space before it.
                    let before = self.src[self.i - 1];
                    odd |= c == '#' && (before.is_whitespace() || ";&|<>".contains(before));
                    self.i += 1;
                    if ";&|<>\n".contains(c) {
                        marks.push(c);
                    }
                    if matches!(c, '(' | '[') && (c == '(') == (close == ')') {
                        depth += 1;
                    } else if c == close && depth > 0 {
                        depth -= 1;
                    } else if c == close {
                        self.word.truncate(word);
                        let next = self.at(0);
                        let text = &self.src[start..self.i - 1];
                        let closes = match opening {
                            1 => next == Some('=') || (next == Some('+') && self.at(1) == Some('=')),
                            _ => close == ']' || next == Some(')'),
                        };
                        let parts = marks.contains(['&', '|', '\n']);
                        odd |= if close == ')' { !counts && marks.contains(';') } else { marks.contains([';', '\n']) || (opening == 1 && (marks.contains(['<', '>']) || (parts && !closes))) };
                        // In front of a command bash reads `a[…]` to its end also without the `=`.
                        if odd && (closes || opening == 1) {
                            self.give_up();
                        } else if closes && (opening == 2 || parts) {
                            // A plain `sh`, here or on a server, may know no such number: then these are commands.
                            self.cmd.subs.push(text.iter().collect());
                        }
                        self.i += usize::from(close == ')');
                        return Some(closes);
                    }
                }
            }
        }
        None
    }

    /// Whether `[` may begin the number in `a[1]=x`. When it does not, that shows only where `arithmetic` gives up.
    fn may_be_array(&self) -> bool {
        self.in_word && !self.quoted && self.word.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') && (!self.named || self.cmd.words.last().is_none_or(|w| w.contains('=') || KEYWORDS.contains(&w.as_str())))
    }

    /// `${…}` belongs to one word, whatever stands in it. `${ ls; }` and `${| ls; }` run a command in ksh/bash 5.3.
    fn parameter(&mut self) -> bool {
        if self.at(2).is_some_and(|c| c.is_whitespace() || c == '|') {
            self.suspect = true;
            self.give_up();
            return true;
        }
        if self.at(2).is_none() {
            return false;
        }
        self.attempt(|lexer| {
            lexer.push('$');
            lexer.push('{');
            lexer.i += 2;
            let mut braces = 0;
            while let Some(c) = lexer.at(0) {
                // `${x:-=(ls)}` runs a command in zsh; in `${x:=(}` the `=` belongs to the `:`.
                if c == '=' && lexer.at(1) == Some('(') && matches!(lexer.src[lexer.i - 1], '-' | '+' | '?' | '=') {
                    lexer.substitution(2, ')');
                } else if !lexer.piece(c) {
                    lexer.push(c);
                    lexer.i += 1;
                    braces += usize::from(c == '{');
                    if c == '}' {
                        // `${x:-{a} #}` ends here in bash, and in zsh at the bracket that closes the first one.
                        if (0..braces).any(|n| lexer.at(n) != Some('}')) {
                            lexer.give_up();
                        }
                        return true;
                    }
                }
            }
            false
        })
    }

    /// `${…}` inside double quotes: nested `"…"` stays inside `${…}` while `'` is a literal character.
    fn parameter_in_double(&mut self) {
        if self.at(2).is_some_and(|c| c.is_whitespace() || c == '|') {
            self.suspect = true;
            self.give_up();
            return;
        }
        self.depth += 1;
        if self.depth > DEEPEST {
            self.give_up();
            self.depth -= 1;
            return;
        }
        self.word.push('$');
        self.word.push('{');
        self.i += 2;
        let (mut braces, mut closed) = (0usize, false);
        while let Some(c) = self.at(0) {
            if c == '"' {
                self.suspect = true;
                self.double();
            } else if c == '\'' {
                self.suspect = true;
                self.word.push('\'');
                self.i += 1;
            } else if c == '\\' {
                match self.at(1) {
                    Some('$') => self.word.push(LITERAL),
                    Some('\n') => {}
                    Some(next) if matches!(next, '"' | '\\' | '`' | '}') => self.word.push(next),
                    Some(next) => self.word.extend([c, next]),
                    None => {}
                }
                self.i += 2;
            } else if c == '`' {
                self.substitution(1, '`');
            } else if c == '$' && self.at(1) == Some('(') {
                self.substitution(2, ')');
            } else if c == '$' && self.at(1) == Some('{') {
                self.parameter_in_double();
            } else {
                self.word.push(c);
                self.i += 1;
                braces += usize::from(c == '{');
                if c == '}' {
                    if (0..braces).any(|n| self.at(n) != Some('}')) {
                        self.give_up();
                    }
                    closed = true;
                    break;
                }
            }
        }
        self.depth -= 1;
        if !closed {
            self.cut_off();
        }
    }

    fn redirection(&mut self, c: char) {
        // `2>`: the number is not a word of the command.
        if self.in_word && !self.quoted && self.word.chars().all(|c| c.is_ascii_digit()) {
            self.word.clear();
            self.in_word = false;
        }
        self.end_word();
        self.i += 1;
        let next = self.at(0);
        self.redirect = Some(if c == '>' {
            if matches!(next, Some('>' | '|')) {
                self.i += 1;
            }
            Redirect::Write
        } else if next == Some('<') {
            self.i += 1;
            match self.at(0) {
                Some('<') => {
                    self.i += 1;
                    Redirect::HereString
                }
                other => {
                    self.i += usize::from(other == Some('-'));
                    return self.end_of_text(other == Some('-'));
                }
            }
        } else {
            Redirect::Read
        });
        // `2>&1`, `>&-`: another stream, not a file.
        if self.at(0) == Some('&') {
            self.i += 1;
            if self.at(0).is_some_and(|c| c.is_ascii_digit() || c == '-') {
                self.i += 1;
                self.redirect = None;
            }
        }
    }

    /// The end word of a here-document: nothing in it is run or filled in, only its quotes go.
    fn end_of_text(&mut self, tabs: bool) {
        while matches!(self.at(0), Some(' ' | '\t')) {
            self.i += 1;
        }
        let (start, mut quoted) = (self.i, false);
        while let Some(c) = self.at(0).filter(|c| !" \t\r\n;&|<>()".contains(*c)) {
            let from = self.i;
            if c == '`' || (c == '$' && self.at(1) == Some('(')) {
                let (word, subs) = (self.word.len(), self.cmd.subs.len());
                if c == '`' { self.substitution(1, '`') } else { self.substitution(2, ')') }
                self.word.truncate(word);
                self.cmd.subs.truncate(subs);
                self.word.extend(&self.src[from..self.i.min(self.src.len())]);
                continue;
            }
            let ansi = c == '$' && self.at(1) == Some('\'');
            if c == '$' && self.at(1) == Some('"') {
                // Bash strips `$` from `<<$"EOF"` while zsh/sh keep it.
                self.suspect = true;
                self.give_up();
                return;
            }
            quoted |= ansi || matches!(c, '\\' | '\'' | '"');
            match c {
                _ if ansi => self.ansi(),
                '\'' => self.single(),
                '"' => {
                    self.i += 1;
                    while let Some(c) = self.at(0).filter(|c| *c != '"') {
                        let escaped = self.at(1).filter(|next| c == '\\' && "\\\"$`".contains(*next));
                        self.word.push(escaped.unwrap_or(c));
                        self.i += 1 + usize::from(escaped.is_some());
                    }
                    self.i += 1;
                }
                '\\' => {
                    self.word.extend(self.at(1));
                    self.i += 2;
                }
                _ => {
                    self.word.push(c);
                    self.i += 1;
                }
            }
        }
        self.in_word = false;
        let end = std::mem::take(&mut self.word).replace(LITERAL, "$");
        if self.i > start {
            self.waiting.push(HereDoc { end, tabs, quoted, at: self.items.len() });
        }
    }

    fn here_documents(&mut self) {
        for doc in std::mem::take(&mut self.waiting) {
            let (start, mut text, mut ended) = (self.i, String::new(), false);
            while !ended && self.i < self.src.len() {
                let line: String = self.src[self.i..].iter().take_while(|c| **c != '\n').collect();
                let from = if doc.tabs { line.trim_start_matches('\t') } else { &line };
                let rest = from.strip_prefix(doc.end.as_str());
                ended = rest.is_some_and(|rest| rest.trim_end_matches('\r').is_empty());
                self.i += line.chars().count() + 1;
                if self.inside && !doc.end.is_empty() && let Some(rest) = rest.filter(|rest| rest.starts_with(')')) {
                    // `EOF)` ends the text in bash, and the bracket closes the `$(` around it. Zsh goes on to a real end.
                    let ends = |line: &[char]| line.iter().skip_while(|c| doc.tabs && **c == '\t').filter(|c| **c != '\r').copied().eq(doc.end.chars());
                    if self.src.get(self.i..).unwrap_or_default().split(|c| *c == '\n').any(ends) {
                        return self.give_up();
                    }
                    self.i -= rest.chars().count() + 1;
                    ended = true;
                }
                if !ended {
                    text.push_str(&line);
                    text.push('\n');
                }
            }
            if ended {
                let subs = if doc.quoted { Vec::new() } else { self.inside_text(&text) };
                self.give(doc.at, if doc.quoted { text } else { unescaped(&text) }, subs);
                continue;
            }
            // No end, or one that only the shell sees: the lines may be commands. A quote in one must not hide the next.
            let lines = if std::mem::replace(&mut self.endless, true) { Vec::new() } else { text.lines().map(String::from).collect() };
            self.give(doc.at, text, lines);
            self.i = start;
            return self.tried();
        }
    }

    /// Hands the text of a here-document to its command, and behind a group to the commands in it.
    fn give(&mut self, at: usize, text: String, subs: Vec<String>) {
        let bracket = at > 0 && self.items.get(at - 1) == Some(&Item::Close);
        let Some(Item::Cmd(cmd)) = self.items.get_mut(at) else { return };
        cmd.subs.extend(subs);
        let alone = cmd.words.is_empty();
        if !(alone && bracket) && !cmd.words.first().is_some_and(|w| CLOSERS.contains(&w.as_str())) {
            if alone {
                // Nobody is there to read it, and zsh prints it into the next command.
                cmd.subs.push(text);
            } else {
                cmd.input = Some(text);
            }
            return;
        }
        // The way back to where the group begins can be long, so it is not gone too often.
        self.tried();
        let (mut from, mut depth) = (at, 0);
        for (i, item) in self.items[..=at].iter().enumerate().rev() {
            let (opened, closed) = match item {
                Item::Open => (1, 0),
                Item::Close => (0, 1),
                Item::Cmd(cmd) => {
                    let words = || cmd.words.iter().map(String::as_str).take_while(|w| KEYWORDS.contains(w) || OPENERS.contains(w) || CLOSERS.contains(w));
                    (words().filter(|w| OPENERS.contains(w)).count(), words().filter(|w| CLOSERS.contains(w)).count())
                }
                Item::TooDeep | Item::Suspect => (0, 0),
            };
            from = i;
            depth = (depth + closed).saturating_sub(opened);
            if i < at && depth == 0 {
                break;
            }
        }
        let has = |item: &Item, names: &[&str]| matches!(item, Item::Cmd(cmd) if cmd.words.iter().any(|w| names.contains(&w.rsplit('/').next().unwrap_or_default())));
        // `while read …` takes the lines itself, unless there is a shell beside it.
        let read = self.items[from..at].iter().any(|item| has(item, &["read", "mapfile", "readarray"]));
        for item in &mut self.items[from..at] {
            let reads = !read || has(item, &SHELLS);
            if let Item::Cmd(cmd) = item && reads && !cmd.piped && cmd.input.is_none() {
                cmd.input = Some(text.clone());
            }
        }
    }

    fn single(&mut self) {
        self.in_word = true;
        self.i += 1;
        while let Some(c) = self.at(0) {
            self.i += 1;
            if c == '\'' {
                if self.dialect == Dialect::PowerShell && self.at(0) == Some('\'') {
                    self.i += 1;
                    self.word.push('\'');
                    continue;
                }
                return;
            }
            self.word.push(if c == '$' { LITERAL } else { c });
        }
        self.cut_off();
    }

    /// `$'…'` with its escapes: letters written as numbers must not hide a command.
    fn ansi(&mut self) {
        self.in_word = true;
        self.i += 2;
        // Bash leaves out what stands behind a zero, and `eval` in zsh does not.
        let (start, mut zero, mut closed) = (self.word.len(), None, false);
        while let Some(c) = self.at(0) {
            self.i += 1;
            match c {
                '\'' => {
                    closed = true;
                    break;
                }
                '$' => self.word.push(LITERAL),
                '\\' => {
                    let Some(next) = self.at(0) else { break };
                    self.i += 1;
                    if next == 'c' {
                        if let Some(op) = self.at(0) {
                            self.i += 1;
                            if op == '\\' && self.at(0).is_some() {
                                self.i += 1;
                            }
                            match op.to_ascii_lowercase() {
                                '@' => zero = zero.or(Some(self.word.len())),
                                'j' => self.word.push('\n'),
                                'i' => self.word.push('\t'),
                                '\'' => self.suspect = true,
                                _ => {}
                            }
                        }
                        continue;
                    }
                    if matches!(next, 'C' | 'M') && self.at(0) == Some('-') {
                        self.suspect = true;
                        self.i += 1;
                        let Some(op) = self.at(0) else { break };
                        // Bash reads `\C-` / `\M-` literally while zsh consumes the operand; a quote here desyncs them.
                        if op == '\'' {
                            self.give_up();
                            return;
                        }
                        self.i += 1;
                        if op == '\\' && let Some(esc) = self.at(0) {
                            self.i += 1;
                            if matches!(esc, 'C' | 'M') && self.at(0) == Some('-') {
                                self.i += 1;
                                if self.at(0) == Some('\'') {
                                    self.give_up();
                                    return;
                                }
                                if self.at(0).is_some() {
                                    self.i += 1;
                                }
                            }
                        } else if next == 'C' {
                            match op.to_ascii_lowercase() {
                                '@' => zero = zero.or(Some(self.word.len())),
                                'j' => self.word.push('\n'),
                                'i' => self.word.push('\t'),
                                _ => {}
                            }
                        }
                        continue;
                    }
                    let (radix, most) = match next {
                        'x' if self.at(0) == Some('{') => {
                            self.i += 1;
                            (16, usize::MAX)
                        }
                        'x' => (16, 2),
                        'u' => (16, 4),
                        'U' => (16, 8),
                        '0'..='7' => (8, 3),
                        _ => {
                            self.word.push(match next {
                                'n' => '\n',
                                't' => '\t',
                                _ => next,
                            });
                            continue;
                        }
                    };
                    if radix == 8 {
                        self.i -= 1;
                    }
                    let digits: String = self.src[self.i..].iter().take(most).take_while(|c| c.is_digit(radix)).collect();
                    self.i += digits.len();
                    if most == usize::MAX && self.at(0) == Some('}') {
                        self.i += 1;
                    }
                    let number = u32::from_str_radix(&digits[digits.len().saturating_sub(8)..], radix).ok();
                    // One byte, whatever stands above it.
                    let number = number.map(|n| if matches!(next, 'u' | 'U') { n } else { n & 0xFF });
                    if number == Some(0) {
                        zero = zero.or(Some(self.word.len()));
                    }
                    if let Some(c) = number.and_then(char::from_u32).filter(|c| *c > SUB) {
                        self.word.push(if c == '$' { LITERAL } else { c });
                    }
                }
                _ => self.word.push(c),
            }
        }
        if !closed {
            self.cut_off();
        }
        if let Some(zero) = zero.filter(|zero| *zero < self.word.len()) {
            self.cmd.subs.push(self.word[start..].replace(LITERAL, "$"));
            self.word.truncate(zero);
        }
    }

    fn double(&mut self) {
        self.in_word = true;
        self.i += 1;
        self.text(Some('"'));
    }

    /// Text in which only substitutions count, to its closing quote or to the end.
    fn text(&mut self, end: Option<char>) {
        let escape = if self.dialect == Dialect::Posix { '\\' } else { '`' };
        while let Some(c) = self.at(0) {
            if Some(c) == end {
                self.i += 1;
                return;
            } else if c == escape {
                match self.at(1) {
                    Some('$') => self.word.push(LITERAL),
                    Some('\n') if escape == '\\' => {}
                    Some(next) if escape == '`' || matches!(next, '"' | '\\' | '`') => self.word.push(next),
                    Some(next) => self.word.extend([c, next]),
                    None => {}
                }
                self.i += 2;
            } else if c == '`' {
                self.substitution(1, '`');
            } else if c == '$' && self.at(1) == Some('(') {
                self.substitution(2, ')');
            } else if self.dialect == Dialect::Posix && c == '$' && self.at(1) == Some('{') {
                if end == Some('"') {
                    self.parameter_in_double();
                } else if self.at(2).is_some_and(|ch| ch.is_whitespace() || ch == '|') {
                    self.suspect = true;
                    self.give_up();
                    return;
                } else {
                    self.word.push(c);
                    self.i += 1;
                }
            } else {
                self.word.push(c);
                self.i += 1;
            }
        }
        if end.is_some() {
            self.cut_off();
        }
    }

    /// PowerShell: `@'` to `'@` over many lines.
    fn here_text(&mut self) {
        self.in_word = true;
        let quote = self.at(1).unwrap_or('\'');
        self.i += 2;
        while let Some(c) = self.at(0) {
            if c == '\n' && self.at(1) == Some(quote) && self.at(2) == Some('@') {
                self.i += 3;
                return;
            }
            self.word.push(if c == '$' && quote == '\'' { LITERAL } else { c });
            self.i += 1;
        }
    }

    fn substitution(&mut self, opening: usize, close: char) {
        self.in_word = true;
        if self.dialect == Dialect::Posix && self.at(0) == Some('$') && self.at(2) == Some('(') && self.arithmetic(3, ')') {
            return self.push(UNKNOWN);
        }
        let start = (self.i + opening).min(self.src.len());
        let end = if close == '`' {
            let mut j = start;
            while j < self.src.len() && self.src[j] != '`' {
                j += if self.src[j] == '\\' { 2 } else { 1 };
            }
            j.min(self.src.len())
        } else {
            self.closing(start)
        };
        let text: String = self.src[start..end].iter().collect();
        if close == '`' && (text.contains("\\`") || text.contains("\\\"")) {
            self.suspect = true;
        }
        self.i = end + 1;
        if let Some(mark) = char::from_u32(SUB_BASE + self.cmd.subs.len() as u32).filter(|_| self.cmd.subs.len() < 4096) {
            self.word.extend([SUB, mark]);
            self.cmd.subs.push(text);
        } else {
            self.suspect = true;
            self.give_up();
        }
    }

    /// Where the `$(` opened just before `start` closes. It is read like any command: a bracket in a here-document, in a
    /// comment or behind the pattern of a `case` closes nothing.
    fn closing(&mut self, start: usize) -> usize {
        let mut inner = Lexer::new(self.src, start, self.dialect, self.tries);
        (inner.depth, inner.inside) = (self.depth + 1, true);
        if inner.depth > DEEPEST {
            inner.give_up();
        }
        inner.run();
        if inner.suspect || inner.saw_case {
            self.suspect = true;
        }
        if inner.deep {
            self.give_up();
        }
        inner.i.min(self.src.len())
    }

    /// The substitutions a shell runs in the text of a here-document.
    fn inside_text(&mut self, text: &str) -> Vec<String> {
        let src: Vec<char> = text.chars().collect();
        let mut inner = Lexer::new(&src, 0, self.dialect, self.tries);
        inner.depth = self.depth;
        inner.text(None);
        if inner.suspect {
            self.suspect = true;
        }
        if inner.deep {
            self.give_up();
        }
        inner.cmd.subs
    }
}

/// The text of a here-document without quotes at its end word, as the command gets it: `\$` is a `$` there.
fn unescaped(text: &str) -> String {
    let (mut done, mut chars) = (String::new(), text.chars().peekable());
    while let Some(c) = chars.next() {
        match chars.next_if(|next| c == '\\' && "$`\\\n".contains(*next)) {
            Some('\n') => {}
            Some(next) => done.push(next),
            None => done.push(c),
        }
    }
    done
}

/// What the variables hold as far as the text tells. A `for` gives one variable several values.
/// Variables in `guessed` hold an assumed value (such as `$TMPDIR`) whose exact runtime path the brake does not know.
#[derive(Clone, Debug, Default)]
pub struct Vars {
    values: HashMap<String, Vec<String>>,
    guessed: HashSet<String>,
}

impl Vars {
    pub fn set(&mut self, name: &str, values: Vec<String>) {
        self.guessed.remove(name);
        self.values.insert(name.to_string(), values);
    }

    /// Sets an assumed value whose exact runtime string is not known for certain (e.g. `$TMPDIR` or `mktemp`).
    pub fn set_guessed(&mut self, name: &str, values: Vec<String>) {
        self.guessed.insert(name.to_string());
        self.values.insert(name.to_string(), values);
    }

    /// The value, when there is just one.
    pub fn one(&self, name: &str) -> Option<&str> {
        self.values.get(name).filter(|v| v.len() == 1).map(|v| v[0].as_str())
    }

    /// Every value `word` can have; the parts nobody knows are `UNKNOWN`. `sub` tells what a substitution prints.
    pub fn expand(&self, word: &str, sub: &dyn Fn(usize) -> Option<String>) -> Vec<String> {
        self.expand_exact(word, &|i| sub(i).map(|s| (s, true))).0
    }

    /// Like `expand`, and also reports whether every variable and substitution used in `word` was known for certain.
    pub fn expand_exact(&self, word: &str, sub: &dyn Fn(usize) -> Option<(String, bool)>) -> (Vec<String>, bool) {
        let chars: Vec<char> = word.chars().collect();
        let mut done = vec![String::new()];
        let mut exact = true;
        let mut i = 0;
        while i < chars.len() {
            let c = chars[i];
            i += 1;
            let values: Vec<String> = match c {
                LITERAL => vec!["$".into()],
                SUB => {
                    let number = chars.get(i).map(|c| (*c as u32).wrapping_sub(SUB_BASE) as usize);
                    i += 1;
                    match number.and_then(sub) {
                        Some((text, ok)) => {
                            exact &= ok;
                            vec![text]
                        }
                        None => {
                            exact = false;
                            vec![UNKNOWN.into()]
                        }
                    }
                }
                '$' => {
                    let (vals, ok) = self.variable(&chars, &mut i, sub);
                    exact &= ok;
                    vals
                }
                _ => vec![c.into()],
            };
            if let [one] = values.as_slice() {
                for text in &mut done {
                    text.push_str(one);
                }
            } else {
                let all = done.len() * values.len();
                done = done.iter().flat_map(|text| values.iter().map(move |v| format!("{text}{v}"))).take(MOST).collect();
                if all > MOST {
                    exact = false;
                    done.push(UNKNOWN.into());
                }
            }
        }
        (done, exact)
    }

    fn variable(&self, chars: &[char], i: &mut usize, sub: &dyn Fn(usize) -> Option<(String, bool)>) -> (Vec<String>, bool) {
        let name_at = |from: usize| -> String { chars[from.min(chars.len())..].iter().take_while(|c| c.is_alphanumeric() || **c == '_').collect() };
        let unknown = || (vec![UNKNOWN.to_string()], false);
        match chars.get(*i) {
            Some('{') => {
                let (mut depth, mut end) = (1, *i + 1);
                while end < chars.len() {
                    match chars[end] {
                        '{' => depth += 1,
                        '}' => depth -= 1,
                        _ => {}
                    }
                    if depth == 0 {
                        break;
                    }
                    end += 1;
                }
                let name = name_at(*i + 1);
                let rest: String = chars[(*i + 1 + name.chars().count()).min(end)..end].iter().collect();
                *i = end + 1;
                let known = self.values.get(&name).cloned();
                let certain = !self.guessed.contains(&name);
                let default = rest.strip_prefix(":-").or_else(|| rest.strip_prefix(":=")).or_else(|| rest.strip_prefix('-'));
                match (known, default) {
                    (Some(values), Some(_)) => (values, certain),
                    (Some(values), None) if rest.is_empty() || rest.starts_with(":?") || rest.starts_with('?') => (values, certain),
                    // It may be set outside, so the default is one of two answers.
                    (None, Some(default)) => {
                        let (mut values, _) = self.expand_exact(default, sub);
                        values.push(UNKNOWN.into());
                        (values, false)
                    }
                    _ => unknown(),
                }
            }
            Some(c) if c.is_alphabetic() || *c == '_' => {
                let mut name = name_at(*i);
                *i += name.chars().count();
                // PowerShell: `$env:NAME`.
                if name.eq_ignore_ascii_case("env") && chars.get(*i) == Some(&':') {
                    name = name_at(*i + 1);
                    *i += 1 + name.chars().count();
                }
                match self.values.get(&name).cloned() {
                    Some(values) => (values, !self.guessed.contains(&name)),
                    None => unknown(),
                }
            }
            Some(c) if c.is_ascii_digit() || "@*#?!$-".contains(*c) => {
                *i += 1;
                unknown()
            }
            _ => (vec!["$".into()], true),
        }
    }
}

/// `a/{b,c}` as the two words the shell makes of it.
pub fn braces(word: &str) -> Vec<String> {
    let mut done = vec![word.to_string()];
    loop {
        let Some((at, (open, close, parts))) = done.iter().enumerate().find_map(|(at, w)| Some((at, brace(w)?))) else { return done };
        if done.len() > MOST {
            return done;
        }
        let word = done.remove(at);
        for (n, part) in parts.into_iter().enumerate() {
            done.insert(at + n, format!("{}{part}{}", &word[..open], &word[close + 1..]));
        }
    }
}

fn brace(word: &str) -> Option<(usize, usize, Vec<String>)> {
    for (open, _) in word.match_indices('{') {
        let (mut depth, mut from, mut parts) = (0, open + 1, Vec::new());
        for (i, c) in word[open..].char_indices().map(|(i, c)| (open + i, c)) {
            match c {
                '{' => depth += 1,
                ',' if depth == 1 => {
                    parts.push(word[from..i].to_string());
                    from = i + 1;
                }
                '}' => {
                    depth -= 1;
                    if depth == 0 {
                        if parts.is_empty() {
                            break;
                        }
                        parts.push(word[from..i].to_string());
                        return Some((open, i, parts));
                    }
                }
                _ => {}
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cmds(src: &str) -> Vec<Cmd> {
        parse(src, Dialect::Posix).into_iter().filter_map(|i| if let Item::Cmd(c) = i { Some(c) } else { None }).collect()
    }

    fn words(src: &str) -> Vec<Vec<String>> {
        cmds(src).into_iter().map(|c| c.words).collect()
    }

    #[test]
    fn quotes_keep_words_together_and_operators_part_commands() {
        assert_eq!(words(r#"git commit -m "a; rm -rf ~/x" && echo 'b | c' | wc -l; ls # rm x"#), [
            vec!["git", "commit", "-m", "a; rm -rf ~/x"],
            vec!["echo", "b | c"],
            vec!["wc", "-l"],
            vec!["ls"],
        ]);
        let piped: Vec<bool> = cmds("a | b || c |& d").iter().map(|c| c.piped).collect();
        assert_eq!(piped, [false, true, false, true]);
        assert_eq!(words("r\\m -r\\\n f $'\\x72m' $'a\\'b'"), [["rm", "-r", "f", "rm", "a'b"]]);
    }

    #[test]
    fn redirections_are_not_words() {
        let all = cmds("make 2>&1 >out.txt 2>>'b c' < in &> all; echo x >&2");
        assert_eq!((all[0].words.join(" "), all[0].writes.clone()), ("make".into(), vec!["out.txt".to_string(), "b c".into(), "all".into()]));
        assert_eq!((all[1].words.join(" "), all[1].writes.len()), ("echo x".into(), 0));
    }

    #[test]
    fn the_text_of_a_here_document_is_no_command() {
        let all = cmds("cat > f <<'EOF' && ls\nrm -rf ~/x $(rm y)\nEOF\npwd");
        assert_eq!(all.iter().map(|c| c.words.join(" ")).collect::<Vec<_>>(), ["cat", "ls", "pwd"]);
        assert!(all.iter().all(|c| c.subs.is_empty()));
        assert!(all[0].input.is_some() && all[1].input.is_none());
        // Without quotes the shell runs what stands in `$(…)`.
        let all = cmds("cat <<-EOF\n\ta $(rm y)\n\tEOF\npwd");
        assert_eq!((all[0].subs.clone(), all[0].input.as_deref(), all[1].words.join(" ")), (vec!["rm y".to_string()], Some("\ta $(rm y)\n"), "pwd".into()));
        assert_eq!(cmds("sh <<< 'rm x'")[0].input.as_deref(), Some("rm x"));
    }

    #[test]
    fn substitutions_are_kept_for_themselves() {
        let all = cmds(r#"echo "$(cat "a)b" | wc)" `date` <(ls)"#);
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].subs, [r#"cat "a)b" | wc"#, "date", "ls"]);
        assert!(parse("(cd x; ls)", Dialect::Posix).starts_with(&[Item::Open]));
    }

    #[test]
    fn variables_hold_what_the_text_says() {
        let mut vars = Vars::default();
        vars.set("D", vec!["/a".into(), "/b".into()]);
        let of = |src: &str| vars.expand(&words(src)[0][1], &|_| None);
        assert_eq!(of("x $D/c"), ["/a/c", "/b/c"]);
        assert_eq!(of("x \"${D}\"'$D'"), ["/a$D", "/b$D"]);
        assert_eq!(of("x $E/c"), ["\0/c"]);
        assert_eq!(of("x ${E:-/z}/c"), ["/z/c", "\0/c"]);
        assert_eq!(of("x ${D%/*}"), ["\0"]);
        assert_eq!(of("x $(date)"), ["\0"]);
        assert_eq!(of("x 5$"), ["5$"]);
    }

    #[test]
    fn braces_become_words() {
        assert_eq!(braces("a/{b,c{1,2}}/d"), ["a/b/d", "a/c1/d", "a/c2/d"]);
        assert_eq!(braces("{x} y"), ["{x} y"]);
    }

    #[test]
    fn powershell_has_its_own_escapes() {
        let all = parse("Remove-Item -Recurse 'C:\\a b' `\n -Force; & 'x''y' @'\nrm $z\n'@", Dialect::PowerShell);
        let Item::Cmd(first) = &all[0] else { panic!() };
        assert_eq!(first.words, ["Remove-Item", "-Recurse", "C:\\a b", "-Force"]);
        let Item::Cmd(second) = &all[1] else { panic!() };
        assert_eq!(second.words[0], "x'y");
    }

    #[test]
    fn broken_text_never_panics() {
        for src in ["'", "\"", "$(", "`", "a \\", "<<", "<<EOF", "${", "$", "((", "))", "a <<'E\nx", "$'\\", "$'\\x", "ż`\\", "&>", "2>&"] {
            for dialect in [Dialect::Posix, Dialect::PowerShell] {
                for item in parse(src, dialect) {
                    if let Item::Cmd(cmd) = item {
                        cmd.words.iter().for_each(|w| drop(Vars::default().expand(w, &|_| None)));
                    }
                }
            }
        }
    }
}
