use crate::{
    app,
    db::{docs as documents, files as sql},
    web,
};
use mote::{
    http::{Ctx, Reply, Req},
    json as j, log, rt, upload,
};
use mote_files::{Show, clean_name};
use mote_pg as pg;
use std::{io, time::Duration};

pub const FILE_BYTES: u64 = 20 << 20;
const USER_BYTES: i64 = 1 << 30;

async fn new_id(db: &mut pg::Pg) -> Result<String, pg::Error> {
    let mut id = None;
    documents::new_id(db, |row| id = Some(row.id.to_owned())).await?;
    id.ok_or_else(web::missing_row)
}

fn file_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

fn mime(raw: &str) -> Option<String> {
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

pub async fn upload(owner: i64, r: &Req<'_>, c: &mut Ctx) -> Reply {
    let Some(ctype) = r.header("content-type").and_then(mime) else {
        return web::error(c, 415, "file_type", "Choose an image, a video or a PDF.");
    };
    let Some(name) = r.header("x-file-name").and_then(|s| web::decode(s, false)) else {
        return web::error(c, 400, "file_name", "Send a percent-encoded file name.");
    };
    let name = clean_name(&name);
    if c.upload.len().is_some_and(|n| n > FILE_BYTES) {
        return web::error(c, 413, "file_size", "A file can be at most 20 MB.");
    }
    let dir = &app().files;
    let mut file = match dir.create(c.upload.len()).await {
        Ok(file) => file,
        Err(e) => return disk_error(c, &e),
    };
    let mut bytes = 0;
    loop {
        let chunk = match c.upload.next().await {
            Ok(Some(chunk)) => chunk,
            Ok(None) => break,
            Err(e) => return disk_error(c, &e),
        };
        bytes += chunk.len() as i64;
        if bytes > FILE_BYTES as i64 {
            return web::error(c, 413, "file_size", "A file can be at most 20 MB.");
        }
        if let Err(e) = file.write(chunk).await {
            return disk_error(c, &e);
        }
    }
    let added = async {
        let mut db = pg::get().await?;
        let id = new_id(&mut db).await?;
        // Reserve the name before it can appear on disk. A killed uploader leaves this record.
        sql::reserve(&mut db, &id).await?;
        let mut tx = db.transaction().await?;
        if sql::claim(&mut tx, &id, |_| {}).await? == 0 {
            tx.rollback().await?;
            return Err(web::missing_row());
        }
        documents::lock(&mut tx, owner, |_| {}).await?;
        let mut usage = 0;
        sql::usage(&mut tx, owner, |row| usage = row.bytes).await?;
        if usage + bytes > USER_BYTES {
            sql::clear(&mut tx, &id).await?;
            tx.commit().await?;
            return Ok(None);
        }
        sql::add(&mut tx, &id, owner, &name, &ctype, bytes).await?;
        file.commit(&id).await?;
        sql::clear(&mut tx, &id).await?;
        tx.commit().await?;
        Ok(Some(id))
    }
    .await;
    match added {
        Ok(Some(id)) => {
            c.out.extend_from_slice(b"{\"id\":");
            j::str(&mut c.out, id.as_bytes());
            c.out.extend_from_slice(b",\"contentType\":");
            j::str(&mut c.out, ctype.as_bytes());
            c.out.extend_from_slice(b",\"sizeBytes\":");
            j::num(&mut c.out, bytes, 1);
            c.out.push(b'}');
            web::json(200)
        }
        Ok(None) => web::error(c, 413, "file_quota", "Your files can use at most 1 GB."),
        Err(pg::Error::Io(e)) => disk_error(c, &e),
        Err(e) => web::internal(c, e),
    }
}

fn disk_error(c: &mut Ctx, e: &io::Error) -> Reply {
    match upload::status(e) {
        413 => web::error(c, 413, "file_size", "A file can be at most 20 MB."),
        400 => web::error(c, 400, "file", "The upload was incomplete."),
        408 => web::error(c, 408, "file_timeout", "The upload timed out. Try again."),
        507 => web::error(c, 507, "storage", "There is no space for this file."),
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
    let removed = async { sql::remove(&mut *pg::get().await?, owner, id, |_| {}).await }.await;
    match removed {
        Ok(0) => web::const_json(200, b"{}"),
        Ok(_) => {
            if let Err(e) = clean(Some(id)).await {
                return web::internal(c, e);
            }
            web::const_json(200, b"{}")
        }
        Err(e) => web::internal(c, e),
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
        match app().files.remove(id).await {
            Ok(()) => sql::clear(&mut tx, id).await?,
            Err(e) if e.kind() == io::ErrorKind::NotFound => sql::clear(&mut tx, id).await?,
            Err(_) => {
                log::event("error", "file cleanup deferred", &[]);
                sql::retry(&mut tx, id).await?;
            }
        }
    }
    tx.commit().await?;
    Ok(due.is_some())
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
