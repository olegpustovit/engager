use super::{Result, Store, V, fix, guide, platform, similarity::trim};
use crate::{
    db::{agent as sql, docs as documents},
    docs,
};

pub async fn add_targets(store: &mut Store<'_>, args: &V) -> Result<V> {
    let targets = args.a("targets");
    let platforms = targets
        .iter()
        .enumerate()
        .map(|(i, t)| {
            platform(t.s("url")).ok_or_else(|| fix(format!("targets[{i}].url is not a link to X or LinkedIn.")))
        })
        .collect::<Result<Vec<_>>>()?;
    let (mut x, mut linkedin) = (0, 0);
    documents::target_number(store.db, store.owner, &store.day, "x", |row| x = row.n).await?;
    documents::target_number(store.db, store.owner, &store.day, "linkedin", |row| linkedin = row.n).await?;
    let (mut added, mut already) = (Vec::new(), Vec::new());
    for (t, pl) in targets.iter().zip(platforms) {
        let url = t.s("url");
        if store.by_url("targets", url).await?.is_some() {
            already.push(url.into());
            continue;
        }
        let n = if pl == "x" { &mut x } else { &mut linkedin };
        let id = loop {
            *n += 1;
            let id = format!("{}-{pl}-{n:02}", store.day);
            if store.get("targets", &id).await?.is_none() {
                break id;
            }
        };
        let body = V::object([
            ("day", store.day.as_str().into()),
            ("n", (*n).into()),
            ("plat", pl.into()),
            ("name", t.get("name").clone()),
            ("handle", t.s("handle").into()),
            ("role", t.s("role").into()),
            ("fol", t.get("followers").clone()),
            ("url", url.into()),
            ("posted", t.s("posted").into()),
            ("text", t.get("text").clone()),
            ("why", t.s("why").into()),
            ("draft", t.get("reply").clone()),
            ("reply", V::Null),
            ("status", "todo".into()),
            ("by", store.by.into()),
        ]);
        store.put("targets", &id, &body).await?;
        added.push(id.into());
    }
    Ok(V::object([("added", added.into()), ("already_saved", already.into())]))
}

fn date(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() != 10
        || b[4] != b'-'
        || b[7] != b'-'
        || !b.iter().enumerate().all(|(i, &b)| matches!(i, 4 | 7) || b.is_ascii_digit())
    {
        return false;
    }
    let (y, m, d) = (s[..4].parse::<u32>().unwrap(), s[5..7].parse::<u32>().unwrap(), s[8..].parse::<u32>().unwrap());
    let last = match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if y.is_multiple_of(4) && (!y.is_multiple_of(100) || y.is_multiple_of(400)) => 29,
        2 => 28,
        _ => return false,
    };
    y != 0 && (1..=last).contains(&d)
}

fn cursor(args: &V) -> Result<(Option<&str>, i64)> {
    let before = args.get("before").string();
    if before.is_some_and(|id| !docs::valid_id(id)) {
        return Err(fix("before must be a document id from the previous page."));
    }
    Ok((before, args.get("limit").int().unwrap_or(20)))
}

pub async fn list_targets(store: &mut Store<'_>, args: &V) -> Result<V> {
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
        |row| {
            if let Some(body) = V::parse(row.body.0) {
                let mut short = body.project(&[
                    "day", "status", "url", "name", "handle", "posted", "why", "draft", "reply", "fb", "learned",
                ]);
                short.set("id", row.id);
                short.set("platform", body.s("plat"));
                short.set("text", body.s("text").chars().take(360).collect::<String>());
                list.push(short);
            }
        },
    )
    .await?;
    Ok(page("targets", list, limit as usize))
}

fn page(kind: &str, mut list: Vec<V>, limit: usize) -> V {
    let next = if list.len() > limit {
        list.truncate(limit);
        list.last().map(|doc| doc.get("id").clone()).unwrap_or_default()
    } else {
        V::Null
    };
    V::object([(kind, list.into()), ("before", next)])
}

pub async fn update_target(store: &mut Store<'_>, args: &V) -> Result<V> {
    let id = args.s("id");
    let Some(target) = store.get("targets", id).await? else {
        return Err(fix(format!("There is no target {id}. Call list_targets for current ids.")));
    };
    if target.body.s("status") != "todo" {
        return Err(fix(format!("Target {id} is not todo. Only todo targets can be changed.")));
    }
    if guide::edited(&target.body) {
        return Err(fix(format!("The user edited the reply for target {id}. Leave their reply as it is.")));
    }
    let mut patch = args.project(&["why"]);
    if let Some(reply) = args.get("reply").string() {
        patch.set("draft", reply);
        if !matches!(target.body.get("reply"), V::Null) {
            patch.set("reply", reply);
        }
    }
    if patch.fields().is_none_or(|fields| fields.is_empty()) {
        return Err(fix("Send reply or why to change a target."));
    }
    patch.set("by", store.by);
    store.patch("targets", id, &patch).await?;
    Ok(V::object([("updated", id.into())]))
}

pub async fn list_posts(store: &mut Store<'_>, args: &V) -> Result<V> {
    let (before, limit) = cursor(args)?;
    let mut list = Vec::new();
    sql::posts(
        store.db,
        store.owner,
        args.get("platform").string(),
        args.get("kind").string(),
        args.get("needs").string(),
        before,
        limit + 1,
        |row| {
            if let Some(body) = V::parse(row.body.0) {
                let mut short = body.project(&["url", "text", "date", "kind", "to"]);
                short.set("id", row.id);
                short.set("platform", body.s("plat"));
                if let Some(last) = body.a("snaps").iter().max_by_key(|s| s.s("d")) {
                    short.set("latest", last.clone());
                }
                list.push(short);
            }
        },
    )
    .await?;
    Ok(page("posts", list, limit as usize))
}

const METRICS: &[&str] = &["views", "eng", "likes", "replies", "reposts", "saves"];

pub async fn add_stats(store: &mut Store<'_>, args: &V) -> Result<V> {
    let mut saved = Vec::new();
    for (i, stats) in args.a("stats").iter().enumerate() {
        let (id, url, counted, posted) = (stats.s("id"), stats.s("url"), stats.s("date"), stats.s("posted"));
        if !date(counted) {
            return Err(fix(format!("stats[{i}].date must be a date in YYYY-MM-DD format.")));
        }
        if !posted.is_empty() && !date(posted) {
            return Err(fix(format!("stats[{i}].posted must be a date in YYYY-MM-DD format.")));
        }
        if !METRICS.iter().any(|key| stats.field(key).is_some()) {
            return Err(fix(format!("stats[{i}] must have at least one number.")));
        }
        if id.is_empty() && url.is_empty() {
            return Err(fix(format!("stats[{i}] needs a url or id.")));
        }
        let pl = if url.is_empty() {
            None
        } else {
            Some(platform(url).ok_or_else(|| fix(format!("stats[{i}].url is not a link to X or LinkedIn.")))?)
        };
        let existing = if !id.is_empty() { Some(id.to_owned()) } else { store.by_url("posts", url).await? };
        let (post, mut body) = if let Some(id) = existing {
            let Some(d) = store.get("posts", &id).await? else {
                return Err(fix(format!("There is no post {id}. Call list_posts for current ids.")));
            };
            if pl.is_some_and(|pl| pl != d.body.s("plat")) {
                return Err(fix(format!("stats[{i}].url is on a different platform than post {id}.")));
            }
            if !url.is_empty() && !d.body.s("url").is_empty() && d.body.s("url") != url {
                return Err(fix(format!("stats[{i}].url is different from the link for post {id}.")));
            }
            (id, d.body)
        } else {
            let pl = pl.expect("a new post has a URL");
            let id = store.post_id(pl, url).await?;
            if let Some(d) = store.get("posts", &id).await? {
                (id, d.body)
            } else {
                (
                    id,
                    V::object([
                        ("plat", pl.into()),
                        ("url", url.into()),
                        ("text", "".into()),
                        ("date", counted.into()),
                        ("kind", "post".into()),
                        ("format", "".into()),
                        ("to", "".into()),
                    ]),
                )
            }
        };
        let mut snapshot = stats.project(METRICS);
        snapshot.set("d", counted);
        let mut snapshots = body.a("snaps").iter().filter(|s| s.s("d") != counted).cloned().collect::<Vec<_>>();
        snapshots.push(snapshot);
        snapshots.sort_by(|a, b| a.s("d").cmp(b.s("d")));
        if !url.is_empty() && body.s("url").is_empty() {
            body.set("url", url);
        }
        if !trim(stats.s("text")).is_empty() {
            body.set("text", stats.s("text"));
        }
        if !posted.is_empty() {
            body.set("date", posted);
        }
        if let Some(kind) = stats.get("kind").string() {
            body.set("kind", kind);
        }
        body.set("by", store.by);
        body.set("snaps", snapshots);
        store.put("posts", &post, &body).await?;
        saved.push(V::object([("id", post.into()), ("date", counted.into())]));
    }
    Ok(V::object([("saved", saved.into())]))
}
