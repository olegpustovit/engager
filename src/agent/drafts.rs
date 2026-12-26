use super::{
    Doc, Result, Store, V, compare, fix, platform, read_doc,
    similarity::{alike, trim},
    site,
};
use crate::{
    db::{agent, docs as sql},
    docs, files, partial_upload,
    upload_link::{self, Link},
};
use mote_pg as pg;
use std::collections::HashSet;

fn brief(id: &str, body: &V) -> V {
    let mut brief = V::object([
        ("id", id.into()),
        ("platform", body.get("plat").clone()),
        ("text", body.get("text").clone()),
        ("note", body.s("note").into()),
        ("written_by", body.get("by").clone()),
        ("edited_by_user", body.get("edited").truthy().into()),
        ("media", media(body)),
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

fn media(body: &V) -> V {
    V::Array(
        body.a("media")
            .iter()
            .map(|item| {
                V::object([
                    ("id", item.get("id").clone()),
                    ("name", item.get("name").clone()),
                    ("type", item.get("type").clone()),
                    ("added_by", item.get("by").string().unwrap_or("me").into()),
                ])
            })
            .collect(),
    )
}

async fn draft_or(store: &mut Store<'_>, id: &str) -> Result<Doc> {
    store
        .get("drafts", id)
        .await?
        .ok_or_else(|| fix(format!("There is no draft {id}. Call list_drafts for current ids.")))
}

fn require_live(draft: &V) -> Result<()> {
    if matches!(draft.get("dropped"), V::Null) {
        Ok(())
    } else {
        Err(fix("The user deleted this draft. Write a new one."))
    }
}

fn ai(text: &str, by: &str, at: &str) -> V {
    V::object([("text", text.into()), ("by", by.into()), ("at", at.into())])
}

fn previous_ai(draft: &V) -> V {
    if let Some(ai) = draft.field("ai") {
        return ai.clone();
    }
    if draft.s("by") != "me" && !draft.get("edited").truthy() {
        ai(draft.s("text"), draft.s("by"), draft.s("created"))
    } else {
        V::Null
    }
}

fn set_aside(text: &str, mine: &[V]) -> V {
    let mut kept = Vec::new();
    let mut units = 0;
    for words in std::iter::once(text).chain(mine.iter().filter_map(V::string)) {
        if kept.iter().any(|entry: &V| entry.string() == Some(words)) {
            continue;
        }
        units += words.encode_utf16().count();
        if kept.len() == 8 || units > 30_000 {
            break;
        }
        kept.push(words.into());
    }
    kept.into()
}

async fn dropped(store: &mut Store<'_>, platform: Option<&str>) -> Result<Vec<Doc>> {
    let mut drafts = Vec::new();
    agent::dropped_drafts(store.db, store.owner, platform, |row| {
        drafts.push(read_doc(row.id, row.body.0, None, None));
    })
    .await?;
    Ok(drafts)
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
    if status == "dropped" {
        let drafts = dropped(store, None)
            .await?
            .into_iter()
            .map(|d| {
                let mut item = brief(&d.id, &d.body);
                let fb = d.body.get("fb");
                item.set("dropped", d.body.get("dropped").clone());
                item.set("reasons", V::Array(fb.a("post").to_vec()));
                item.set("user_note", fb.s("note"));
                item
            })
            .collect::<Vec<_>>();
        return Ok(V::object([("drafts", drafts.into())]));
    }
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
        let rejected = dropped(store, Some(platform)).await?;
        let proposed = text.to_owned();
        let pl = platform.to_owned();
        let twin = compare(move || {
            rejected
                .into_iter()
                .chain(drafts.into_iter().filter(|d| d.body.s("status") != "posted" && d.body.s("plat") == pl))
                .find(|d| alike(d.body.s("text"), &proposed) > 0.85)
        })
        .await?;
        if let Some(twin) = twin {
            if require_live(&twin.body).is_err() {
                let fb = twin.body.get("fb");
                let reasons = fb.a("post").iter().filter_map(V::string).collect::<Vec<_>>().join(", ");
                let mut message = String::from("The user deleted almost the same draft. Write something different.");
                if !reasons.is_empty() {
                    message.push_str(&format!(" Reasons: {reasons}."));
                }
                if !fb.s("note").is_empty() {
                    message.push_str(&format!(" User note: {}", fb.s("note")));
                }
                return Err(fix(message));
            }
            return Err(fix(format!(
                "Draft {} already says almost the same. Change that one, or write something different.",
                twin.id
            )));
        }
        let id = store.id("a").await?;
        let body = V::object([
            ("plat", platform.into()),
            ("text", text.into()),
            ("ai", ai(text, store.by, &store.now)),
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
    let draft = draft_or(store, id).await?;
    let mut d = draft.body;
    require_live(&d)?;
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
        let previous_ai = previous_ai(&d);
        let before_proof = draft.user_text.as_deref().unwrap_or_else(|| d.s("text"));
        if previous_ai.get("text").string() != Some(before_proof) {
            patch.set("mine", set_aside(d.s("text"), d.a("mine")));
        }
        patch.set("ai", ai(text, store.by, &store.now));
        let prev = d.get("was");
        let was_ai = if prev.s("kind") == "agent" { prev.get("ai") } else { &previous_ai };
        let was = if prev.s("kind") == "agent" { prev.get("text") } else { d.get("text") };
        patch.set(
            "was",
            V::object([
                ("text", was.clone()),
                ("ai", was_ai.clone()),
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
    require_live(&draft.body)?;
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
                        ("media", media(&d.body)),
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
    // A dropped draft holds the user's reasons, so it goes only when they say so.
    let theirs = d.s("by") == "me" || d.get("edited").truthy() || require_live(&d).is_err();
    if theirs && !args.get("user_asked").truthy() {
        return Err(fix("The user worked on this draft. Delete it only if they asked you to."));
    }
    let media = d.a("media");
    if media.iter().any(|item| item.s("by").is_empty()) && !args.get("user_asked").truthy() {
        return Err(fix("The user added media to this draft. Delete it only if they asked you to."));
    }
    store.delete("drafts", id).await?;
    for item in media {
        remove_unused(store, item.s("id")).await?;
    }
    Ok(V::object([("deleted", id.into()), ("text", d.get("text").clone())]))
}

/// Once the agent has learned from a dropped draft, nothing can bring it back, so its files go.
pub async fn release_media(store: &mut Store<'_>, id: &str) -> Result<()> {
    let Some(d) = store.get("drafts", id).await? else { return Ok(()) };
    if require_live(&d.body).is_ok() || d.body.a("media").is_empty() {
        return Ok(());
    }
    store.patch("drafts", id, &V::object([("media", V::Array(vec![]))])).await?;
    for item in d.body.a("media") {
        remove_unused(store, item.s("id")).await?;
    }
    Ok(())
}

async fn remove_unused(store: &mut Store<'_>, id: &str) -> Result<()> {
    if files::remove_unused(store.db, store.owner, id).await? {
        store.cleanup.push(id.to_owned());
    }
    Ok(())
}

pub async fn remove_media(store: &mut Store<'_>, args: &V) -> Result<V> {
    let (draft, id) = (args.s("draft"), args.s("id"));
    let mut body = draft_or(store, draft).await?.body;
    let items = body.a("media");
    if !items.iter().any(|item| item.s("id") == id) {
        return Err(fix("That file is not attached to this draft."));
    }
    if items.iter().any(|item| item.s("id") == id && item.s("by").is_empty()) && !args.get("user_asked").truthy() {
        return Err(fix("The user added this file. Remove it only if they asked you to."));
    }
    let mut updated = None;
    sql::updated_after(store.db, body.s("updated"), |row| updated = Some(row.now.to_owned())).await?;
    let patch = V::object([
        ("media", V::Array(items.iter().filter(|item| item.s("id") != id).cloned().collect())),
        ("updated", updated.unwrap_or_else(|| store.now.clone()).into()),
    ]);
    store.patch("drafts", draft, &patch).await?;
    body.overlay(patch);
    remove_unused(store, id).await?;
    Ok(V::object([("removed", id.into()), ("draft", brief(draft, &body))]))
}

pub async fn add_media(owner: i64, by: &str, args: &V) -> Result<V> {
    const INLINE_LIMIT: usize = 1 << 20;
    let draft = args.s("draft");
    let mut db = pg::get().await?;
    if !docs::valid_id(draft) {
        return Err(fix("There is no draft with that id. Call list_drafts for current ids."));
    }
    if let Some(reason) = files::draft_refusal(&mut db, owner, draft).await? {
        let message = match reason {
            files::DraftRefusal::Gone => "There is no draft with that id. Call list_drafts for current ids.",
            files::DraftRefusal::Closed => reason.message(),
        };
        return Err(fix(message));
    }
    let mut seen = HashSet::new();
    let (mut uploads, mut inline, mut attached) = (Vec::new(), Vec::new(), Vec::new());
    let mut inline_bytes = 0;
    for item in args.a("files") {
        let client_id = item.s("id");
        if client_id.is_empty() || !seen.insert(client_id) {
            return Err(fix("Give each file a distinct, nonempty id."));
        }
        let original = item.s("name");
        if original.contains(char::is_control) {
            return Err(fix("A file name cannot contain control characters."));
        }
        let name = mote_files::clean_name(original);
        let Some(ctype) = files::extension_type(&name) else {
            return Err(fix(format!("The file name needs a supported extension. Use {}.", files::extensions())));
        };
        let declared = item.s("mimeType");
        let ctype = match declared {
            "" | "application/octet-stream" => ctype,
            "video/x-m4v" if ctype == "video/mp4" => ctype,
            _ if declared.eq_ignore_ascii_case(ctype) => ctype,
            _ => return Err(fix("The MIME type does not match the file name extension.")),
        };
        let size = item.get("size").int().expect("validated size");
        let link = Link::new(files::new_id(&mut db).await?, owner, draft, size, ctype, name, by);
        if let Some(data) = item.get("data").string() {
            if !ctype.starts_with("image/") || ctype == "image/svg+xml" {
                return Err(fix("Only small raster pictures can be sent inline. Omit data to get an upload link."));
            }
            inline_bytes += size as usize;
            if inline_bytes > INLINE_LIMIT || data.len() > (size as usize).div_ceil(3) * 4 {
                return Err(fix("Inline pictures can use at most 1 MiB per call."));
            }
            let bytes = upload_link::decode(data, true)
                .filter(|bytes| bytes.len() as i64 == size)
                .ok_or_else(|| fix("Inline data must be base64 with the declared byte size."))?;
            if !partial_upload::matches_type(ctype, &bytes) {
                return Err(fix("The file contents do not match its type."));
            }
            attached.push(V::object([
                ("id", link.id.as_str().into()),
                ("name", link.name.as_str().into()),
                ("type", ctype.into()),
                ("added_by", by.into()),
            ]));
            inline.push((link, bytes));
        } else {
            let mut entry = link.descriptor(&mut db, Some(original)).await?;
            entry.set("fileId", client_id);
            uploads.push(entry);
        }
    }
    drop(db);
    if let Some(error) = files::inline_media(owner, draft, by, inline).await? {
        let message = match error {
            files::Saved::Quota => "Your files can use at most 10 GB.",
            files::Saved::Draft(reason) => reason.message(),
            _ => unreachable!(),
        };
        return Err(fix(message));
    }
    Ok(V::object([("uploads", uploads.into()), ("attached", attached.into())]))
}
