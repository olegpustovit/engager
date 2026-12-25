use super::letter_number::RANGES;
use std::{cmp::Ordering, collections::HashSet};

pub fn space(c: char) -> bool {
    matches!(c, '\u{9}'..='\u{d}' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}'
        | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

pub fn trim(s: &str) -> &str {
    s.trim_matches(space)
}

fn letter_or_number(c: char) -> bool {
    let c = c as u32;
    RANGES
        .binary_search_by(|&(start, end)| {
            if end < c {
                Ordering::Less
            } else if start > c {
                Ordering::Greater
            } else {
                Ordering::Equal
            }
        })
        .is_ok()
}

fn strip_links(lower: &str) -> String {
    let mut rest = lower;
    let mut text = String::new();
    while let Some(at) = rest.find("http") {
        let after = &rest[at..];
        let link = after.strip_prefix("https:").or_else(|| after.strip_prefix("http:"));
        if let Some(link) = link.filter(|s| s.chars().next().is_some_and(|c| !space(c))) {
            text.push_str(&rest[..at]);
            rest = &link[link.find(space).unwrap_or(link.len())..];
        } else {
            text.push_str(&rest[..at + 4]);
            rest = &rest[at + 4..];
        }
    }
    text.push_str(rest);
    text
}

fn trigrams(text: &str) -> HashSet<(Option<&str>, Option<&str>, Option<&str>)> {
    let words: Vec<_> = text.split(|c| !letter_or_number(c)).filter(|s| !s.is_empty()).collect();
    if words.len() < 3 {
        return words.first().map_or_else(HashSet::new, |&w| HashSet::from([(Some(w), words.get(1).copied(), None)]));
    }
    words.windows(3).map(|w| (Some(w[0]), Some(w[1]), Some(w[2]))).collect()
}

pub fn alike(a: &str, b: &str) -> f64 {
    let a = strip_links(&a.to_lowercase());
    let b = strip_links(&b.to_lowercase());
    let (a, b) = (trigrams(&a), trigrams(&b));
    if a.is_empty() || b.is_empty() {
        return 0.0;
    }
    2.0 * a.intersection(&b).count() as f64 / (a.len() + b.len()) as f64
}

#[cfg(test)]
#[test]
fn similarity_matches_the_prototype() {
    let pairs = [
        ("A useful demo gets the hard part on screen first.", "The useful demo gets the hard part on screen first."),
        ("Für größere Teams ändern sich fünf Dinge", "FÜR GRÖẞERE Teams ändern sich drei Dinge"),
        ("Всё работает, когда меньше лишних шагов", "всё работает когда меньше ручных шагов"),
        ("🚀 Before a demo 👩‍💻 test your own tools", "Before a demo test your own tools 🎉"),
        ("Try https://example.net/a for the full guide", "Try HTTPS://other.net/a for the full guide"),
        ("wordhttp:example ", "word"),
        ("See http: now", "See now"),
        ("φωνή ΜΕΣ φωνή", "φωνή μες φωνή"),
        ("One ²", "One ²"),
        ("İstanbul", "i"),
        ("a\u{0345}b c d", "a b c d"),
        ("one one one one", "one one one"),
        ("😀 https://example.net/a", "😀 https://example.net/b"),
        ("Same two words", "Two words"),
    ];
    let source = include_str!("../../prototype/mcp/engager.mjs");
    let proto = source.split_once("const words=s=>").unwrap().1.split_once("async function settle").unwrap().0;
    let data = super::value::Value::from(
        pairs.iter().map(|&(a, b)| super::value::Value::from(vec![a.into(), b.into()])).collect::<Vec<_>>(),
    );
    let script = format!("const words=s=>{proto}\nfor (const [a,b] of {}) console.log(alike(a,b));", data.as_json());
    let result =
        std::process::Command::new("node").args(["-e", &script]).output().expect("Node runs the prototype comparison");
    assert!(result.status.success());
    let expected = std::str::from_utf8(&result.stdout)
        .unwrap()
        .lines()
        .map(|line| line.parse::<f64>().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(pairs.len(), expected.len());
    for ((a, b), expected) in pairs.into_iter().zip(expected) {
        assert_eq!(alike(a, b), expected, "{a:?}, {b:?}");
    }
}
