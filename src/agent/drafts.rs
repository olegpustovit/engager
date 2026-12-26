use super::{
    Doc, Result, Store, V, compare, fix, platform,
    similarity::{alike, trim},
    site,
};
use crate::db::docs as sql;

fn brief(id: &str, body: &V) -> V {
    let mut brief = V::object([
        ("id", id.into()),
        ("platform", body.get("plat").clone()),
        ("text", body.get("text").clone()),
        ("note", body.s("note").into()),
        ("written_by", body.get("by").clone()),
        ("edited_by_user", body.get("edited").truthy().into()),
        ("media", body.a("media").len().into()),
        ("created", body.get("created").clone()),
        ("updated", body.get("updated").clone()),
    ]);
    if body.s("status") == "posted" {
        if let Some(posted) = body.field("postedAt") {
            brief.set("posted", posted.clone());
        }
        brief.set("url", body.s("url"));
    }
    brief
}

async fn draft_or(store: &mut Store<'_>, id: &str) -> Result<Doc> {
    store
        .get("drafts", id)
        .await?
        .ok_or_else(|| fix(format!("There is no draft {id}. Call list_drafts for current ids.")))
}

fn markdown(text: &str) -> bool {
    for line in text.split(['\n', '\u{2028}', '\u{2029}']) {
        let hashes = line.len() - line.trim_start_matches('#').len();
        if line.starts_with("\x60\x60\x60") || ((1..=6).contains(&hashes) && line.as_bytes().get(hashes) == Some(&b' '))
        {
            return true;
        }
    }
    for line in text.split('\n') {
        let mut bytes = line.as_bytes();
        let mut bold = false;
        while let Some(at) = bytes.iter().position(|&b| b == b'*') {
            bytes = &bytes[at..];
            let stars = bytes.iter().take_while(|&&b| b == b'*').count();
            if stars >= 2 && at > 0 && bold {
                return true;
            }
            bold = stars >= 2;
            bytes = &bytes[stars..];
        }
        let mut previous = 0;
        for (at, _) in line.match_indices(']') {
            let tail = &line[at + 1..];
            if (tail.starts_with("(http:") || tail.starts_with("(https:"))
                && line.as_bytes()[previous..at.saturating_sub(1).max(previous)].contains(&b'[')
            {
                return true;
            }
            previous = at + 1;
        }
    }
    false
}

fn check(text: &str, plat: &str) -> Result<()> {
    if text.is_empty() {
        return Err(fix("text is empty."));
    }
    if markdown(text) {
        return Err(fix(format!(
            "The text has Markdown in it. {} would show the signs as they are. Send plain text: no **bold**, # headings, [links](…) or code fences.",
            site(plat)
        )));
    }
    let limit = if plat == "x" { 25_000 } else { 3_000 };
    let length = text.encode_utf16().count();
    if length > limit {
        return Err(fix(format!("The text is {length} characters. {} allows {limit}.", site(plat))));
    }
    Ok(())
}

pub async fn list(store: &mut Store<'_>, args: &V) -> Result<V> {
    let status = args.get("status").string().unwrap_or("draft");
    let drafts = store
        .list("drafts")
        .await?
        .into_iter()
        .filter(|d| {
            let posted = d.body.s("status") == "posted";
            if status == "draft" { !posted } else { posted && (status == "posted" || d.body.s("url").is_empty()) }
        })
        .map(|d| brief(&d.id, &d.body))
        .collect::<Vec<_>>();
    Ok(V::object([("drafts", drafts.into())]))
}

pub async fn save(store: &mut Store<'_>, args: &V) -> Result<V> {
    let plain = args.s("text").replace('\r', "");
    let text = trim(&plain);
    let (id, platform) = (args.s("id"), args.s("platform"));
    if id.is_empty() {
        if platform.is_empty() {
            return Err(fix("platform is required for a new draft: linkedin or x."));
        }
        check(text, platform)?;
        let drafts = store.list("drafts").await?;
        let proposed = text.to_owned();
        let pl = platform.to_owned();
        let twin = compare(move || {
            drafts.into_iter().find(|d| {
                d.body.s("status") != "posted" && d.body.s("plat") == pl && alike(d.body.s("text"), &proposed) > 0.85
            })
        })
        .await?;
        if let Some(twin) = twin {
            return Err(fix(format!(
                "Draft {} already says almost the same. Change that one, or write something different.",
                twin.id
            )));
        }
        let id = store.id("a").await?;
        let body = V::object([
            ("plat", platform.into()),
            ("text", text.into()),
            ("status", "draft".into()),
            ("media", V::Array(vec![])),
            ("by", store.by.into()),
            ("edited", false.into()),
            ("note", args.s("note").into()),
            ("was", V::Null),
            ("proof", V::Null),
            ("created", store.now.as_str().into()),
            ("updated", store.now.as_str().into()),
        ]);
        store.put("drafts", &id, &body).await?;
        return Ok(V::object([("created", true.into()), ("draft", brief(&id, &body))]));
    }
    let mut d = draft_or(store, id).await?.body;
    if d.s("status") == "posted" {
        return Err(fix(format!("Draft {id} is already posted. Create a new one.")));
    }
    let (seen, updated) = (args.s("seen"), d.s("updated"));
    if seen.is_empty() || seen != updated {
        return Err(fix(format!(
            "The draft changed since you read it, or \"seen\" is missing. Current text, updated {updated}:\n{}",
            d.s("text")
        )));
    }
    let pl = if platform.is_empty() { d.s("plat") } else { platform };
    check(text, pl)?;
    let mut next = None;
    sql::updated_after(store.db, updated, |row| next = Some(row.now.to_owned())).await?;
    let mut patch = V::object([
        ("text", text.into()),
        ("plat", pl.into()),
        ("updated", next.unwrap_or_else(|| store.now.clone()).into()),
    ]);
    if let Some(note) = args.get("note").string() {
        patch.set("note", note);
    }
    if text != d.s("text") {
        if !matches!(d.get("proof"), V::Null) {
            patch.set("proof", V::Null);
        }
        let prev = d.get("was");
        let was = if prev.s("kind") == "agent" { prev.get("text") } else { d.get("text") };
        patch.set(
            "was",
            V::object([
                ("text", was.clone()),
                ("kind", "agent".into()),
                ("by", store.by.into()),
                ("at", store.now.as_str().into()),
            ]),
        );
    }
    store.patch("drafts", id, &patch).await?;
    d.overlay(patch);
    Ok(V::object([("created", false.into()), ("draft", brief(id, &d))]))
}

async fn settle(store: &mut Store<'_>, d: &Doc, args: &V) -> Result<V> {
    let (url, text, date) = (args.s("url"), args.s("text"), args.s("date"));
    let was_platform = d.body.s("plat");
    let plat = if url.is_empty() {
        was_platform
    } else {
        platform(url).ok_or_else(|| fix("url must be a link to X or LinkedIn."))?
    };
    if plat != was_platform {
        return Err(fix(format!("Draft {} is for {}, but the link is on {}.", d.id, site(was_platform), site(plat))));
    }
    let hand = d.body.s("post");
    let post = if url.is_empty() {
        format!("d-{}", d.id)
    } else if let Some(id) = store.by_url("posts", url).await? {
        id
    } else {
        store.post_id(plat, url).await?
    };
    if store.get("posts", &post).await?.is_none() {
        let old_date = d.body.s("postedAt");
        let date = if !date.is_empty() { date } else { old_date.get(..10).unwrap_or(&store.day) };
        let text = if !text.is_empty() { text } else { d.body.s("text") };
        let body = V::object([
            ("plat", plat.into()),
            ("url", url.into()),
            ("text", text.into()),
            ("date", date.into()),
            ("kind", "post".into()),
            ("format", "".into()),
            ("to", "".into()),
            ("snaps", V::Array(vec![])),
            ("draft", d.id.as_str().into()),
            ("by", store.by.into()),
        ]);
        store.put("posts", &post, &body).await?;
    }
    if hand.starts_with("d-") && hand != post {
        store.delete("posts", hand).await?;
    }
    let mut patch = V::object([
        ("status", "posted".into()),
        ("post", post.as_str().into()),
        ("url", url.into()),
        ("was", V::Null),
        ("updated", store.now.as_str().into()),
    ]);
    if d.body.s("status") != "posted" {
        patch.set("postedAt", store.now.as_str());
        patch.set("postedBy", store.by);
    }
    store.patch("drafts", &d.id, &patch).await?;
    Ok(V::object([("draft", d.id.as_str().into()), ("post", post.into()), ("url", url.into())]))
}

pub async fn mark(store: &mut Store<'_>, args: &V) -> Result<V> {
    let draft = draft_or(store, args.s("id")).await?;
    settle(store, &draft, args).await
}

fn rounded(score: f64) -> V {
    // JS toFixed rounds exact ties upward. The only binary fractions ending in half a cent are eighths.
    if (score * 8.0).fract() == 0.0 && (score * 100.0).fract() == 0.5 {
        return V::Num(format!("{:.2}", (score * 100.0).ceil() / 100.0));
    }
    V::Num(format!("{score:.2}"))
}

pub async fn reconcile(store: &mut Store<'_>, args: &V) -> Result<V> {
    let mut open = store
        .list("drafts")
        .await?
        .into_iter()
        .filter(|d| d.body.s("status") != "posted" || d.body.s("url").is_empty())
        .collect::<Vec<_>>();
    let (mut moved, mut unsure, mut none) = (Vec::new(), Vec::new(), Vec::new());
    for p in args.a("published") {
        let url = p.s("url");
        let pl = platform(url);
        let published = p.s("text").to_owned();
        let (drafts, candidates) = compare(move || {
            let mut candidates = open
                .iter()
                .enumerate()
                .filter(|(_, d)| Some(d.body.s("plat")) == pl)
                .map(|(i, d)| (i, alike(d.body.s("text"), &published)))
                .collect::<Vec<_>>();
            candidates.sort_by(|a, b| b.1.total_cmp(&a.1));
            (open, candidates)
        })
        .await?;
        open = drafts;
        let Some(&(i, score)) = candidates.first() else {
            none.push(url.into());
            continue;
        };
        if score >= 0.6 && candidates.get(1).is_none_or(|&(_, second)| score - second >= 0.15) {
            let mut item = settle(store, &open.remove(i), p).await?;
            item.set("similarity", rounded(score));
            moved.push(item);
        } else if score >= 0.2 {
            let matches = candidates
                .iter()
                .take(3)
                .filter(|(_, score)| *score >= 0.2)
                .map(|&(i, score)| {
                    let d = &open[i];
                    V::object([
                        ("id", d.id.as_str().into()),
                        ("similarity", rounded(score)),
                        ("text", d.body.get("text").clone()),
                    ])
                })
                .collect::<Vec<_>>();
            unsure.push(V::object([("url", url.into()), ("candidates", matches.into())]));
        } else {
            none.push(url.into());
        }
    }
    Ok(V::object([("moved", moved.into()), ("unsure", unsure.into()), ("no_draft", none.into())]))
}

pub async fn delete(store: &mut Store<'_>, args: &V) -> Result<V> {
    let id = args.s("id");
    let d = draft_or(store, id).await?.body;
    if (d.s("by") == "me" || d.get("edited").truthy()) && !args.get("user_asked").truthy() {
        return Err(fix("The user worked on this draft. Delete it only if they asked you to."));
    }
    store.delete("drafts", id).await?;
    Ok(V::object([("deleted", id.into()), ("text", d.get("text").clone())]))
}
