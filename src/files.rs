use crate::{
    agent::value::Value as V,
    app,
    db::{docs as documents, files as sql},
    docs,
    partial_upload::Partial,
    upload_link::Link,
    web,
};
use mote::{
    http::{Ctx, Reply, Req},
    log, rt, upload,
};
use mote_files::{Save, Show, clean_name};
use mote_pg as pg;
use std::{io, time::Duration};

pub const FILE_BYTES: u64 = 1 << 30;
pub const SINGLE_BYTES: u64 = 95 << 20;
pub const PART_BYTES: u64 = 32 << 20;
const USER_BYTES: i64 = 10 << 30;

pub async fn new_id(db: &mut pg::Pg) -> Result<String, pg::Error> {
    let mut id = None;
    documents::new_id(db, |row| id = Some(row.id.to_owned())).await?;
    id.ok_or_else(web::missing_row)
}

pub fn file_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

pub fn mime(raw: &str) -> Option<String> {
    let raw = raw.split(';').next()?.trim();
    let (main, sub) = raw.split_once('/')?;
    if !(1..=100).contains(&sub.len())
        || !sub.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'-' | b'.' | b'_'))
    {
        return None;
    }
    let raw = raw.to_ascii_lowercase();
    (main.eq_ignore_ascii_case("image") || main.eq_ignore_ascii_case("video") || raw == "application/pdf")
        .then_some(raw)
}

fn inline(ctype: &str) -> Option<&'static str> {
    Some(match ctype {
        "application/pdf" => "application/pdf",
        "image/svg+xml" => "image/svg+xml",
        "image/png" => "image/png",
        "image/apng" => "image/apng",
        "image/jpeg" => "image/jpeg",
        "image/gif" => "image/gif",
        "image/webp" => "image/webp",
        "image/avif" => "image/avif",
        "image/bmp" => "image/bmp",
        "image/tiff" => "image/tiff",
        "image/heic" => "image/heic",
        "image/heif" => "image/heif",
        "image/x-icon" => "image/x-icon",
        "image/vnd.microsoft.icon" => "image/vnd.microsoft.icon",
        "video/mp4" => "video/mp4",
        "video/webm" => "video/webm",
        "video/ogg" => "video/ogg",
        "video/quicktime" => "video/quicktime",
        "video/mpeg" => "video/mpeg",
        "video/x-matroska" => "video/x-matroska",
        "video/x-msvideo" => "video/x-msvideo",
        "video/3gpp" => "video/3gpp",
        "video/3gpp2" => "video/3gpp2",
        "video/mp2t" => "video/mp2t",
        // An unrecognized video still gets an inline, inert download body.
        _ if ctype.starts_with("video/") => "application/octet-stream",
        _ => return None,
    })
}

const TYPES: &[(&str, &[&str])] = &[
    ("image/png", &["png"]),
    ("image/apng", &["apng"]),
    ("image/jpeg", &["jpg", "jpeg", "jpe", "jfif"]),
    ("image/gif", &["gif"]),
    ("image/webp", &["webp"]),
    ("image/avif", &["avif"]),
    ("image/heic", &["heic"]),
    ("image/heif", &["heif"]),
    ("image/bmp", &["bmp"]),
    ("image/tiff", &["tif", "tiff"]),
    ("image/x-icon", &["ico"]),
    ("image/svg+xml", &["svg"]),
    ("video/mp4", &["mp4", "m4v"]),
    ("video/quicktime", &["mov", "qt"]),
    ("video/webm", &["webm"]),
    ("video/ogg", &["ogv"]),
    ("video/mpeg", &["mpeg", "mpg"]),
    ("video/x-matroska", &["mkv"]),
    ("video/x-msvideo", &["avi"]),
    ("video/3gpp", &["3gp"]),
    ("video/3gpp2", &["3g2"]),
    ("video/mp2t", &["ts", "mts", "m2ts"]),
    ("application/pdf", &["pdf"]),
];

pub fn extension_type(name: &str) -> Option<&'static str> {
    let (base, ext) = name.rsplit_once('.')?;
    if base.is_empty() {
        return None;
    }
    TYPES.iter().find(|(_, exts)| exts.iter().any(|e| ext.eq_ignore_ascii_case(e))).map(|&(ty, _)| ty)
}

pub fn extensions() -> String {
    TYPES.iter().flat_map(|&(_, exts)| exts.iter().copied()).collect::<Vec<_>>().join(", ")
}

async fn receive(c: &mut Ctx) -> Result<(Save, i64), Reply> {
    if c.upload.len().is_some_and(|n| n > SINGLE_BYTES) {
        return Err(disk_error(c, &io::ErrorKind::FileTooLarge.into()));
    }
    let mut file = app().files.create(c.upload.len()).await.map_err(|e| disk_error(c, &e))?;
    let bytes = file.copy(&mut c.upload).await.map_err(|e| disk_error(c, &e))?;
    Ok((file, bytes as i64))
}

#[derive(Clone, Copy)]
pub enum DraftRefusal {
    Gone,
    Closed,
}

impl DraftRefusal {
    pub fn message(self) -> &'static str {
        match self {
            Self::Gone => "That draft was deleted. Call list_drafts for current ids.",
            Self::Closed => "That draft is no longer open. Create a new one.",
        }
    }
}

pub async fn draft_refusal(db: &mut pg::Pg, owner: i64, draft: &str) -> Result<Option<DraftRefusal>, pg::Error> {
    if draft.is_empty() {
        return Ok(None);
    }
    let mut open = None;
    sql::draft(db, owner, draft, |row| open = Some(row.open)).await?;
    Ok(match open {
        Some(true) => None,
        Some(false) => Some(DraftRefusal::Closed),
        None => Some(DraftRefusal::Gone),
    })
}

pub struct Receipt {
    pub bytes: i64,
    updated: String,
}

pub async fn receipt(db: &mut pg::Pg, link: &Link) -> Result<Option<Receipt>, pg::Error> {
    let prefix = link.receipt_prefix();
    let mut result = None;
    sql::receipt(db, &prefix, |row| {
        if let Some((bytes, updated)) = row.id[prefix.len() + 1..].split_once(':')
            && let Ok(bytes) = bytes.parse()
        {
            result = Some(Receipt { bytes, updated: updated.to_owned() });
        }
    })
    .await?;
    Ok(result)
}

pub enum Saved {
    Done(String, Receipt),
    Quota,
    Draft(DraftRefusal),
    Expired,
}

pub async fn save(
    owner: i64,
    name: &str,
    ctype: &str,
    file: Source<'_>,
    bytes: i64,
    link: Option<&Link>,
) -> Result<Saved, pg::Error> {
    let mut db = pg::get().await?;
    let id = match link {
        Some(link) => link.id.clone(),
        None => new_id(&mut db).await?,
    };
    // Reserve the name before it can appear on disk. A killed uploader leaves this record.
    if let Some(link) = link {
        let mut tx = db.transaction().await?;
        documents::lock(&mut tx, owner, |_| {}).await?;
        if let Some(saved) = receipt(&mut tx, link).await? {
            tx.commit().await?;
            return Ok(Saved::Done(id, saved));
        }
        sql::reserve(&mut tx, &id).await?;
        tx.commit().await?;
    } else {
        sql::reserve(&mut db, &id).await?;
    }
    let mut tx = db.transaction().await?;
    let draft = link.filter(|link| !link.draft.is_empty());
    let rev = if draft.is_some() {
        docs::bump(&mut tx, owner).await?
    } else {
        documents::lock(&mut tx, owner, |_| {}).await?;
        0
    };
    let (result, attached) = async {
        if let Some(link) = link {
            if link.expired() {
                return Ok((Saved::Expired, false));
            }
            if let Some(saved) = receipt(&mut tx, link).await? {
                return Ok((Saved::Done(id.clone(), saved), false));
            }
        }
        if let Some(link) = draft
            && let Some(reason) = draft_refusal(&mut tx, owner, &link.draft).await?
        {
            return Ok((Saved::Draft(reason), false));
        }
        if sql::claim(&mut tx, &id, |_| {}).await? == 0 {
            return Err(web::missing_row());
        }
        let key = link.map(Link::partial_key).unwrap_or_default();
        if !has_quota(&mut tx, owner, &key, bytes).await? {
            return Ok((Saved::Quota, false));
        }
        sql::add(&mut tx, &id, owner, name, ctype, bytes).await?;
        let mut updated = String::new();
        if let Some(link) = draft {
            updated = attach(&mut tx, owner, &link.draft, rev, vec![media_item(&id, name, ctype, &link.by)]).await?;
        }
        if let Some(link) = link {
            let key = format!("{}:{bytes}:{updated}", link.receipt_prefix());
            sql::remember(&mut tx, &key, link.expires).await?;
        }
        match file {
            Source::Plain(file) => {
                file.commit(&id).await?;
            }
            Source::Partial(file) => {
                file.publish().await?;
                sql::clear(&mut tx, &key).await?;
                sql::unlink_partial(&mut tx, &format!("unlink:{id}")).await?;
            }
        }
        sql::clear(&mut tx, &id).await?;
        Ok::<_, pg::Error>((Saved::Done(id, Receipt { bytes, updated }), true))
    }
    .await?;
    if attached {
        web::finish(tx, draft.is_some()).await?;
    } else {
        tx.rollback().await?;
    }
    Ok(result)
}

pub fn answer(c: &mut Ctx, id: &str, ctype: &str, saved: Receipt, link: Option<&Link>) -> Reply {
    let mut body = V::object([("id", id.into()), ("contentType", ctype.into()), ("sizeBytes", saved.bytes.into())]);
    if let Some(link) = link {
        body.set("draft", link.draft.as_str());
        body.set("updated", saved.updated);
    }
    body.write(&mut c.out);
    web::json(200)
}

pub fn upload_error(c: &mut Ctx, status: u16, code: &str, message: &'static str) -> Reply {
    // HEAD responses have no body, including refusals discovered during finalization.
    c.header("upload-message", message);
    web::error(c, status, code, message)
}

pub fn bad_link(c: &mut Ctx) -> Reply {
    upload_error(c, 403, "upload_link", "This upload link is invalid or expired. Call add_media again.")
}

fn media_item(id: &str, name: &str, ctype: &str, by: &str) -> V {
    let mut media = V::object([("id", id.into()), ("type", ctype.into()), ("name", name.into())]);
    if !by.is_empty() {
        media.set("by", by);
    }
    media
}

async fn attach(db: &mut pg::Pg, owner: i64, draft: &str, rev: i64, items: Vec<V>) -> Result<String, pg::Error> {
    let mut updated = None;
    sql::attach(db, owner, draft, &V::Array(items).as_json(), rev, |row| updated = Some(row.updated.to_owned()))
        .await?;
    updated.ok_or_else(web::missing_row)
}

pub async fn inline_media(
    owner: i64,
    draft: &str,
    by: &str,
    items: Vec<(Link, Vec<u8>)>,
) -> Result<Option<Saved>, pg::Error> {
    if items.is_empty() {
        return Ok(None);
    }
    let mut staged = Vec::new();
    for (link, bytes) in items {
        let mut file = app().files.create(Some(link.size as u64)).await?;
        file.write(&bytes).await?;
        staged.push((link, file));
    }
    let mut db = pg::get().await?;
    for (link, _) in &staged {
        sql::reserve(&mut db, &link.id).await?;
    }
    let mut tx = db.transaction().await?;
    let rev = docs::bump(&mut tx, owner).await?;
    if let Some(reason) = draft_refusal(&mut tx, owner, draft).await? {
        return Ok(Some(Saved::Draft(reason)));
    }
    if !has_quota(&mut tx, owner, "", staged.iter().map(|(link, _)| link.size).sum()).await? {
        return Ok(Some(Saved::Quota));
    }
    let mut media = Vec::new();
    for (link, _) in &staged {
        if sql::claim(&mut tx, &link.id, |_| {}).await? == 0 {
            return Err(web::missing_row());
        }
        sql::add(&mut tx, &link.id, owner, &link.name, &link.ctype, link.size).await?;
        media.push(media_item(&link.id, &link.name, &link.ctype, by));
    }
    attach(&mut tx, owner, draft, rev, media).await?;
    for (link, file) in staged {
        file.commit(&link.id).await?;
        sql::clear(&mut tx, &link.id).await?;
    }
    web::finish(tx, true).await?;
    Ok(None)
}

pub enum Source<'a> {
    Plain(Save),
    Partial(&'a Partial),
}

pub async fn has_quota(db: &mut pg::Pg, owner: i64, exclude: &str, size: i64) -> Result<bool, pg::Error> {
    let mut usage = 0;
    let mut pending = 0;
    sql::usage(db, owner, |row| usage = row.bytes).await?;
    sql::pending_usage(db, &format!("partial:{owner}"), exclude, |row| pending = row.bytes).await?;
    Ok(usage.saturating_add(pending).saturating_add(size) <= USER_BYTES)
}

pub fn save_error(c: &mut Ctx, result: Result<Saved, pg::Error>) -> Reply {
    match result {
        Ok(Saved::Quota) => upload_error(c, 413, "file_quota", "Your files can use at most 10 GB."),
        Ok(Saved::Draft(reason)) => {
            let code = match reason {
                DraftRefusal::Gone => "draft_gone",
                DraftRefusal::Closed => "draft_closed",
            };
            upload_error(c, 409, code, reason.message())
        }
        Ok(Saved::Expired) => bad_link(c),
        Ok(Saved::Done(_, _)) => unreachable!(),
        Err(pg::Error::Io(e)) => disk_error(c, &e),
        Err(e) => docs::failed(c, e),
    }
}

pub async fn upload(owner: i64, r: &Req<'_>, c: &mut Ctx) -> Reply {
    let Some(ctype) = r.header("content-type").and_then(mime) else {
        return web::error(c, 415, "file_type", "Choose an image, a video or a PDF.");
    };
    let Some(name) = r.header("x-file-name").and_then(|s| web::decode(s, false)) else {
        return web::error(c, 400, "file_name", "Send a percent-encoded file name.");
    };
    let (file, bytes) = match receive(c).await {
        Ok(parts) => parts,
        Err(reply) => return reply,
    };
    match save(owner, &clean_name(&name), &ctype, Source::Plain(file), bytes, None).await {
        Ok(Saved::Done(id, saved)) => answer(c, &id, &ctype, saved, None),
        result => save_error(c, result),
    }
}

pub fn disk_error(c: &mut Ctx, e: &io::Error) -> Reply {
    match upload::status(e) {
        413 => web::error(c, 413, "file_size", "A file can be at most 95 MB."),
        400 => web::error(c, 400, "file", "The upload was incomplete."),
        408 => web::error(c, 408, "file_timeout", "The upload timed out. Try again."),
        507 => upload_error(c, 507, "storage", "There is no space for this file."),
        status => web::error(c, status, "file", "Engager could not save the file. Try again."),
    }
}

pub async fn get(owner: i64, id: &str, r: &Req<'_>, c: &mut Ctx) -> Reply {
    if !file_id(id) {
        return web::not_found(c);
    }
    let loaded = async {
        let mut item = None;
        sql::get(&mut *pg::get().await?, owner, id, |row| item = Some((row.name.to_owned(), inline(row.ctype))))
            .await?;
        Ok(item)
    }
    .await;
    let (name, ctype) = match loaded {
        Ok(Some(item)) => item,
        Ok(None) => return web::not_found(c),
        Err(e) => return web::internal(c, e),
    };
    c.header("x-content-type-options", "nosniff");
    c.header("content-security-policy", "sandbox; default-src 'none'");
    let reply = app().files.reply(r, c, id, ctype.map_or(Show::Download(&name), Show::Inline)).await;
    if reply.status == 404 { web::not_found(c) } else { reply }
}

pub async fn delete(owner: i64, id: &str, c: &mut Ctx) -> Reply {
    if !file_id(id) {
        return web::not_found(c);
    }
    let removed = async {
        let mut db = pg::get().await?;
        let mut tx = db.transaction().await?;
        documents::lock(&mut tx, owner, |_| {}).await?;
        let removed = remove_unused(&mut tx, owner, id).await?;
        tx.commit().await?;
        Ok(removed)
    }
    .await;
    match removed {
        Ok(removed) => {
            if removed {
                clean_removed(id).await;
            }
            web::const_json(200, b"{}")
        }
        Err(e) => web::internal(c, e),
    }
}

pub async fn remove_unused(db: &mut pg::Pg, owner: i64, id: &str) -> Result<bool, pg::Error> {
    Ok(file_id(id) && sql::remove(db, owner, id, |_| {}).await? != 0)
}

pub async fn clean_removed(id: &str) {
    if let Err(e) = clean(Some(id)).await {
        web::log_database(&e);
    }
}

async fn clean(requested: Option<&str>) -> Result<bool, pg::Error> {
    let mut db = pg::get().await?;
    let mut tx = db.transaction().await?;
    let mut due = None;
    if let Some(id) = requested {
        sql::claim(&mut tx, id, |row| due = Some(row.id.to_owned())).await?;
    } else {
        sql::due(&mut tx, |row| due = Some(row.id.to_owned())).await?;
    }
    if let Some(id) = &due {
        if id.starts_with("upload:") {
            sql::clear(&mut tx, id).await?;
        } else if let Some(file) =
            id.strip_prefix("unlink:").or_else(|| id.strip_prefix("partial:").and_then(|tail| tail.split(':').nth(1)))
        {
            match app().partials.clean(file).await {
                Ok(true) => sql::clear(&mut tx, id).await?,
                Ok(false) | Err(_) => sql::retry(&mut tx, id).await?,
            }
        } else {
            remove_from_disk(&mut tx, id).await?;
        }
    }
    tx.commit().await?;
    Ok(due.is_some())
}

async fn remove_from_disk(db: &mut pg::Pg, id: &str) -> Result<(), pg::Error> {
    match app().files.remove(id).await {
        Ok(()) => sql::clear(db, id).await?,
        Err(e) if e.kind() == io::ErrorKind::NotFound => sql::clear(db, id).await?,
        Err(_) => {
            log::event("error", "file cleanup deferred", &[]);
            sql::retry(db, id).await?;
        }
    }
    Ok(())
}

pub async fn cleanup() {
    while !rt::draining() {
        match clean(None).await {
            Ok(true) => continue,
            Ok(false) => {}
            Err(_) => log::event("error", "file cleanup unavailable", &[]),
        }
        rt::sleep(Duration::from_secs(60)).await;
    }
}
