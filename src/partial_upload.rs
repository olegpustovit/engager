use crate::{
    agent::value::Value as V,
    app,
    db::{docs, files as sql},
    files,
    upload_link::Link,
    web,
};
use mote::{
    http::{Ctx, Reply, Req},
    rt,
};
use mote_files::clean_name;
use mote_pg as pg;
use std::{
    fs::{self, File, OpenOptions},
    io,
    os::unix::fs::{FileExt, MetadataExt, OpenOptionsExt},
    path::PathBuf,
    sync::Arc,
};

const VERSION: &str = "1.0.0";
const OFFSET_TYPE: &str = "application/offset+octet-stream";

pub struct Directory {
    root: PathBuf,
    files: PathBuf,
}

pub struct Partial {
    file: Arc<File>,
    path: PathBuf,
    final_path: PathBuf,
}

impl Directory {
    pub fn open(files: PathBuf) -> io::Result<Self> {
        let root = files.with_file_name("uploads");
        fs::create_dir_all(&root)?;
        Ok(Self { root, files })
    }

    async fn part(&self, id: &str, create: bool) -> io::Result<Option<Partial>> {
        let path = self.root.join(id);
        let final_path = self.files.join(id);
        rt::blocking(move || {
            let file = match OpenOptions::new().read(true).write(true).create(create).mode(0o600).open(&path) {
                Ok(file) => file,
                Err(e) if e.kind() == io::ErrorKind::NotFound && !create => return Ok(None),
                Err(e) => return Err(e),
            };
            file.try_lock().map_err(io::Error::from)?;
            let opened = file.metadata()?;
            let current = fs::metadata(&path)
                .map_err(|e| if e.kind() == io::ErrorKind::NotFound { io::ErrorKind::WouldBlock.into() } else { e })?;
            if (opened.dev(), opened.ino()) != (current.dev(), current.ino()) {
                return Err(io::ErrorKind::WouldBlock.into());
            }
            Ok(Some(Partial { file: Arc::new(file), path, final_path }))
        })
        .await?
    }

    async fn length(&self, id: &str) -> io::Result<u64> {
        let path = self.root.join(id);
        rt::blocking(move || match fs::metadata(path) {
            Ok(meta) => Ok(meta.len()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(0),
            Err(e) => Err(e),
        })
        .await?
    }

    pub async fn clean(&self, id: &str) -> io::Result<bool> {
        if !files::file_id(id) {
            return Ok(true);
        }
        match self.part(id, false).await {
            Ok(Some(part)) => part.unlink().await.map(|()| true),
            Ok(None) => Ok(true),
            Err(e) if e.kind() == io::ErrorKind::WouldBlock => Ok(false),
            Err(e) => Err(e),
        }
    }
}

impl Partial {
    async fn length(&self) -> io::Result<u64> {
        let file = self.file.clone();
        rt::blocking(move || file.metadata().map(|m| m.len())).await?
    }

    async fn truncate(&self, len: u64) -> io::Result<()> {
        let file = self.file.clone();
        rt::blocking(move || file.set_len(len)).await?
    }

    async fn unlink(&self) -> io::Result<()> {
        let (file, path) = (self.file.clone(), self.path.clone());
        rt::blocking(move || {
            let result = fs::remove_file(path);
            drop(file);
            result
        })
        .await?
    }

    async fn sync(&self) -> io::Result<()> {
        let file = self.file.clone();
        rt::blocking(move || file.sync_all()).await?
    }

    pub async fn publish(&self) -> io::Result<()> {
        let (file, path, final_path) = (self.file.clone(), self.path.clone(), self.final_path.clone());
        rt::blocking(move || {
            match fs::hard_link(&path, &final_path) {
                Ok(()) => {}
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
                    // A crash can leave the final name linked to this same partial file.
                    let (source, target) = (file.metadata()?, fs::metadata(&final_path)?);
                    if (source.dev(), source.ino()) != (target.dev(), target.ino()) {
                        return Err(e);
                    }
                }
                Err(e) => return Err(e),
            }
            File::open(final_path.parent().expect("file directory"))?.sync_all()
        })
        .await?
    }

    async fn inspect(&self, link: &Link) -> io::Result<bool> {
        let (file, ctype) = (self.file.clone(), link.ctype.clone());
        let count = (link.size as usize).min(512);
        rt::blocking(move || {
            let mut prefix = [0; 512];
            file.read_exact_at(&mut prefix[..count], 0)?;
            Ok(matches_type(&ctype, &prefix[..count]))
        })
        .await?
    }

    async fn append(&self, c: &mut Ctx, link: &Link, mut offset: u64, limit: u64) -> io::Result<Option<u64>> {
        let sniff_at = (link.size as u64).min(512);
        if offset >= sniff_at && !self.inspect(link).await? {
            return Ok(None);
        }
        let mut chunk = Vec::with_capacity(64 << 10);
        loop {
            if c.upload.read(&mut chunk).await? == 0 {
                return Ok(Some(offset));
            }
            let next = offset + chunk.len() as u64;
            if next > limit {
                return Err(io::ErrorKind::FileTooLarge.into());
            }
            let file = self.file.clone();
            chunk = rt::blocking(move || {
                file.write_all_at(&chunk, offset)?;
                chunk.clear();
                Ok::<_, io::Error>(chunk)
            })
            .await??;
            if offset < sniff_at && next >= sniff_at && !self.inspect(link).await? {
                return Ok(None);
            }
            offset = next;
        }
    }
}

pub fn matches_type(ctype: &str, bytes: &[u8]) -> bool {
    match ctype {
        "image/png" | "image/apng" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "image/jpeg" => bytes.starts_with(b"\xff\xd8\xff"),
        "image/gif" => bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"),
        "image/webp" => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"),
        "image/avif" | "image/heic" | "image/heif" => {
            let brands: &[&[u8; 4]] = match ctype {
                "image/avif" => &[b"avif", b"avis"],
                "image/heic" => &[b"heic", b"heix", b"hevc", b"hevx"],
                _ => &[b"mif1", b"msf1", b"heic", b"heix"],
            };
            bytes.get(4..8) == Some(b"ftyp")
                && (bytes.get(8..12).is_some_and(|b| brands.iter().any(|brand| b == *brand))
                    || bytes.get(16..).is_some_and(|b| b.as_chunks::<4>().0.iter().any(|b| brands.contains(&b))))
        }
        "image/bmp" => bytes.starts_with(b"BM"),
        "image/tiff" => bytes.starts_with(b"II*\0") || bytes.starts_with(b"MM\0*"),
        "image/x-icon" | "image/vnd.microsoft.icon" => bytes.starts_with(&[0, 0, 1, 0]),
        "video/mp4" | "video/quicktime" | "video/x-m4v" | "video/3gpp" | "video/3gpp2" => {
            [b"ftyp", b"moov", b"mdat", b"wide", b"free"].iter().any(|atom| bytes.get(4..8) == Some(*atom))
        }
        "video/webm" | "video/x-matroska" => bytes.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]),
        "video/x-msvideo" => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"AVI "),
        "video/ogg" => bytes.starts_with(b"OggS"),
        "video/mpeg" => bytes.starts_with(&[0, 0, 1]),
        "video/mp2t" => bytes.first() == Some(&0x47) || bytes.get(4) == Some(&0x47),
        "application/pdf" => bytes.starts_with(b"%PDF-"),
        _ => true,
    }
}

fn method<'a>(r: &Req<'a>) -> &'a str {
    if r.method == "OPTIONS" { r.method } else { r.header("x-http-method-override").unwrap_or(r.method) }
}

pub fn takes_body(r: &Req<'_>) -> bool {
    r.path == "/upload" && matches!(method(r), "PATCH" | "PUT" | "POST")
}

async fn lookup(link: &Link) -> Result<Option<files::Receipt>, pg::Error> {
    files::receipt(&mut *pg::get().await?, link).await
}

async fn reserve(link: &Link) -> Result<Option<files::Saved>, pg::Error> {
    use files::Saved;
    let mut db = pg::get().await?;
    let mut tx = db.transaction().await?;
    docs::lock(&mut tx, link.owner, |_| {}).await?;
    let key = link.partial_key();
    let result = if let Some(saved) = files::receipt(&mut tx, link).await? {
        Some(Saved::Done(link.id.clone(), saved))
    } else if let Some(reason) = files::draft_refusal(&mut tx, link.owner, &link.draft).await? {
        Some(Saved::Draft(reason))
    } else if !files::has_quota(&mut tx, link.owner, &key, link.size).await? {
        Some(Saved::Quota)
    } else {
        sql::reserve_partial(&mut tx, &key).await?;
        None
    };
    tx.commit().await?;
    Ok(result)
}

fn offset(c: &mut Ctx, code: u16, bytes: u64) -> Reply {
    c.header("upload-offset", &bytes.to_string());
    web::text(code, b"")
}

fn done(c: &mut Ctx, method: &str, link: &Link, saved: files::Receipt) -> Reply {
    match method {
        "HEAD" => offset(c, 200, link.size as u64),
        "PATCH" => offset(c, 204, link.size as u64),
        _ => files::answer(c, &link.id, &link.ctype, saved, Some(link)),
    }
}

fn io_error(c: &mut Ctx, e: &io::Error) -> Reply {
    if e.kind() == io::ErrorKind::WouldBlock {
        web::error(c, 423, "upload_busy", "Another request is writing this file. Check its offset and try again.")
    } else {
        files::disk_error(c, e)
    }
}

async fn finish(c: &mut Ctx, method: &str, link: &Link, part: &Partial) -> Reply {
    if method == "HEAD" {
        match part.inspect(link).await {
            Ok(true) => {}
            Ok(false) => return refuse_type(c, link, part).await,
            Err(e) => return io_error(c, &e),
        }
    }
    if let Err(e) = part.sync().await {
        return io_error(c, &e);
    }
    match files::save(link.owner, &link.name, &link.ctype, files::Source::Partial(part), link.size, Some(link)).await {
        Ok(files::Saved::Done(_, saved)) => {
            // The committed cleanup row covers a crash before this unlink.
            let _ = part.unlink().await;
            done(c, method, link, saved)
        }
        result => {
            if matches!(result, Ok(files::Saved::Draft(_) | files::Saved::Expired)) {
                discard(link, part).await;
            }
            files::save_error(c, result)
        }
    }
}

async fn refuse_type(c: &mut Ctx, link: &Link, part: &Partial) -> Reply {
    discard(link, part).await;
    files::upload_error(c, 415, "file_type", "The file contents do not match its type.")
}

async fn discard(link: &Link, part: &Partial) {
    if part.unlink().await.is_ok() {
        let result = async { sql::clear(&mut *pg::get().await?, &link.partial_key()).await }.await;
        if let Err(e) = result {
            web::log_database(&e);
        }
    }
}

pub async fn route(r: &Req<'_>, c: &mut Ctx) -> Reply {
    let method = method(r);
    if method == "OPTIONS" {
        c.header("tus-version", VERSION);
        c.header("tus-max-size", &files::FILE_BYTES.to_string());
        return web::text(204, b"");
    }
    c.header("tus-resumable", VERSION);
    if !matches!(method, "HEAD" | "PATCH" | "PUT" | "POST") {
        c.header("allow", "HEAD, PATCH, PUT, POST, OPTIONS");
        return web::error(c, 405, "method", "Use HEAD, PATCH or PUT on this upload link.");
    }
    let Some(link) = web::param(r.query, "t").and_then(Link::verify) else { return files::bad_link(c) };
    if (matches!(method, "HEAD" | "PATCH") || r.header("tus-resumable").is_some())
        && r.header("tus-resumable") != Some(VERSION)
    {
        c.header("tus-version", VERSION);
        return web::error(c, 412, "tus_version", "Send Tus-Resumable: 1.0.0.");
    }
    let size = link.size as u64;
    if method == "HEAD" {
        c.header("upload-length", &size.to_string());
    }
    let posted_offset = if method == "PATCH" {
        if r.header("content-type") != Some(OFFSET_TYPE) {
            return web::error(c, 415, "file_type", "Send Content-Type: application/offset+octet-stream.");
        }
        let Some(offset) = r.header("upload-offset").and_then(|h| h.parse::<u64>().ok()) else {
            return web::error(c, 400, "upload_offset", "Send the current Upload-Offset.");
        };
        offset
    } else {
        0
    };
    match lookup(&link).await {
        Ok(Some(_)) if method == "PATCH" && posted_offset != size => return conflict(c, size),
        Ok(Some(saved)) => return done(c, method, &link, saved),
        Ok(None) => {}
        Err(e) => return web::internal(c, e),
    }
    if method == "HEAD" {
        match app().partials.length(&link.id).await {
            Ok(bytes) if bytes < size => return offset(c, 200, bytes),
            Ok(_) => {}
            Err(e) => return io_error(c, &e),
        }
    } else {
        if method != "PATCH" && size > files::SINGLE_BYTES {
            return web::error(c, 413, "file_size", "Upload files over 95 MB with PATCH in parts.");
        }
        if method != "PATCH" && c.upload.len().is_some_and(|len| len != size) {
            return web::error(c, 400, "file_size", "Send the declared number of bytes or resume with PATCH.");
        }
        if c.upload.len().is_some_and(|len| len > files::SINGLE_BYTES) {
            return web::error(c, 413, "file_size", "This request exceeds the 95 MB request limit.");
        }
        if posted_offset > size {
            return web::error(
                c,
                409,
                "upload_offset",
                "The offset exceeds the file size. Use HEAD to find where to resume.",
            );
        }
    }
    let reserve_result = reserve(&link).await;
    match reserve_result {
        Ok(Some(files::Saved::Done(_, saved))) if method != "PATCH" || posted_offset == size => {
            return done(c, method, &link, saved);
        }
        Ok(Some(files::Saved::Done(_, _))) => return conflict(c, size),
        Ok(None) => {}
        Ok(Some(err)) => {
            if matches!(err, files::Saved::Draft(_))
                && let Ok(Some(part)) = app().partials.part(&link.id, false).await
            {
                discard(&link, &part).await;
            }
            return files::save_error(c, Ok(err));
        }

        Err(e) => return web::internal(c, e),
    }
    let part = match app().partials.part(&link.id, method != "HEAD").await {
        Ok(Some(part)) => part,
        Ok(None) => {
            return match lookup(&link).await {
                Ok(Some(saved)) => done(c, method, &link, saved),
                Ok(None) => offset(c, 200, 0),
                Err(e) => web::internal(c, e),
            };
        }
        Err(e) => return io_error(c, &e),
    };
    // The writer ahead of us may have finished between the first receipt lookup and opening the file.
    match lookup(&link).await {
        Ok(Some(saved)) if method != "PATCH" || posted_offset == size => {
            let _ = part.unlink().await;
            return done(c, method, &link, saved);
        }
        Ok(Some(_)) => {
            let _ = part.unlink().await;
            return conflict(c, size);
        }
        Ok(None) => {}
        Err(e) => return web::internal(c, e),
    }
    let current = match part.length().await {
        Ok(bytes) => bytes,
        Err(e) => return io_error(c, &e),
    };
    if method == "HEAD" {
        return if current == size { finish(c, method, &link, &part).await } else { offset(c, 200, current) };
    }
    if current != posted_offset {
        return conflict(c, current);
    }
    let remaining = size - current;
    let max = remaining.min(files::SINGLE_BYTES);
    if c.upload.len().is_some_and(|len| len > max) {
        return web::error(
            c,
            413,
            "file_size",
            "This request exceeds the remaining upload size or the 95 MB request limit.",
        );
    }
    if let Err(e) = app().files.create(Some(c.upload.len().unwrap_or(max))).await {
        return io_error(c, &e);
    }
    match part.append(c, &link, current, current + max).await {
        Ok(None) => refuse_type(c, &link, &part).await,
        Ok(Some(bytes)) if bytes == size => finish(c, method, &link, &part).await,
        Ok(Some(bytes)) if method == "PATCH" => offset(c, 204, bytes),
        Ok(_) => web::error(c, 400, "file_size", "Send the declared number of bytes or resume with PATCH."),
        Err(e) if e.kind() == io::ErrorKind::FileTooLarge => match part.truncate(current).await {
            Ok(()) => web::error(
                c,
                413,
                "file_size",
                "This request exceeds the remaining upload size or the 95 MB request limit.",
            ),
            Err(e) => io_error(c, &e),
        },
        Err(e) => io_error(c, &e),
    }
}

fn conflict(c: &mut Ctx, current: u64) -> Reply {
    c.header("upload-offset", &current.to_string());
    web::error(c, 409, "upload_offset", "The upload offset changed. Use HEAD to find where to resume.")
}

pub async fn create(owner: i64, r: &Req<'_>, c: &mut Ctx) -> Reply {
    let input = std::str::from_utf8(r.body).ok().and_then(V::parse).unwrap_or_default();
    let name = input.s("name");
    let ctype = files::mime(input.s("type")).or_else(|| files::extension_type(name).map(str::to_owned));
    let Some(ctype) = ctype else { return web::error(c, 415, "file_type", "Choose an image, a video or a PDF.") };
    let Some(size) = input.get("size").int().filter(|n| (1..=files::FILE_BYTES as i64).contains(n)) else {
        return web::error(c, 413, "file_size", "A file can be at most 1 GB and must contain data.");
    };
    let draft = input.s("draft");
    if name.is_empty() || (!draft.is_empty() && !crate::docs::valid_id(draft)) {
        return web::error(c, 400, "file", "Send a file name and a valid draft id if needed.");
    }
    let result = async {
        let mut db = pg::get().await?;
        if let Some(reason) = files::draft_refusal(&mut db, owner, draft).await? {
            return Ok(Err(files::Saved::Draft(reason)));
        }
        let link = Link::new(files::new_id(&mut db).await?, owner, draft, size, &ctype, clean_name(name), "");
        let mut descriptor = link.descriptor(&mut db, None).await?;
        descriptor.set("contentType", ctype.as_str());
        Ok(Ok(descriptor))
    }
    .await;
    match result {
        Ok(Ok(body)) => {
            body.write(&mut c.out);
            web::json(200)
        }
        Ok(Err(err)) => files::save_error(c, Ok(err)),
        Err(e) => web::internal(c, e),
    }
}
