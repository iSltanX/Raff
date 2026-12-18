//! «موضع المطابقة» (3.1, feature 13): where a search phrase falls in an
//! item's full text, so the preview can open on it.
//!
//! The panel holds only the first `PREVIEW_MAX_CHARS` of a row, and the deep
//! search (`search_items`) answers with ids alone. This finds, in the whole
//! text, every place the phrase matches — folded exactly as the search folds
//! it (`storage::normalize_for_search`, the one set of rules: no copy of them
//! here) — and gives each place back in the original text, its tashkeel
//! included, with the sentence and the paragraph around it.
//!
//! Offsets are UTF-16 code units, as JavaScript indexes a string: the panel
//! slices the text it fetched with them as they are.

use serde::Serialize;

/// The most places reported for one item. A phrase found more often than
/// this still reports how often (`total`).
pub const MAX_HITS: usize = 500;

/// One place the phrase matches, `[start, end)` in the text searched.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    pub start: usize,
    pub end: usize,
    /// The sentence around it, for «انسخ الجملة».
    pub sentence: [usize; 2],
    /// The paragraph (the line) around it, for «الصق الفقرة».
    pub paragraph: [usize; 2],
}

/// Where the match was found: the item's own text, a pinned item's name, or
/// the text read in its picture.
#[derive(Serialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    Text,
    Label,
    Ocr,
}

/// What `find` answers.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    /// `None` when the phrase is in none of them.
    pub source: Option<Source>,
    /// The text the hits index into when it is not the item's own: the name
    /// or the picture's text, which the panel does not otherwise have.
    pub context: Option<String>,
    pub hits: Vec<Hit>,
    /// Every match, including those past `MAX_HITS`.
    pub total: usize,
}

impl Found {
    /// Nothing found: no phrase, no match, or no such item.
    pub fn none() -> Self {
        Found {
            source: None,
            context: None,
            hits: Vec::new(),
            total: 0,
        }
    }
}

/// Where `query` falls: in `text` first, else in `label`, else in `ocr`.
pub fn find(text: &str, label: Option<&str>, ocr: Option<&str>, query: &str) -> Found {
    let needle: Vec<char> = crate::storage::normalize_for_search(crate::storage::trim_query(query))
        .chars()
        .collect();
    if needle.is_empty() {
        return Found::none();
    }
    let (hits, total) = hits_for(text, &needle);
    if total > 0 {
        return Found {
            source: Some(Source::Text),
            context: None,
            hits,
            total,
        };
    }
    for (source, extra) in [(Source::Label, label), (Source::Ocr, ocr)] {
        let Some(extra) = extra else { continue };
        let (hits, total) = hits_for(extra, &needle);
        if total > 0 {
            return Found {
                source: Some(source),
                context: Some(extra.to_string()),
                hits,
                total,
            };
        }
    }
    Found::none()
}

/// Every place `query` matches in `text`, in order (at most `MAX_HITS`), and
/// how many there are.
#[cfg(test)]
pub fn hits(text: &str, query: &str) -> (Vec<Hit>, usize) {
    let needle: Vec<char> = crate::storage::normalize_for_search(crate::storage::trim_query(query))
        .chars()
        .collect();
    if needle.is_empty() {
        return (Vec::new(), 0);
    }
    hits_for(text, &needle)
}

fn fold_char(ch: char) -> String {
    let mut buf = [0u8; 4];
    crate::storage::normalize_for_search(ch.encode_utf8(&mut buf))
}

fn hits_for(text: &str, needle: &[char]) -> (Vec<Hit>, usize) {
    let source: Vec<char> = text.chars().collect();
    // The folded text, and for each of its characters the one it came from.
    let mut folded: Vec<char> = Vec::with_capacity(source.len());
    let mut from: Vec<usize> = Vec::with_capacity(source.len());
    let mut vanishes: Vec<bool> = Vec::with_capacity(source.len());
    for (at, &ch) in source.iter().enumerate() {
        let piece = fold_char(ch);
        vanishes.push(piece.is_empty());
        for folded_ch in piece.chars() {
            folded.push(folded_ch);
            from.push(at);
        }
    }
    // UTF-16 offset of every character, and of the end.
    let mut utf16 = Vec::with_capacity(source.len() + 1);
    let mut offset = 0;
    for ch in &source {
        utf16.push(offset);
        offset += ch.len_utf16();
    }
    utf16.push(offset);

    let mut hits = Vec::new();
    let mut total = 0;
    let mut at = 0;
    while needle.len() <= folded.len() && at + needle.len() <= folded.len() {
        if folded[at..at + needle.len()] != *needle {
            at += 1;
            continue;
        }
        total += 1;
        if hits.len() < MAX_HITS {
            let start = from[at];
            let mut end = from[at + needle.len() - 1] + 1;
            // The marks folding dropped after the last letter are that
            // letter's: «موعدُ» is found whole, its damma with it.
            while end < source.len() && vanishes[end] {
                end += 1;
            }
            let sentence = sentence_around(&source, start, end);
            let paragraph = paragraph_around(&source, start, end);
            hits.push(Hit {
                start: utf16[start],
                end: utf16[end],
                sentence: [utf16[sentence.0], utf16[sentence.1]],
                paragraph: [utf16[paragraph.0], utf16[paragraph.1]],
            });
        }
        at += needle.len();
    }
    (hits, total)
}

fn is_line_break(ch: char) -> bool {
    matches!(ch, '\n' | '\r' | '\u{2028}' | '\u{2029}')
}

/// A character that ends a sentence where it stands. A full stop ends one
/// only before a space or the end, so «3.5» and «example.com» stay whole.
fn ends_sentence(source: &[char], at: usize) -> bool {
    match source[at] {
        // The Arabic question mark and full stop, by their code points.
        '!' | '?' | '\u{061F}' | '…' | '。' | '\u{06D4}' => true,
        '.' => source.get(at + 1).is_none_or(|next| next.is_whitespace()),
        ch => is_line_break(ch),
    }
}

/// `[start, end)` trimmed of the spaces at both ends, never past the match.
fn trimmed(
    source: &[char],
    mut start: usize,
    mut end: usize,
    hit: (usize, usize),
) -> (usize, usize) {
    while start < hit.0 && source[start].is_whitespace() {
        start += 1;
    }
    while end > hit.1 && source[end - 1].is_whitespace() {
        end -= 1;
    }
    (start, end)
}

fn sentence_around(source: &[char], start: usize, end: usize) -> (usize, usize) {
    let mut from = start;
    while from > 0 && !ends_sentence(source, from - 1) {
        from -= 1;
    }
    let mut to = end;
    while to < source.len() {
        if is_line_break(source[to]) {
            break;
        }
        if ends_sentence(source, to) {
            to += 1; // the stop is the sentence's
            break;
        }
        to += 1;
    }
    trimmed(source, from, to, (start, end))
}

fn paragraph_around(source: &[char], start: usize, end: usize) -> (usize, usize) {
    let mut from = start;
    while from > 0 && !is_line_break(source[from - 1]) {
        from -= 1;
    }
    let mut to = end;
    while to < source.len() && !is_line_break(source[to]) {
        to += 1;
    }
    trimmed(source, from, to, (start, end))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The text between two UTF-16 offsets, as the panel slices it.
    fn slice(text: &str, from: usize, to: usize) -> String {
        let units: Vec<u16> = text.encode_utf16().collect();
        String::from_utf16(&units[from..to]).unwrap()
    }

    #[test]
    fn a_phrase_with_tashkeel_past_the_preview_is_found_unvowelled_and_given_back_vowelled() {
        let filler = "نص تمهيدي طويل ".repeat(110); // past 1500 characters
        assert!(filler.chars().count() > 1500);
        let text = format!("{filler}واتفق الطرفان على أنّ مَوْعِدُ التَّسْلِيمِ هو 25 ديسمبر.");
        let found = find(&text, None, None, "موعد التسليم");
        assert_eq!(found.source, Some(Source::Text));
        assert_eq!(found.total, 1);
        let hit = &found.hits[0];
        assert!(
            hit.start > 1500,
            "the place is past the preview: {}",
            hit.start
        );
        assert_eq!(slice(&text, hit.start, hit.end), "مَوْعِدُ التَّسْلِيمِ");
        // No stop in the filler: the sentence runs from the start of the text
        // to the stop after the match.
        assert_eq!(slice(&text, hit.sentence[0], hit.sentence[1]), text);
        assert_eq!(slice(&text, hit.paragraph[0], hit.paragraph[1]), text);
    }

    #[test]
    fn three_matches_come_in_the_order_they_stand() {
        let text = "أولًا: البند.\nثانيًا: البَنْد الثاني.\nثالثًا: بند ثالث وبند أخير.";
        let (hits, total) = hits(text, "بند");
        assert_eq!(total, 4);
        let starts: Vec<usize> = hits.iter().map(|hit| hit.start).collect();
        let mut sorted = starts.clone();
        sorted.sort_unstable();
        assert_eq!(starts, sorted);
        assert_eq!(slice(text, hits[1].start, hits[1].end), "بَنْد");
        // «البند» is found after its «ال».
        assert_eq!(slice(text, hits[0].start, hits[0].end), "بند");
    }

    #[test]
    fn the_sentence_and_the_paragraph_around_a_match() {
        let text = "مقدمة قصيرة.\nالجملة الأولى هنا. وموعد التسليم غدًا! وجملة بعدها.\nسطر آخر.";
        let (hits, _) = hits(text, "موعد التسليم");
        let hit = &hits[0];
        assert_eq!(
            slice(text, hit.sentence[0], hit.sentence[1]),
            "وموعد التسليم غدًا!"
        );
        assert_eq!(
            slice(text, hit.paragraph[0], hit.paragraph[1]),
            "الجملة الأولى هنا. وموعد التسليم غدًا! وجملة بعدها."
        );
    }

    #[test]
    fn the_arabic_question_mark_and_full_stop_end_a_sentence() {
        let text = "مقدمة؟ هل موعد التسليم غدًا؟ نعم۔ وبعدها";
        let (hits, _) = hits(text, "موعد");
        assert_eq!(
            slice(text, hits[0].sentence[0], hits[0].sentence[1]),
            "هل موعد التسليم غدًا؟"
        );
    }

    #[test]
    fn a_full_stop_inside_a_number_or_a_link_does_not_end_the_sentence() {
        let text = "Version 3.5 lives at example.com/docs and works.";
        let (hits, _) = hits(text, "lives");
        assert_eq!(slice(text, hits[0].sentence[0], hits[0].sentence[1]), text);
    }

    #[test]
    fn offsets_are_utf16_units_past_an_emoji() {
        let text = "😀 Hello WORLD, hello again";
        let (hits, total) = hits(text, "hello");
        assert_eq!(total, 2);
        // The emoji is two UTF-16 units: «Hello» starts at 3, not 2.
        assert_eq!(hits[0].start, 3);
        assert_eq!(slice(text, hits[0].start, hits[0].end), "Hello");
        assert_eq!(slice(text, hits[1].start, hits[1].end), "hello");
    }

    #[test]
    fn digits_and_alef_forms_fold_as_the_search_folds_them() {
        let text = "رقم الطلب ١٢٣ في إدارة الأمن";
        assert_eq!(hits(text, "123").1, 1);
        assert_eq!(
            slice(
                text,
                hits(text, "123").0[0].start,
                hits(text, "123").0[0].end
            ),
            "١٢٣"
        );
        assert_eq!(hits(text, "اداره").1, 0, "ta marbuta is not folded");
        assert_eq!(hits(text, "ادارة").1, 1);
    }

    #[test]
    fn a_name_or_a_pictures_text_is_where_the_match_came_from_when_the_text_has_none() {
        let found = find("https://example.com", Some("رابط العقد"), None, "العقد");
        assert_eq!(found.source, Some(Source::Label));
        assert_eq!(found.context.as_deref(), Some("رابط العقد"));
        assert_eq!(found.total, 1);

        let found = find("صورة 800×600", None, Some("Invoice total 42"), "invoice");
        assert_eq!(found.source, Some(Source::Ocr));
        assert_eq!(found.hits[0].start, 0);

        let found = find("العقد هنا", Some("العقد"), None, "العقد");
        assert_eq!(found.source, Some(Source::Text), "the text comes first");
        assert_eq!(found.context, None);
    }

    #[test]
    fn nothing_to_find_and_an_empty_query_find_nothing() {
        assert_eq!(find("نص", None, None, "  ").source, None);
        assert_eq!(find("نص", None, None, "غير موجود"), Found::none());
    }

    #[test]
    fn past_the_cap_the_total_still_counts() {
        let text = "a ".repeat(MAX_HITS + 20);
        let (hits, total) = hits(&text, "a");
        assert_eq!(hits.len(), MAX_HITS);
        assert_eq!(total, MAX_HITS + 20);
    }

    #[test]
    fn answers_in_the_names_the_panel_reads() {
        let found = find("one two", None, None, "two");
        let json = serde_json::to_value(&found).unwrap();
        assert_eq!(json["source"], "text");
        assert_eq!(json["hits"][0]["start"], 4);
        assert_eq!(json["hits"][0]["paragraph"][1], 7);
        assert!(json.get("context").is_some());
    }
}
