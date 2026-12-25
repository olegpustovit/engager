use crate::{
    app,
    db::{account as sql, docs},
    web,
};
use mote::{
    http::{Body, Ctx, Reply, Req},
    json as j,
    log::{self, F},
};
use mote_auth::{Error, Provider, Sessions};
use mote_pg as pg;
use std::{borrow::Cow, io::Write};

const SESSIONS: Sessions = Sessions::DEFAULT;
const NEXT: [&str; 4] =
    ["__Host-engager-next", "__Host-engager-next-2", "__Host-engager-next-3", "__Host-engager-next-4"];
const COOKIE_OPTIONS: &str = "Path=/; Secure; HttpOnly; SameSite=Lax";
const COOKIE_CHUNK: usize = 3250;

pub async fn owner(cookie: Option<&str>) -> Result<Option<i64>, pg::Error> {
    Ok(SESSIONS.user(cookie).await?.and_then(|id| id.parse().ok()).filter(|id| *id > 0))
}

pub async fn me(owner: i64, c: &mut Ctx) -> Reply {
    let me = async {
        sql::me(&mut *pg::get().await?, owner, |row| {
            let out = &mut c.out;
            out.extend_from_slice(b"{\"name\":");
            j::str(out, row.name.as_bytes());
            out.extend_from_slice(b",\"email\":");
            j::str(out, row.email.as_bytes());
            out.extend_from_slice(b",\"ai\":");
            if let (Some(provider), Some(model), Some(hint)) = (row.provider, row.model, row.hint) {
                out.extend_from_slice(b"{\"provider\":");
                j::str(out, provider.as_bytes());
                out.extend_from_slice(b",\"model\":");
                j::str(out, model.as_bytes());
                out.extend_from_slice(b",\"hint\":");
                j::str(out, hint.as_bytes());
                out.push(b'}');
            } else {
                out.extend_from_slice(b"null");
            }
            out.push(b'}');
        })
        .await
    }
    .await;
    match me {
        Ok(0) => web::sign_in(),
        Ok(_) => web::json(200),
        Err(e) => web::internal(c, e),
    }
}

fn local(path: &str) -> bool {
    path.starts_with('/')
        && !path.starts_with("//")
        && path.len() <= 3000
        && !path.bytes().any(|b| !(0x21..=0x7e).contains(&b) || matches!(b, b'\\' | b';' | b',' | b'"'))
        && web::decode(path, false).is_some_and(|p| !p.starts_with("//") && !p.contains(['\\', '\r', '\n', '\0']))
}

#[derive(Clone, Copy)]
pub enum SignInFailure {
    AccessDenied,
    Refused,
    InvalidFlow,
    Provider,
    Database,
    Origin,
}

impl From<Error> for SignInFailure {
    fn from(error: Error) -> Self {
        match error {
            // mote-auth returns Denied only after checking the state cookie and callback issuer.
            Error::Denied(reason) if reason == "access_denied" => Self::AccessDenied,
            Error::Denied(_) => Self::Refused,
            Error::Flow(_) | Error::Token(_) => Self::InvalidFlow,
            Error::Io(_) | Error::Provider(_) | Error::Config(_) => Self::Provider,
        }
    }
}

impl SignInFailure {
    pub fn reply(self, c: &mut Ctx, next: &str) -> Reply {
        let (status, reason, message) = match self {
            Self::AccessDenied => (
                403,
                "access_denied",
                "Microapps ID didn’t let this account into Engager. Ask an admin to allow it, then try again.",
            ),
            Self::Refused => (400, "provider_refused", "Try again."),
            Self::InvalidFlow => (400, "invalid_flow", "Try again."),
            Self::Provider => (502, "provider_unavailable", "The Microapps ID service is unavailable. Try again."),
            Self::Database => (500, "database_unavailable", "Engager is unavailable. Try again."),
            Self::Origin => (403, "origin", "Try again."),
        };
        let title = match self {
            Self::AccessDenied => "You don’t have access yet",
            _ => "Sign-in didn’t finish",
        };
        log::event("warn", "sign-in failed", &[("reason", F::S(reason))]);
        c.out.extend_from_slice(b"<!doctype html><html lang=\"en\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">");
        write!(c.out, "<title>{title} · Engager</title><style>{}</style><main class=\"sign-in-failure\"><h1>{title}</h1><p>{message}</p><a href=\"/auth/login", crate::CONSENT_CSS).expect("writing to Vec");
        if next != "/" {
            // The caller validated the path. Encode it again for a quoted HTML attribute and query value.
            let param = if mote_auth::oauth::OAuth::return_to(next).is_some() { "return_to" } else { "next" };
            write!(c.out, "?{param}={}", encode_cookie(next)).expect("writing to Vec");
        }
        c.out.extend_from_slice(b"\">Try again</a></main></html>");
        Reply { status, ctype: "text/html; charset=utf-8", extra: "", body: Body::Out }
    }
}

fn clear_sign_in(c: &mut Ctx) {
    c.header("set-cookie", Provider::CLEAR_COOKIE);
    for name in NEXT {
        c.header("set-cookie", &format!("{name}=; {COOKIE_OPTIONS}; Max-Age=0"));
    }
}

fn return_path(cookie: Option<&str>) -> Cow<'static, str> {
    let mut chunks = [""; NEXT.len()];
    for (name, value) in cookie.into_iter().flat_map(|s| s.split(';')).filter_map(|s| s.trim().split_once('=')) {
        if let Some(i) = NEXT.iter().position(|&n| n == name) {
            chunks[i] = value;
        }
    }
    let encoded = chunks.concat();
    match web::decode(&encoded, false) {
        Some(next) if mote_auth::oauth::OAuth::return_to(&next).is_some() || local(&next) => {
            Cow::Owned(next.into_owned())
        }
        _ => Cow::Borrowed("/"),
    }
}

pub async fn login(r: &Req<'_>, c: &mut Ctx) -> Reply {
    let resume = web::param(r.query, "return_to").and_then(|p| web::decode(p, true));
    let next = web::param(r.query, "next").and_then(|p| web::decode(p, true));
    let next = resume
        .as_deref()
        .and_then(mote_auth::oauth::OAuth::return_to)
        .or_else(|| next.as_deref().filter(|p| local(p)))
        .unwrap_or("/");
    match app().signin.begin().await {
        Ok(begin) => {
            let next = encode_cookie(next);
            c.header("set-cookie", &begin.cookie);
            // The full OAuth return URL can exceed one browser cookie.
            for (i, name) in NEXT.iter().enumerate() {
                let from = (i * COOKIE_CHUNK).min(next.len());
                let to = ((i + 1) * COOKIE_CHUNK).min(next.len());
                let part = &next[from..to];
                let age = if part.is_empty() { 0 } else { 600 };
                c.header("set-cookie", &format!("{name}={part}; {COOKIE_OPTIONS}; Max-Age={age}"));
            }
            c.header("location", &begin.location);
            web::text(302, b"")
        }
        Err(error) => {
            clear_sign_in(c);
            SignInFailure::from(error).reply(c, next)
        }
    }
}

pub async fn callback(r: &Req<'_>, c: &mut Ctx) -> Reply {
    clear_sign_in(c);
    let cookie = r.header("cookie");
    let next = return_path(cookie);
    let who = match app().signin.finish(r.query, cookie).await {
        Ok(who) => who,
        Err(error) => return SignInFailure::from(error).reply(c, &next),
    };
    let saved = async {
        let mut db = pg::get().await?;
        let mut tx = db.transaction().await?;
        let mut owner = None;
        let subject = format!("{}\n{}", who.issuer(), who.subject());
        let email = who.email().unwrap_or_default();
        docs::account(&mut tx, &subject, email, who.name().unwrap_or(email), |row| owner = Some(row.id)).await?;
        let owner = owner.ok_or_else(web::missing_row)?;
        docs::init_guide(&mut tx, owner).await?;
        tx.commit().await?;
        drop(db);
        SESSIONS.start(cookie, &owner.to_string()).await
    }
    .await;
    match saved {
        Ok(session) => {
            c.header("set-cookie", &session);
            c.header("location", &next);
            web::text(302, b"")
        }
        Err(e) => {
            web::log_database(&e);
            SignInFailure::Database.reply(c, &next)
        }
    }
}

pub async fn logout(r: &Req<'_>, c: &mut Ctx) -> Reply {
    match SESSIONS.end(r.header("cookie")).await {
        Ok(cookie) => {
            c.header("set-cookie", &cookie);
            web::const_json(200, b"{}")
        }
        Err(e) => web::internal(c, e),
    }
}

fn encode_cookie(path: &str) -> String {
    use std::fmt::Write;
    let mut encoded = String::new();
    for b in path.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'/' | b'-' | b'.' | b'_') {
            encoded.push(b as char);
        } else {
            write!(encoded, "%{b:02X}").expect("writing to String");
        }
    }
    encoded
}

pub async fn oauth_subject(r: &Req<'_>) -> Result<Option<String>, pg::Error> {
    Ok(owner(r.header("cookie")).await?.map(|owner| owner.to_string()))
}

pub async fn connections(owner: i64, c: &mut Ctx) -> Reply {
    c.out.push(b'[');
    let connections = app()
        .oauth
        .connections(&owner.to_string(), |row| {
            if c.out.last() == Some(&b'}') {
                c.out.push(b',');
            }
            c.out.extend_from_slice(b"{\"id\":");
            j::str(&mut c.out, row.id.as_bytes());
            c.out.extend_from_slice(b",\"name\":");
            j::str(&mut c.out, row.name.as_bytes());
            c.out.extend_from_slice(b",\"created\":");
            j::rfc3339(&mut c.out, row.created + 946_684_800_000_000);
            c.out.extend_from_slice(b",\"lastUsed\":");
            if let Some(last) = row.last_used {
                j::rfc3339(&mut c.out, last + 946_684_800_000_000);
            } else {
                c.out.extend_from_slice(b"null");
            }
            c.out.push(b'}');
        })
        .await;
    match connections {
        Ok(_) => {
            c.out.push(b']');
            web::json(200)
        }
        Err(e) => web::internal(c, e),
    }
}

pub async fn disconnect(owner: i64, id: &str, c: &mut Ctx) -> Reply {
    match app().oauth.disconnect(&owner.to_string(), id).await {
        Ok(_) => web::const_json(200, b"{}"),
        Err(e) => web::internal(c, e),
    }
}
