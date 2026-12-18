//! «لصق محوَّلًا» (phase 10, Sultan's decisions of 2026-12-02): the seven
//! transforms ⌃⏎ offers in the panel. Each turns the item's full text into
//! the text that is pasted, as plain text; the stored item never changes.
//!
//! `transformText` in logic.js draws the same lines for the six that need no
//! keyboard tables, and decides from them which ones the menu offers. Both
//! sides are held to tests/fixtures/arabic-transforms-vectors.json.

use super::keyboard::LayoutMap;

/// One transform, by the id the panel sends (`transform` in `paste_item`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Transform {
    /// «بلا تشكيل»: harakat and their kin, and tatweel between two letters.
    Tashkeel,
    /// «بلا تطويل»: tatweel between two letters; the harakat stay.
    Tatweel,
    /// «بأرقام لاتينية»: ٠–٩ and ۰–۹ to 0–9, and ٫ ٬ ٪ to . , %.
    LatinDigits,
    /// «بأرقام هندية»: 0–9 to ٠–٩, but not in a Latin word, a link or an
    /// address, nor a number right after a Latin word («iPhone 15»).
    HindiDigits,
    /// «بلا علامات الاتجاه الخفية»: the direction marks, embeddings and isolates.
    BidiMarks,
    /// «بترتيب لا ينقلب»: each line with Arabic in it isolated in its own
    /// direction, so pasted into a line of the other it keeps its order.
    Steady,
    /// «بتصحيح التخطيط»: what was typed on the other keyboard layout.
    Layout,
}

impl Transform {
    pub const ALL: [Self; 7] = [
        Self::Tashkeel,
        Self::Tatweel,
        Self::LatinDigits,
        Self::HindiDigits,
        Self::BidiMarks,
        Self::Steady,
        Self::Layout,
    ];

    /// The id logic.js knows it by.
    pub fn id(self) -> &'static str {
        match self {
            Self::Tashkeel => "tashkeel",
            Self::Tatweel => "tatweel",
            Self::LatinDigits => "latin-digits",
            Self::HindiDigits => "hindi-digits",
            Self::BidiMarks => "bidi-marks",
            Self::Steady => "steady",
            Self::Layout => "layout",
        }
    }

    pub fn from_id(id: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|t| t.id() == id)
    }
}

/// The text `t` turns `text` into. `Layout` needs the keyboard tables; with
/// none, the text is returned as it is.
pub fn apply(t: Transform, text: &str, layout: Option<&LayoutMap>) -> String {
    match t {
        Transform::Tashkeel => without_tashkeel(text),
        Transform::Tatweel => without_tatweel(text),
        Transform::LatinDigits => latin_digits(text),
        Transform::HindiDigits => hindi_digits(text),
        Transform::BidiMarks => text.chars().filter(|&c| !is_bidi_mark(c)).collect(),
        Transform::Steady => steady(text),
        Transform::Layout => layout.map_or_else(|| text.to_string(), |map| map.convert(text)),
    }
}

const TATWEEL: char = '\u{0640}';

/// Arabic letters: what a tatweel joins, and what makes a line Arabic. No
/// marks, digits, punctuation or tatweel; the presentation forms count.
pub(crate) fn is_arabic_letter(c: char) -> bool {
    matches!(c,
        '\u{0620}'..='\u{063F}'
            | '\u{0641}'..='\u{064A}'
            | '\u{066E}'..='\u{066F}'
            | '\u{0671}'..='\u{06D3}'
            | '\u{06D5}'
            | '\u{06EE}'..='\u{06EF}'
            | '\u{06FA}'..='\u{06FC}'
            | '\u{06FF}'
            | '\u{0750}'..='\u{077F}'
            | '\u{08A0}'..='\u{08C9}'
            | '\u{FB50}'..='\u{FD3D}'
            | '\u{FD50}'..='\u{FDC7}'
            | '\u{FDF0}'..='\u{FDFB}'
            | '\u{FE80}'..='\u{FEFC}')
}

/// What «بلا تشكيل» drops besides tatweel — combining marks only: the
/// harakat (U+064B–U+0652) and their relatives (U+0656–U+065E), the
/// superscript alef (U+0670) and the Quranic annotation marks.
///
/// The combining madda and hamzas (U+0653–U+0655, U+065F) stay: in
/// decomposed text they are how أ إ آ are spelled. So do the Quranic signs
/// that are symbols (۝ ۞ ۩) and the small waw and yeh.
fn is_tashkeel(c: char) -> bool {
    matches!(c,
        '\u{064B}'..='\u{0652}'
            | '\u{0656}'..='\u{065E}'
            | '\u{0670}'
            | '\u{06D6}'..='\u{06DC}'
            | '\u{06DF}'..='\u{06E4}'
            | '\u{06E7}'..='\u{06E8}'
            | '\u{06EA}'..='\u{06ED}')
}

/// Every mark that sits on a letter, kept or not: looked past when asking
/// what a tatweel stands between.
fn is_arabic_mark(c: char) -> bool {
    is_tashkeel(c) || matches!(c, '\u{0610}'..='\u{061A}' | '\u{0653}'..='\u{0655}' | '\u{065F}')
}

/// Which tatweels join two letters (Sultan, 2026-12-02): only those go. One
/// at the end of a word stays, as in «هـ» (the Hijri year) and «صـ» (page),
/// where it is what gives the letter its shape; so does one on its own.
fn joining_tatweels(chars: &[char]) -> Vec<bool> {
    let passes = |c: char| c == TATWEEL || is_arabic_mark(c);
    let mut after_letter = vec![false; chars.len()];
    let mut letter = false;
    for (i, &c) in chars.iter().enumerate() {
        after_letter[i] = letter;
        if !passes(c) {
            letter = is_arabic_letter(c);
        }
    }
    let mut joining = vec![false; chars.len()];
    let mut letter = false;
    for (i, &c) in chars.iter().enumerate().rev() {
        if c == TATWEEL {
            joining[i] = after_letter[i] && letter;
        }
        if !passes(c) {
            letter = is_arabic_letter(c);
        }
    }
    joining
}

/// «بلا تشكيل» (IMP-06, generalised in phase 10): the marks and the joining
/// tatweel go. Letters, digits, punctuation and every other script stay.
pub fn without_tashkeel(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let joining = joining_tatweels(&chars);
    chars
        .iter()
        .zip(joining)
        .filter(|&(&c, join)| !join && !is_tashkeel(c))
        .map(|(&c, _)| c)
        .collect()
}

/// «بلا تطويل»: the joining tatweel alone.
pub fn without_tatweel(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let joining = joining_tatweels(&chars);
    chars
        .iter()
        .zip(joining)
        .filter(|&(_, join)| !join)
        .map(|(&c, _)| c)
        .collect()
}

fn latin_digits(text: &str) -> String {
    text.chars()
        .map(|c| match c {
            '\u{0660}'..='\u{0669}' => char::from(b'0' + (c as u32 - 0x0660) as u8),
            '\u{06F0}'..='\u{06F9}' => char::from(b'0' + (c as u32 - 0x06F0) as u8),
            '\u{066B}' => '.',
            '\u{066C}' => ',',
            '\u{066A}' => '%',
            _ => c,
        })
        .collect()
}

fn is_line_break(c: char) -> bool {
    matches!(
        c,
        '\n' | '\r' | '\u{0B}' | '\u{0C}' | '\u{85}' | '\u{2028}' | '\u{2029}'
    )
}

/// «بأرقام هندية», a word (a run without white space) at a time:
/// - A word with a Latin letter in it stays: «H2O», «mp3», a link, an address.
/// - A number right after a Latin word stays: «iPhone 15», «Windows 11» — it
///   is part of the name (Sultan, 2026-12-02). Right after means across
///   spaces alone, not a comma or a line; and a word is two letters or more,
///   so «3 x 4» is a product, not a name.
/// - Elsewhere the digits become ٠–٩, a point between digits ٫ when the
///   number has one (a version «7.0.3» or an address keeps its points), a
///   comma before three digits ٬, and % after a digit ٪.
fn hindi_digits(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len() * 2);
    let mut after_latin_word = false;
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if c.is_whitespace() {
            if is_line_break(c) {
                after_latin_word = false;
            }
            out.push(c);
            i += 1;
            continue;
        }
        let start = i;
        while i < chars.len() && !chars[i].is_whitespace() {
            i += 1;
        }
        let word = &chars[start..i];
        let latin = word.iter().filter(|c| c.is_ascii_alphabetic()).count();
        if latin > 0 || (after_latin_word && word[0].is_ascii_digit()) {
            out.extend(word);
        } else {
            to_hindi(word, &mut out);
        }
        after_latin_word = latin >= 2 && word[word.len() - 1].is_ascii_alphabetic();
    }
    out
}

fn to_hindi(word: &[char], out: &mut String) {
    let digit = |k: usize| word.get(k).is_some_and(|c| c.is_ascii_digit());
    // A keycap emoji is a digit, then U+FE0F or U+20E3 («1», U+FE0F, U+20E3):
    // it stays whole (RA-019).
    let keycap = |k: usize| {
        word.get(k + 1)
            .is_some_and(|c| matches!(c, '\u{FE0F}' | '\u{20E3}'))
    };
    for (k, &c) in word.iter().enumerate() {
        out.push(match c {
            '0'..='9' if keycap(k) => c,
            '0'..='9' => char::from_u32(0x0660 + (c as u32 - '0' as u32)).unwrap_or(c),
            '.' if k > 0 && digit(k - 1) && digit(k + 1) && points_in_number(word, k) == 1 => {
                '\u{066B}'
            }
            ',' if k > 0 && digit(k - 1) && (1..=3).all(|d| digit(k + d)) && !digit(k + 4) => {
                '\u{066C}'
            }
            '%' if k > 0 && digit(k - 1) => '\u{066A}',
            _ => c,
        });
    }
}

/// How many points the number around `at` has: digits, points and commas.
fn points_in_number(word: &[char], at: usize) -> usize {
    let part = |c: &char| c.is_ascii_digit() || *c == '.' || *c == ',';
    let start = word[..at]
        .iter()
        .rposition(|c| !part(c))
        .map_or(0, |p| p + 1);
    let end = word[at..]
        .iter()
        .position(|c| !part(c))
        .map_or(word.len(), |p| at + p);
    word[start..end].iter().filter(|&&c| c == '.').count()
}

/// The marks that steer direction without showing: ALM, LRM and RLM, the
/// embeddings and overrides, and the isolates. ZWJ and ZWNJ are not among
/// them: they change how letters and emoji join.
fn is_bidi_mark(c: char) -> bool {
    matches!(c, '\u{061C}' | '\u{200E}' | '\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}')
}

const RLM: char = '\u{200F}';
const LRM: char = '\u{200E}';
const RLI: char = '\u{2067}';
const LRI: char = '\u{2066}';
const PDI: char = '\u{2069}';

fn is_rtl_letter(c: char) -> bool {
    is_arabic_letter(c)
        || matches!(c, '\u{05D0}'..='\u{05EA}' | '\u{05EF}'..='\u{05F2}' | '\u{FB1D}' | '\u{FB1F}'..='\u{FB28}' | '\u{FB2A}'..='\u{FB4F}')
}

fn in_rtl_block(c: char) -> bool {
    matches!(c, '\u{0590}'..='\u{08FF}' | '\u{FB1D}'..='\u{FDFF}' | '\u{FE70}'..='\u{FEFF}')
}

/// «بترتيب لا ينقلب», a line at a time (an isolate ends with its line).
fn steady(text: &str) -> String {
    text.split('\n')
        .map(steady_line)
        .collect::<Vec<_>>()
        .join("\n")
}

/// A line with Arabic in it goes between a mark and an isolate of the
/// direction most of its letters read in, Arabic winning a tie: the mark
/// sets the line's direction where the field guesses it from the first
/// letter, the isolate keeps its order inside a line of the other direction.
/// A line wrapped so already is left as it is; so is one with no Arabic.
fn steady_line(line: &str) -> String {
    let (body, end) = match line.strip_suffix('\r') {
        Some(body) => (body, "\r"),
        None => (line, ""),
    };
    let opens = |mark: char, isolate: char| {
        let mut chars = body.chars();
        chars.next() == Some(mark) && chars.next() == Some(isolate)
    };
    let wrapped = (opens(RLM, RLI) || opens(LRM, LRI)) && body.ends_with(PDI);
    if wrapped || !body.chars().any(is_arabic_letter) {
        return line.to_string();
    }
    let rtl = body.chars().filter(|&c| is_rtl_letter(c)).count();
    let ltr = body
        .chars()
        .filter(|&c| c.is_alphabetic() && !in_rtl_block(c))
        .count();
    let (mark, isolate) = if rtl >= ltr { (RLM, RLI) } else { (LRM, LRI) };
    format!("{mark}{isolate}{body}{PDI}{end}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(serde::Deserialize)]
    struct Vector {
        transform: String,
        input: String,
        expected: String,
        note: String,
        latin: Option<String>,
        arabic: Option<String>,
    }

    #[derive(serde::Deserialize)]
    struct Fixture {
        vectors: Vec<Vector>,
    }

    fn vectors() -> Vec<Vector> {
        let fixture: Fixture = serde_json::from_str(include_str!(
            "../../tests/fixtures/arabic-transforms-vectors.json"
        ))
        .expect("the shared vectors parse");
        fixture.vectors
    }

    /// The vectors logic.js is tested against too (tests/arabic-transforms.test.mjs).
    #[test]
    fn every_shared_vector_holds() {
        let mut failures = Vec::new();
        for v in vectors().iter().filter(|v| v.transform != "layout") {
            let t = Transform::from_id(&v.transform).expect("a known id");
            let got = apply(t, &v.input, None);
            if got != v.expected {
                failures.push(format!(
                    "{} «{}»: {:?} → {:?}, wanted {:?}",
                    v.transform, v.note, v.input, got, v.expected
                ));
            }
        }
        assert!(
            failures.is_empty(),
            "{} failed:\n{}",
            failures.len(),
            failures.join("\n")
        );
    }

    /// The layout vectors name the two layouts they were typed on; macOS
    /// ships both, so the tables come from the system as they do at paste.
    #[test]
    fn every_shared_layout_vector_holds() {
        let mut failures = Vec::new();
        for v in vectors().iter().filter(|v| v.transform == "layout") {
            let (latin, arabic) = (v.latin.as_deref().unwrap(), v.arabic.as_deref().unwrap());
            let map = super::super::keyboard::map_for_ids(latin, arabic)
                .unwrap_or_else(|| panic!("{latin} and {arabic} are installed"));
            let got = apply(Transform::Layout, &v.input, Some(&map));
            if got != v.expected {
                failures.push(format!(
                    "{arabic} «{}»: {:?} → {:?}, wanted {:?}",
                    v.note, v.input, got, v.expected
                ));
            }
        }
        assert!(
            failures.is_empty(),
            "{} failed:\n{}",
            failures.len(),
            failures.join("\n")
        );
    }

    #[test]
    fn the_ids_are_the_panels() {
        let ids: Vec<_> = Transform::ALL.iter().map(|t| t.id()).collect();
        assert_eq!(
            ids,
            [
                "tashkeel",
                "tatweel",
                "latin-digits",
                "hindi-digits",
                "bidi-marks",
                "steady",
                "layout"
            ]
        );
        for t in Transform::ALL {
            assert_eq!(Transform::from_id(t.id()), Some(t));
        }
        assert_eq!(Transform::from_id("bare"), None);
        assert_eq!(Transform::from_id(""), None);
        let js = include_str!("../../src/js/logic.js");
        for id in ids {
            assert!(
                js.contains(&format!("transform('{id}'")),
                "logic.js offers {id}"
            );
        }
    }

    /// Without the tables the layout transform changes nothing, rather than
    /// guessing at a keyboard.
    #[test]
    fn no_tables_no_layout_change() {
        assert_eq!(apply(Transform::Layout, "hgsghl", None), "hgsghl");
    }

    /// IMP-06, as published: harakat and their kin go; the words stay.
    #[test]
    fn bare_text_keeps_the_letters_and_drops_the_tashkeel() {
        assert_eq!(without_tashkeel("مُحَمَّدٌ"), "محمد");
        assert_eq!(without_tashkeel("الســـلام عليكم"), "السلام عليكم");
        assert_eq!(without_tashkeel("رَحْمَٰن"), "رحمن", "the superscript alef too");
        let untouched = "Rust 1.96، والأرقام ١٢٣، و«علامات» — ok?";
        assert_eq!(without_tashkeel(untouched), untouched);
    }

    /// Phase 10 (Sultan, 2026-12-02): the tatweel that ends a word stays —
    /// «١٤٤٧هـ» was pasted as «١٤٤٧ه» before.
    #[test]
    fn a_word_final_tatweel_stays_in_both() {
        for text in ["١٤٤٧هـ", "صـ ١٢", "ـ", "كتبـــ"] {
            assert_eq!(without_tashkeel(text), text);
            assert_eq!(without_tatweel(text), text);
        }
        assert_eq!(without_tatweel("بـسـم ١٤٤٧هـ"), "بسم ١٤٤٧هـ");
    }

    /// A long text costs one pass, not a pass per character.
    #[test]
    fn a_long_text_is_one_pass() {
        let text = "الســلامُ 123 iPhone 15\n".repeat(20_000);
        let started = std::time::Instant::now();
        for t in Transform::ALL {
            let _ = apply(t, &text, None);
        }
        assert!(
            started.elapsed() < std::time::Duration::from_secs(2),
            "{:?}",
            started.elapsed()
        );
    }
}
