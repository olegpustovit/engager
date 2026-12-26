use super::{
    Doc, Result, Store, V, fix, guide,
    link::{self, Link},
    similarity::trim,
    tracking::{cursor, date, page},
};
use crate::db::{agent as sql, docs as documents};
use std::collections::HashMap;

/// Older entries of a target's status history are dropped.
const HISTORY: usize = 50;

fn missing(id: &str) -> super::Error {
    fix(format!("There is no target {id}. Call list_targets for current ids."))
}

async fn find(store: &mut Store<'_>, id: &str) -> Result<Doc> {
    store.get("targets", id).await?.ok_or_else(|| missing(id))
}

fn whole(text: &str, field: &str) -> Result<()> {
    let text = trim(text).as_bytes();
    for ending in ["see more", "show more", "read more"] {
        if text[text.len().saturating_sub(ending.len())..].eq_ignore_ascii_case(ending.as_bytes()) {
            return Err(fix(format!(
                "{field} ends with \"{ending}\", so the post is cut off. Expand it and send all of it, or leave text out and send summary."
            )));
        }
    }
    Ok(())
}

fn write_error(id: &str, error: super::Error) -> super::Error {
    match error {
        super::Error::Db(e) if e.constraint() == Some("docs_body") => {
            fix(format!("Target {id} is too large. A document can be at most 256 KB."))
        }
        super::Error::Db(e) if e.sqlstate() == Some("22P05") => {
            fix(format!("Target {id} contains a character PostgreSQL cannot store."))
        }
        other => other,
    }
}

/// The saved targets among these links, by key. It compares keys, so links saved in another spelling count too.
async fn saved(store: &mut Store<'_>, links: &[Link]) -> Result<HashMap<String, String>> {
    let mut found = HashMap::new();
    sql::target_urls(store.db, store.owner, |row| {
        if let Some(saved) = link::parse(row.url)
            && links.iter().any(|link| link.key == saved.key)
        {
            found.entry(saved.key).or_insert_with(|| row.id.to_owned());
        }
    })
    .await?;
    Ok(found)
}

async fn last_number(store: &mut Store<'_>, day: &str, platform: &str) -> Result<i64> {
    let mut n = 0;
    documents::target_number(store.db, store.owner, day, platform, |row| n = row.n).await?;
    Ok(n)
}

fn history(target: &V, status: &str, note: &str, store: &Store<'_>) -> V {
    let mut history = target.a("history").to_vec();
    let mut entry = V::object([
        ("status", status.into()),
        ("was", target.get("status").clone()),
        ("by", store.by.into()),
        ("at", store.now.as_str().into()),
    ]);
    if !note.is_empty() {
        entry.set("note", note);
    }
    history.push(entry);
    history.drain(..history.len().saturating_sub(HISTORY));
    history.into()
}

pub async fn add(store: &mut Store<'_>, args: &V) -> Result<V> {
    let targets = args.a("targets");
    let today = store.day.clone();
    let batch = args.get("day").string().unwrap_or(&today);
    if !date(batch) {
        return Err(fix("day must be a date in YYYY-MM-DD format."));
    }
    let mut links = Vec::with_capacity(targets.len());
    for (i, t) in targets.iter().enumerate() {
        links.push(
            link::parse(t.s("url")).ok_or_else(|| fix(format!("targets[{i}].url is not a link to X or LinkedIn.")))?,
        );
        if t.get("day").string().is_some_and(|day| !date(day)) {
            return Err(fix(format!("targets[{i}].day must be a date in YYYY-MM-DD format.")));
        }
        whole(t.s("text"), &format!("targets[{i}].text"))?;
        if ["text", "summary", "why"].into_iter().all(|field| trim(t.s(field)).is_empty()) {
            return Err(fix(format!(
                "targets[{i}] needs the text of the post. When you cannot get all of it, send summary."
            )));
        }
    }
    let mut known = saved(store, &links).await?;
    let mut numbers = HashMap::new();
    let (mut added, mut already, mut all, mut bare) = (Vec::new(), Vec::new(), Vec::new(), Vec::new());
    for (t, link) in targets.iter().zip(links) {
        if let Some(id) = known.get(&link.key) {
            already.push(t.s("url").into());
            all.push(V::object([("id", id.as_str().into()), ("url", link.url.into()), ("added", false.into())]));
            continue;
        }
        let day = t.get("day").string().unwrap_or(batch);
        let status = t.get("status").string().unwrap_or("todo");
        let pl = link.platform;
        let mut n = match numbers.get(&(day, pl)) {
            Some(n) => *n,
            None => last_number(store, day, pl).await?,
        };
        let id = loop {
            n += 1;
            let id = format!("{day}-{pl}-{n:02}");
            if store.get("targets", &id).await?.is_none() {
                break id;
            }
        };
        numbers.insert((day, pl), n);
        let text = t.s("text");
        let text = if trim(text).is_empty() { "" } else { text };
        let mut body = V::object([
            ("day", day.into()),
            ("n", n.into()),
            ("plat", pl.into()),
            ("name", t.get("name").clone()),
            ("handle", t.s("handle").into()),
            ("role", t.s("role").into()),
            ("fol", t.get("followers").clone()),
            ("url", link.url.as_str().into()),
            ("posted", t.s("posted").into()),
            ("text", text.into()),
            ("summary", trim(t.s("summary")).into()),
            ("why", t.s("why").into()),
            ("draft", t.get("reply").clone()),
            ("reply", V::Null),
            ("status", status.into()),
            ("by", store.by.into()),
        ]);
        if status != "todo" {
            let history = history(&V::Null, status, "", store);
            body.set("history", history);
        }
        store.put("targets", &id, &body).await.map_err(|e| write_error(&id, e))?;
        added.push(id.as_str().into());
        if text.is_empty() {
            bare.push(id.as_str().into());
        }
        all.push(V::object([("id", id.as_str().into()), ("url", link.url.into()), ("added", true.into())]));
        known.insert(link.key, id);
    }
    let mut result = V::object([("added", added.into()), ("already_saved", already.into()), ("targets", all.into())]);
    if !bare.is_empty() {
        result.set("needs_text", bare);
    }
    Ok(result)
}

fn brief(id: &str, body: &V, proof_edits: Option<i32>, user_text: Option<&str>) -> V {
    let mut short =
        body.project(&["day", "status", "url", "name", "handle", "role", "posted", "why", "draft", "fb", "learned"]);
    short.set("id", id);
    short.set("platform", body.s("plat"));
    short.set("followers", body.get("fol").clone());
    short.set("summary", body.s("summary"));
    short.set("reply", body.get("reply").clone());
    short.set("edited_by_user", guide::edited(body, proof_edits));
    if let Some(user_text) = user_text {
        short.set("user_text", user_text);
    }
    short.set("feedback", guide::notes(body).into_iter().map(V::from).collect::<Vec<_>>());
    short
}

pub async fn list(store: &mut Store<'_>, args: &V) -> Result<V> {
    let (before, limit) = cursor(args)?;
    let day = args.get("day").string();
    if day.is_some_and(|d| !date(d)) {
        return Err(fix("day must be a date in YYYY-MM-DD format."));
    }
    let mut list = Vec::new();
    sql::targets(
        store.db,
        store.owner,
        args.get("status").string(),
        day,
        args.get("platform").string(),
        before,
        limit + 1,
        args.get("needs").string(),
        |row| {
            if let Some(body) = V::parse(row.body.0) {
                let mut short = brief(row.id, &body, row.proof_edits, row.user_text);
                let text = body.s("text");
                let mut units = 0;
                let end = text.char_indices().find_map(|(i, c)| {
                    units += c.len_utf16();
                    (units > 360).then_some(i)
                });
                short.set("text", &text[..end.unwrap_or(text.len())]);
                short.set("text_length", text.encode_utf16().count());
                list.push(short);
            }
        },
    )
    .await?;
    Ok(page("targets", list, limit as usize))
}

pub async fn get(store: &mut Store<'_>, args: &V) -> Result<V> {
    let Doc { id, body, proof_edits, user_text } = find(store, args.s("id")).await?;
    let mut target = brief(&id, &body, proof_edits, user_text.as_deref());
    target.set("text", body.s("text"));
    target.set("done_at", body.get("doneAt").clone());
    target.set("replied_url", body.get("replyUrl").clone());
    target.set("written_by", body.get("by").clone());
    target.set("history", body.a("history").to_vec());
    Ok(V::object([("target", target)]))
}

pub async fn update(store: &mut Store<'_>, args: &V) -> Result<V> {
    let id = args.s("id");
    let Doc { body: target, proof_edits, .. } = find(store, id).await?;
    if let Some(text) = args.get("text").string() {
        if trim(text).is_empty() {
            return Err(fix(format!("Target {id}: text is empty. Leave it out to keep what is saved.")));
        }
        whole(text, &format!("Target {id} text"))?;
    }
    let summary = args.get("summary").string().map(trim);
    if summary == Some("") {
        return Err(fix(format!("Target {id}: summary is empty. Leave it out to keep what is saved.")));
    }
    let mut patch = args.project(&["why"]);
    if let Some(reply) = args.get("reply").string() {
        patch.set("draft", reply);
        if !matches!(target.get("proof"), V::Null)
            && (target.s("draft") != reply || target.get("reply").string().is_some_and(|s| s != reply))
        {
            patch.set("proof", V::Null);
        }
        if !matches!(target.get("reply"), V::Null) {
            patch.set("reply", V::Null);
        }
    }
    let suggests = patch.fields().is_some_and(|fields| !fields.is_empty());
    if suggests {
        if target.s("status") != "todo" {
            return Err(fix(format!("Target {id} is not todo. Only todo targets can get a new reply or why.")));
        }
        if guide::edited(&target, proof_edits) {
            return Err(fix(format!("The user edited the reply for target {id}. Leave their reply as it is.")));
        }
        patch.set("by", store.by);
    }
    patch.overlay(args.project(&["name", "handle", "role", "posted", "text"]));
    if let Some(summary) = summary {
        patch.set("summary", summary);
    }
    if let Some(followers) = args.field("followers") {
        patch.set("fol", followers.clone());
    }
    let (mut day, mut pl) = (target.s("day"), target.s("plat"));
    if let Some(new) = args.get("day").string() {
        if !date(new) {
            return Err(fix("day must be a date in YYYY-MM-DD format."));
        }
        day = new;
        patch.set("day", day);
    }
    if let Some(url) = args.get("url").string() {
        let link = link::parse(url).ok_or_else(|| fix("url is not a link to X or LinkedIn."))?;
        // A target may already share its own link with a duplicate, so only a new link is checked.
        if link::parse(target.s("url")).is_none_or(|old| old.key != link.key)
            && let Some(other) = saved(store, std::slice::from_ref(&link)).await?.get(&link.key)
        {
            return Err(fix(format!("Target {other} already has this link.")));
        }
        pl = link.platform;
        patch.set("plat", pl);
        patch.set("url", link.url);
    }
    if patch.fields().is_none_or(|fields| fields.is_empty()) {
        return Err(fix("Send at least one field to change."));
    }
    if (day, pl) != (target.s("day"), target.s("plat")) {
        // The number orders a day's posts, so it has to be free on the new day.
        patch.set("n", last_number(store, day, pl).await? + 1);
    }
    store.patch("targets", id, &patch).await.map_err(|e| write_error(id, e))?;
    Ok(V::object([("updated", id.into())]))
}

fn unique(args: &V) -> Vec<&str> {
    let mut ids = Vec::new();
    for id in args.a("ids").iter().filter_map(V::string) {
        if !ids.contains(&id) {
            ids.push(id);
        }
    }
    ids
}

pub async fn set_status(store: &mut Store<'_>, args: &V) -> Result<V> {
    let (ids, status, note) = (unique(args), args.s("status"), trim(args.s("note")));
    let (url, at) = (args.get("replied_url").string(), args.get("replied_at").string());
    if status != "done" && (url.is_some() || at.is_some()) {
        return Err(fix("replied_url and replied_at go with status done."));
    }
    if at.is_some_and(|at| !time(at)) {
        return Err(fix("replied_at must be a date, YYYY-MM-DD, or a UTC time such as 2026-01-31T09:30:00Z."));
    }
    if url.is_some() && ids.len() != 1 {
        return Err(fix("replied_url belongs to one target. Send it with one id."));
    }
    let link = match url {
        Some(url) => Some(link::parse(url).ok_or_else(|| fix("replied_url is not a link to X or LinkedIn."))?),
        None => None,
    };
    let (mut updated, mut not_found, mut unchanged) = (Vec::new(), Vec::new(), Vec::new());
    for id in ids {
        let Some(Doc { body, .. }) = store.get("targets", id).await? else {
            not_found.push(id.into());
            continue;
        };
        if link.as_ref().is_some_and(|link| link.platform != body.s("plat")) {
            return Err(fix(format!("replied_url is on a different platform than target {id}.")));
        }
        let moved = body.s("status") != status;
        if !moved
            && at.is_none_or(|at| at == body.s("doneAt"))
            && link.as_ref().is_none_or(|link| link.url == body.s("replyUrl"))
        {
            unchanged.push(id.into());
            continue;
        }
        let mut patch = V::object([("status", status.into()), ("history", history(&body, status, note, store))]);
        if status == "todo" {
            patch.set("doneAt", V::Null);
        } else if let Some(at) = at {
            patch.set("doneAt", at);
        } else if moved {
            patch.set("doneAt", store.now.as_str());
        }
        if let Some(link) = &link {
            patch.set("replyUrl", link.url.as_str());
            follow(store, &body, link, at).await?;
        }
        store.patch("targets", id, &patch).await?;
        updated.push(id.into());
    }
    Ok(V::object([("updated", updated.into()), ("not_found", not_found.into()), ("unchanged", unchanged.into())]))
}

/// YYYY-MM-DD, alone or followed by a UTC time.
pub(super) fn time(s: &str) -> bool {
    let Some((day, time)) = s.split_once('T') else { return date(s) };
    let Some(time) = time.strip_suffix('Z') else { return false };
    let (clock, fraction) = time.split_once('.').unwrap_or((time, "0"));
    let mut parts = clock.split(':');
    let mut part = |most: u8| {
        parts.next().is_some_and(|p| {
            p.len() == 2 && p.bytes().all(|b| b.is_ascii_digit()) && p.parse::<u8>().is_ok_and(|n| n <= most)
        })
    };
    date(day)
        && part(23)
        && part(59)
        && part(59)
        && parts.next().is_none()
        && (1..=9).contains(&fraction.len())
        && fraction.bytes().all(|b| b.is_ascii_digit())
}

/// Tracks the reply's numbers, as the page does when the user pastes its link.
async fn follow(store: &mut Store<'_>, target: &V, link: &Link, at: Option<&str>) -> Result<()> {
    if store.by_url("posts", &link.url).await?.is_some() {
        return Ok(());
    }
    let id = store.post_id(link.platform, &link.url).await?;
    if store.get("posts", &id).await?.is_some() {
        return Ok(());
    }
    let words = target.get("reply").string().unwrap_or(target.s("draft"));
    let to = if target.s("handle").is_empty() { target.s("name") } else { target.s("handle") };
    let day = at.map_or(store.day.as_str(), |at| &at[..10]);
    let post = V::object([
        ("plat", link.platform.into()),
        ("url", link.url.as_str().into()),
        ("text", words.into()),
        ("date", day.into()),
        ("kind", "reply".into()),
        ("format", "".into()),
        ("to", to.into()),
        ("snaps", Vec::new().into()),
        ("by", store.by.into()),
    ]);
    store.put("posts", &id, &post).await
}

pub async fn delete(store: &mut Store<'_>, args: &V) -> Result<V> {
    let asked = matches!(args.get("user_asked"), V::Bool(true));
    let (mut deleted, mut not_found) = (Vec::new(), Vec::new());
    for id in unique(args) {
        let Some(Doc { body, proof_edits, .. }) = store.get("targets", id).await? else {
            not_found.push(id.into());
            continue;
        };
        if !asked
            && (body.s("status") != "todo" || guide::edited(&body, proof_edits) || !guide::notes(&body).is_empty())
        {
            return Err(fix(format!(
                "Target {id} was replied to, skipped, edited or commented on. Nothing was deleted. Delete it only when the user asks, with user_asked: true."
            )));
        }
        store.delete("targets", id).await?;
        deleted.push(id.into());
    }
    Ok(V::object([("deleted", deleted.into()), ("not_found", not_found.into())]))
}
