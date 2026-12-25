use crate::{
    app,
    db::{account as sql, docs},
    web,
};
use mote::{
    http::{Ctx, Reply, Req},
    json as j,
};
use mote_auth::{Provider, Sessions};
use mote_pg as pg;

const SESSIONS: Sessions = Sessions::DEFAULT;
const NEXT: &str = "__Host-engager-next";
const CLEAR_NEXT: &str = "__Host-engager-next=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0";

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

pub async fn login(r: &Req<'_>, c: &mut Ctx) -> Reply {
    let resume = web::param(r.query, "return_to").and_then(|p| web::decode(p, true));
    let next = web::param(r.query, "next").and_then(|p| web::decode(p, true));
    let next = resume
        .as_deref()
        .and_then(mote_auth::oauth::OAuth::return_to)
        .or_else(|| next.as_deref().filter(|p| local(p)))
        .unwrap_or("/");
    let next = encode_cookie(next);
    match app().signin.begin().await {
        Ok(begin) => {
            c.header("set-cookie", &begin.cookie);
            c.header("set-cookie", &format!("{NEXT}={next}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=600"));
            c.header("location", &begin.location);
            web::text(302, b"")
        }
        Err(_) => web::error(c, 502, "identity_provider", "The sign-in service is unavailable. Try again."),
    }
}

pub async fn callback(r: &Req<'_>, c: &mut Ctx) -> Reply {
    c.header("set-cookie", Provider::CLEAR_COOKIE);
    c.header("set-cookie", CLEAR_NEXT);
    let cookie = r.header("cookie");
    let who = match app().signin.finish(r.query, cookie).await {
        Ok(who) => who,
        Err(_) => return web::error(c, 400, "sign_in_failed", "Sign-in failed. Start again."),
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
            let next = cookie
                .into_iter()
                .flat_map(|s| s.split(';'))
                .filter_map(|s| s.trim().split_once('='))
                .find_map(|(name, value)| (name == NEXT).then_some(value))
                .and_then(|encoded| web::decode(encoded, false));
            let next =
                next.as_deref().filter(|p| mote_auth::oauth::OAuth::return_to(p).is_some() || local(p)).unwrap_or("/");
            c.header("set-cookie", &session);
            c.header("location", next);
            web::text(302, b"")
        }
        Err(e) => web::internal(c, e),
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
