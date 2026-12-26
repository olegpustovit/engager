use std::fmt::Write;

use super::{
    Doc, Result, Store, V, catalog, compare, fix,
    similarity::{alike, space, trim},
};
use crate::web;

async fn current(store: &mut Store<'_>) -> Result<V> {
    Ok(store.get("guide", "main").await?.ok_or_else(web::missing_row)?.body)
}

fn bullets(s: &str) -> String {
    let lines = s.split('\n').filter(|s| !trim(s).is_empty()).map(|s| format!("- {s}")).collect::<Vec<_>>();
    if lines.is_empty() { "- Nothing yet".into() } else { lines.join("\n") }
}

fn lesson_lines(lessons: &[Doc], kind: &str) -> String {
    let lines = lessons
        .iter()
        .filter(|l| l.body.s("kind") == kind && l.body.get("on").truthy() && !trim(l.body.s("text")).is_empty())
        .map(|l| format!("- {}: {}", l.id, l.body.s("text")))
        .collect::<Vec<_>>();
    if lines.is_empty() { "- Nothing yet".into() } else { lines.join("\n") }
}

pub fn edited(target: &V, proof_edits: Option<i32>) -> bool {
    if let Some(edits) = proof_edits {
        return edits != 0;
    }
    let mine = target.get("mine");
    let draft = target.get("draft").string();
    selected_edit(target, None).is_some()
        || mine.array().unwrap_or(std::slice::from_ref(mine)).iter().filter_map(V::string).any(|s| Some(s) != draft)
}

fn selected_edit(target: &V, proof_edits: Option<i32>) -> Option<&str> {
    if proof_edits.is_some_and(|edits| edits & 1 == 0) {
        return None;
    }
    target.get("reply").string().filter(|reply| Some(*reply) != target.get("draft").string())
}

/// What the user said about a target: the chips they chose, then their own words.
pub fn notes(target: &V) -> Vec<&str> {
    let fb = target.get("fb");
    fb.a("post")
        .iter()
        .chain(fb.a("reply"))
        .chain([fb.get("note")])
        .filter_map(V::string)
        .filter(|note| !trim(note).is_empty())
        .collect()
}

fn feedback(targets: &[Doc]) -> String {
    let mut lines = Vec::new();
    for t in targets {
        let changed = selected_edit(&t.body, t.proof_edits);
        let notes = notes(&t.body).join(". ");
        if t.body.get("learned").truthy() || (changed.is_none() && notes.is_empty()) {
            continue;
        }
        let mut line = format!("- {} ({}): {notes}", t.id, t.body.s("name"));
        if let Some(changed) = changed {
            line.push_str(&format!(
                "\n  - Draft: {}\n  - Changed to: {}",
                t.body.get("draft").as_json(),
                V::from(t.user_text.as_deref().unwrap_or(changed)).as_json()
            ));
        }
        lines.push(line);
    }
    if lines.is_empty() { "None.".into() } else { lines.join("\n") }
}

async fn post_feedback(store: &mut Store<'_>) -> Result<String> {
    let mut lines = String::new();
    crate::db::agent::draft_feedback(store.db, store.owner, |row| {
        let note = V::from(row.note.unwrap_or_default()).as_json();
        let _ = write!(lines, "\n- {} ({}): Reasons: {}. Note: {note}", row.id, row.status, row.reasons.0);
        for (label, words, long) in [("AI wording", row.ai, row.ai_long), ("User wording", row.mine, row.mine_long)] {
            if let Some(words) = words {
                let marker = if long { " [truncated]" } else { "" };
                let _ = write!(lines, "\n  - {label}: {}{marker}", V::from(words).as_json());
            }
        }
    })
    .await?;
    if lines.is_empty() {
        return Ok("None.".into());
    }
    Ok(format!("Use list_edits with kind \"post\" and the id for the full recorded wording.\n{lines}"))
}

pub async fn get(store: &mut Store<'_>, args: &V) -> Result<V> {
    let g = current(store).await?;
    let lessons = store.list("lessons").await?;
    let writing = lesson_lines(&lessons, "write");
    let facts = bullets(g.s("facts"));
    let name = args.s("skill");
    let skill = catalog::SKILLS.iter().find(|skill| skill.name == name).expect("validated skill name");
    let present = if name == "find-engagement" {
        let finding = lesson_lines(&lessons, "find");
        let fb = feedback(&store.list("targets").await?);
        format!(
            "# Current rules for finding posts and replying\n\nEach day: {} posts on X and {} on LinkedIn, from accounts with {} to {} followers.\n\n## Who\n\n{}\n\n## Topics\n\n{}\n\n## Leave out\n\n{}\n\n## Lessons about finding\n\n{finding}\n\n## How replies sound\n\n{}\n\n## Lessons about writing\n\n{writing}\n\n## True things about the author\n\nNever claim anything beyond these.\n\n{facts}\n\n## New feedback\n\n{fb}",
            g.get("x").as_json(),
            g.get("linkedin").as_json(),
            g.get("min").as_json(),
            g.get("max").as_json(),
            g.s("who"),
            bullets(g.s("topics")),
            bullets(g.s("skip")),
            g.s("voice")
        )
    } else {
        let fb = post_feedback(store).await?;
        let own = trim(g.s("own"));
        let own = if own.is_empty() { "Not written down yet. Read a few recent posts before you write." } else { own };
        format!(
            "# Current rules for writing posts\n\n## How the author writes posts\n\n{own}\n\n## Lessons about writing\n\n{writing}\n\n## True things about the author\n\nNever claim anything beyond these.\n\n{facts}\n\n## New feedback\n\n{fb}"
        )
    };
    Ok(V::object([("guide", format!("{present}\n\n---\n\n{}", skill.text).into())]))
}

fn guide_number(text: &str) -> Option<V> {
    let text: String = text.chars().filter(|c| *c != ',' && !space(*c)).collect();
    let n: f64 = if text.is_empty() {
        0.0
    } else if let Some((radix, digits)) = [("0x", 16), ("0X", 16), ("0o", 8), ("0O", 8), ("0b", 2), ("0B", 2)]
        .into_iter()
        .find_map(|(prefix, radix)| text.strip_prefix(prefix).map(|digits| (radix, digits)))
    {
        if digits.is_empty() {
            return None;
        }
        digits.chars().try_fold(0.0, |n, c| Some(n * f64::from(radix) + f64::from(c.to_digit(radix)?)))?
    } else {
        text.parse().ok()?
    };
    (n.is_finite() && n >= 0.0 && n.fract() == 0.0).then(|| V::Num(if n == 0.0 { "0".into() } else { n.to_string() }))
}

pub async fn update(store: &mut Store<'_>, args: &V) -> Result<V> {
    let g = current(store).await?;
    let part = args.s("part");
    let value = trim(args.s("value"));
    let value = if matches!(part, "x" | "linkedin" | "min" | "max") {
        guide_number(value).ok_or_else(|| fix(format!("{part} must be a whole number.")))?
    } else {
        value.into()
    };
    let previous = g.get(part);
    let same = match (&value, previous) {
        (V::Num(a), V::Num(b)) => a.parse::<f64>().ok() == b.parse::<f64>().ok(),
        (V::Str(a), V::Str(b)) => a == b,
        _ => false,
    };
    if same {
        return Ok(V::object([("changed", false.into())]));
    }
    let was = if matches!(previous, V::Null) { "".into() } else { previous.clone() };
    let note = V::object([
        ("was", was.clone()),
        ("by", store.by.into()),
        ("at", store.now.as_str().into()),
        ("why", args.get("why").clone()),
    ]);
    let patch = V::object([
        (part, value),
        ("by", store.by.into()),
        ("updated", store.day.as_str().into()),
        ("log", V::object([(part, note)])),
    ]);
    store.patch("guide", "main", &patch).await?;
    Ok(V::object([("changed", true.into()), ("was", was)]))
}

pub async fn lessons(store: &mut Store<'_>, args: &V) -> Result<V> {
    let all = store.list("lessons").await?;
    let (add, change, learned) = (args.a("add"), args.a("change"), args.a("learned"));
    for lesson in change {
        let id = lesson.s("id");
        let Some(old) = all.iter().find(|l| l.id == id) else {
            let known = all.iter().map(|l| format!("{} \"{}\"", l.id, l.body.s("text"))).collect::<Vec<_>>().join("; ");
            return Err(fix(format!("There is no lesson {id}. Known: {known}")));
        };
        if old.body.s("by") == "me" && !lesson.s("text").is_empty() {
            return Err(fix(format!("Lesson {id} was written by the user. Add a new one instead of rewording it.")));
        }
    }
    if !add.is_empty() && !all.is_empty() {
        let proposed = add.iter().map(|l| l.s("text").to_owned()).collect::<Vec<_>>();
        let duplicate = compare(move || {
            proposed
                .iter()
                .find_map(|text| all.iter().find(|l| alike(l.body.s("text"), text) > 0.8))
                .map(|l| l.body.s("text").to_owned())
        })
        .await?;
        if let Some(text) = duplicate {
            return Err(fix(format!("Almost the same lesson exists: \"{text}\".")));
        }
    }
    let mut ids = Vec::new();
    for lesson in add {
        let id = store.id("l").await?;
        let mut body = lesson.clone();
        body.set("on", true);
        body.set("by", store.by);
        body.set("at", store.now.as_str());
        store.put("lessons", &id, &body).await?;
        ids.push(id.into());
    }
    for lesson in change {
        store.patch("lessons", lesson.s("id"), &lesson.project(&["text", "on"])).await?;
    }
    for id in learned.iter().filter_map(V::string) {
        let patch = V::object([("learned", true.into())]);
        if store.patch("targets", id, &patch).await? {
            continue;
        }
        if !store.patch("drafts", id, &patch).await? {
            return Err(fix(format!(
                "There is no target or draft {id}. Call list_targets or list_edits for current ids."
            )));
        }
        super::drafts::release_media(store, id).await?;
    }
    Ok(V::object([("added", ids.into()), ("changed", change.len().into()), ("learned", learned.len().into())]))
}
