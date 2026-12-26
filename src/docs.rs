use crate::{db::docs as sql, web};
use mote::{
    http::{Body, Ctx, Reply, Req},
    json::{self as j, Val},
    rt,
};
use mote_pg as pg;
use std::{
    borrow::Cow,
    time::{Duration, Instant},
};

pub const DOCUMENT_BYTES: usize = 256 << 10;
pub const PROOF_PATCH_BYTES: usize = 2 * DOCUMENT_BYTES + 1024;
pub const IMPORT_BYTES: usize = 16 << 20;

pub fn valid_id(id: &str) -> bool {
    (1..=80).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

pub fn path(path: &str) -> Option<(&str, &str)> {
    let (kind, id) = path.split_once('/')?;
    let valid_kind = matches!(kind, "targets" | "lessons" | "posts" | "drafts") || (kind, id) == ("guide", "main");
    (valid_kind && valid_id(id)).then_some((kind, id))
}

pub async fn revision(db: &mut pg::Pg, owner: i64) -> Result<i64, pg::Error> {
    let mut rev = None;
    sql::rev(db, owner, |r| rev = Some(r.rev)).await?;
    rev.ok_or_else(web::missing_row)
}

pub async fn bump(db: &mut pg::Pg, owner: i64) -> Result<i64, pg::Error> {
    let mut rev = None;
    sql::bump(db, owner, |r| rev = Some(r.rev)).await?;
    rev.ok_or_else(web::missing_row)
}

fn object(body: &[u8]) -> Option<&str> {
    if body.len() > DOCUMENT_BYTES {
        return None;
    }
    j::object(body, |_, _| true)?;
    std::str::from_utf8(body).ok()
}

pub fn failed(c: &mut Ctx, e: pg::Error) -> Reply {
    match (e.sqlstate(), e.constraint()) {
        (Some("P0701"), _) => web::const_json(409, br#"{"error":"proof_conflict"}"#),
        (_, Some("docs_body")) => web::error(c, 413, "too_large", "A document can be at most 256 KB."),
        (Some("23514" | "22P02" | "22P05" | "22003"), _) => {
            web::error(c, 400, "invalid_document", "That document has invalid fields.")
        }
        _ => web::internal(c, e),
    }
}

// A valid JSON value can still be unrepresentable in jsonb, e.g. a string with an escaped NUL.
// Only retry a typing save on those input errors, so the common path borrows the original body.
fn without_proof(body: &str) -> String {
    let mut out = vec![b'{'];
    j::object(body.as_bytes(), |key, value| {
        if out.len() > 1 {
            out.push(b',');
        }
        j::str(&mut out, key.as_bytes());
        out.push(b':');
        match (key, value) {
            ("proof", _) | (_, Val::Null) => out.extend_from_slice(b"null"),
            (_, Val::Str(value)) => j::str(&mut out, value.as_bytes()),
            (_, Val::Raw(value) | Val::Num(value)) => out.extend_from_slice(value.as_bytes()),
            (_, Val::Bool(value)) => out.extend_from_slice(if value { b"true" } else { b"false" }),
        }
        true
    });
    out.push(b'}');
    String::from_utf8(out).expect("JSON writer emits UTF-8")
}

pub async fn write(owner: i64, document: &str, r: &Req<'_>, c: &mut Ctx) -> Reply {
    let Some((kind, id)) = path(document) else { return web::not_found(c) };
    let mut proof_save = false;
    let mut proof = false;
    let body = match r.method {
        "DELETE" if kind == "guide" => return web::error(c, 409, "guide", "The guide cannot be deleted."),
        "DELETE" => "",
        "PATCH" => {
            let valid = j::object(r.body, |key, _| {
                proof_save |= key == "proof_base";
                proof |= key == "proof";
                true
            });
            if r.body.len() > if proof_save || proof { PROOF_PATCH_BYTES } else { DOCUMENT_BYTES } {
                return web::error(c, 413, "too_large", "A document can be at most 256 KB.");
            }
            let Some(body) = valid.and_then(|()| std::str::from_utf8(r.body).ok()) else {
                return web::error(c, 400, "invalid_document", "Send a JSON object.");
            };
            body
        }
        "PUT" => {
            if r.body.len() > DOCUMENT_BYTES {
                return web::error(c, 413, "too_large", "A document can be at most 256 KB.");
            }
            let Some(body) = object(r.body) else {
                return web::error(c, 400, "invalid_document", "Send a JSON object.");
            };
            body
        }
        _ => return web::error(c, 405, "method", "Use PUT, PATCH or DELETE on a document."),
    };
    async fn save(
        owner: i64,
        kind: &str,
        id: &str,
        method: &str,
        body: &str,
        proof_save: bool,
    ) -> Result<Option<i64>, pg::Error> {
        let mut db = pg::get().await?;
        let mut tx = db.transaction().await?;
        let rev = bump(&mut tx, owner).await?;
        let mut written = None;
        let result = match method {
            "PUT" => sql::put(&mut tx, owner, kind, id, body, rev).await.map(|()| Some(rev)),
            "PATCH" if proof_save => {
                sql::proofread_patch(&mut tx, owner, kind, id, body, rev, |row| written = Some(row.rev))
                    .await
                    .map(|_| written)
            }
            "PATCH" => sql::patch(&mut tx, owner, kind, id, body, rev, |_| {}).await.map(|n| (n != 0).then_some(rev)),
            _ => sql::remove(&mut tx, owner, kind, id, rev).await.map(|()| Some(rev)),
        };
        match result {
            Ok(Some(saved)) if saved == rev => web::finish(tx, true).await?,
            _ => tx.rollback().await?,
        }
        result
    }
    let mut retry: Option<String> = None;
    let saved = loop {
        let saved = save(owner, kind, id, r.method, retry.as_deref().unwrap_or(body), proof_save).await;
        if proof
            && !proof_save
            && retry.is_none()
            && matches!(&saved, Err(e) if matches!(e.sqlstate(), Some("22P05" | "22003")))
        {
            retry = Some(without_proof(body));
        } else {
            break saved;
        }
    };
    match saved {
        Ok(Some(rev)) => {
            c.out.extend_from_slice(b"{\"rev\":");
            j::num(&mut c.out, rev, 1);
            c.out.push(b'}');
            web::json(200)
        }
        Ok(None) => web::not_found(c),
        Err(e) => failed(c, e),
    }
}

pub async fn sync(owner: i64, r: &Req<'_>, c: &mut Ctx) -> Reply {
    let Some(since) = web::param(r.query, "since").unwrap_or("0").parse::<i64>().ok().filter(|n| *n >= 0) else {
        return web::error(c, 400, "invalid_since", "The sync revision must be a nonnegative integer.");
    };
    let out = &mut c.out;
    let synced = async {
        let mut db = pg::get().await?;
        let mut tx = db.transaction().await?;
        sql::snapshot(&mut tx).await?;
        let rev = revision(&mut tx, owner).await?;
        out.extend_from_slice(b"{\"rev\":");
        j::num(out, rev, 1);
        out.extend_from_slice(b",\"docs\":[");
        let row = |d: sql::Document<'_>| {
            tuple(out, d.kind, d.id);
            out.push(b',');
            out.extend_from_slice(d.body.0.as_bytes());
            out.push(b']');
        };
        if since == 0 {
            sql::full(&mut tx, owner, row).await?;
        } else {
            sql::delta(&mut tx, owner, since, row).await?;
        }
        out.extend_from_slice(b"],\"gone\":[");
        if since > 0 {
            sql::gone(&mut tx, owner, since, |d| {
                tuple(out, d.kind, d.id);
                out.push(b']');
            })
            .await?;
        }
        out.extend_from_slice(b"]}");
        tx.commit().await
    }
    .await;
    match synced {
        Ok(()) => web::json(200),
        Err(e) => web::internal(c, e),
    }
}

fn tuple(out: &mut Vec<u8>, kind: &str, id: &str) {
    if out.last() == Some(&b']') {
        out.push(b',');
    }
    out.push(b'[');
    j::str(out, kind.as_bytes());
    out.push(b',');
    j::str(out, id.as_bytes());
}

type ImportRow<'a> = (Cow<'a, str>, &'a str);

fn import_input(raw: &[u8]) -> Option<Vec<ImportRow<'_>>> {
    let mut docs = None;
    j::object(raw, |key, value| {
        if let ("docs", Val::Raw(array), None) = (key, value, &docs) {
            let mut rows = Vec::new();
            docs = j::array(array.as_bytes(), |item| {
                let Val::Raw(raw) = item else { return false };
                let (mut doc_path, mut body) = (None, None);
                j::object(raw.as_bytes(), |key, value| match (key, value) {
                    ("path", Val::Str(p)) if doc_path.is_none() && path(&p).is_some() => {
                        doc_path = Some(p);
                        true
                    }
                    ("body", Val::Raw(raw)) if body.is_none() => {
                        body = object(raw.as_bytes());
                        body.is_some()
                    }
                    _ => false,
                })
                .is_some()
                    && match (doc_path, body) {
                        (Some(p), Some(b)) => {
                            rows.push((p, b));
                            true
                        }
                        _ => false,
                    }
            })
            .map(|()| rows);
            docs.is_some()
        } else {
            false
        }
    })?;
    docs
}

pub async fn import(owner: i64, r: &Req<'_>, c: &mut Ctx) -> Reply {
    let Some(input) = import_input(r.body) else {
        return web::error(
            c,
            400,
            "invalid_import",
            "The import must contain documents with valid paths and JSON objects.",
        );
    };
    let saved = async {
        let mut db = pg::get().await?;
        let mut tx = db.transaction().await?;
        let rev = bump(&mut tx, owner).await?;
        let mut added = 0;
        for (doc_path, body) in &input {
            let (kind, id) = path(doc_path).expect("import path was checked");
            match sql::import_doc(&mut tx, owner, kind, id, body, rev, |_| {}).await {
                Ok(n) => added += n,
                Err(e) => {
                    tx.rollback().await?;
                    return Err(e);
                }
            }
        }
        if added == 0 {
            tx.rollback().await?;
        } else {
            web::finish(tx, true).await?;
        }
        Ok(added)
    }
    .await;
    match saved {
        Ok(added) => {
            c.out.extend_from_slice(b"{\"added\":");
            j::num(&mut c.out, added.into(), 1);
            c.out.extend_from_slice(b",\"kept\":");
            j::num(&mut c.out, input.len() as i64 - i64::from(added), 1);
            c.out.push(b'}');
            web::json(200)
        }
        Err(e) => failed(c, e),
    }
}

pub fn events(owner: i64, r: &Req<'_>, c: &mut Ctx) -> Reply {
    c.header("x-accel-buffering", "no");
    let (out, mut changes) = (c.stream(), crate::FEED.with(pg::Feed::subscribe));
    let cookie = r.header("cookie").map(str::to_owned);
    let body = Body::Stream(Box::pin(async move {
        let mut seen = None;
        let mut line = Vec::with_capacity(32);
        let pace = Duration::from_secs(25);
        let mut last_output = Instant::now();
        loop {
            let next = rt::timeout(pace.saturating_sub(last_output.elapsed()), changes.next()).await;
            if matches!(next, Ok(None)) || rt::draining() {
                break;
            }
            if crate::account::owner(cookie.as_deref()).await.ok().flatten() != Some(owner) {
                break;
            }
            if last_output.elapsed() >= pace {
                out.send(b": keepalive\n\n").await?;
                last_output = Instant::now();
            }
            let rev = async { revision(&mut *pg::get().await?, owner).await }.await;
            let Ok(rev) = rev else { continue };
            if seen != Some(rev) {
                seen = Some(rev);
                line.clear();
                line.extend_from_slice(b"data: ");
                j::num(&mut line, rev, 1);
                line.extend_from_slice(b"\n\n");
                out.send(&line).await?;
                last_output = Instant::now();
            }
        }
        Ok(())
    }));
    Reply { status: 200, ctype: "text/event-stream", extra: "", body }
}
