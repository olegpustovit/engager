use crate::CHANGES;
use mote::{
    http::{Body, Ctx, Reply},
    json as j,
    log::{self, F},
};
use mote_pg as pg;
use std::{borrow::Cow, io};

pub fn json(status: u16) -> Reply {
    Reply { status, ctype: "application/json", extra: "", body: Body::Out }
}

pub fn text(status: u16, body: &'static [u8]) -> Reply {
    Reply { status, ctype: "text/plain; charset=utf-8", extra: "", body: Body::Static(body) }
}

pub fn const_json(status: u16, body: &'static [u8]) -> Reply {
    Reply { status, ctype: "application/json", extra: "", body: Body::Static(body) }
}

pub fn error(c: &mut Ctx, status: u16, code: &str, message: &str) -> Reply {
    c.out.clear();
    c.out.extend_from_slice(b"{\"error\":");
    j::str(&mut c.out, code.as_bytes());
    c.out.extend_from_slice(b",\"message\":");
    j::str(&mut c.out, message.as_bytes());
    c.out.push(b'}');
    json(status)
}

pub fn not_found(c: &mut Ctx) -> Reply {
    error(c, 404, "not_found", "That item was not found.")
}

pub fn sign_in() -> Reply {
    const_json(401, br#"{"error":"sign_in"}"#)
}

pub fn log_database(e: &pg::Error) {
    // Database errors can contain private values. Log only the SQL state.
    log::event("error", "database request failed", &[("state", F::S(e.sqlstate().unwrap_or("io")))]);
}

pub fn internal(c: &mut Ctx, e: pg::Error) -> Reply {
    log_database(&e);
    error(c, 500, "internal", "Engager could not reach its data. Try again.")
}

pub fn missing_row() -> pg::Error {
    io::Error::other("expected a row").into()
}

pub async fn finish(mut tx: pg::Transaction<'_>, changed: bool) -> Result<(), pg::Error> {
    if changed {
        tx.notify(CHANGES, "").await?;
    }
    tx.commit().await
}

pub fn param<'a>(query: &'a str, name: &str) -> Option<&'a str> {
    query.split('&').filter_map(|s| s.split_once('=')).find_map(|(k, v)| (k == name).then_some(v))
}

pub fn decode(text: &str, form: bool) -> Option<Cow<'_, str>> {
    if !text.contains('%') && !(form && text.contains('+')) {
        return Some(Cow::Borrowed(text));
    }
    let mut bytes = text.bytes();
    let mut decoded = Vec::with_capacity(text.len());
    while let Some(b) = bytes.next() {
        decoded.push(match b {
            b'%' => (bytes.next()? as char).to_digit(16)? as u8 * 16 + (bytes.next()? as char).to_digit(16)? as u8,
            b'+' if form => b' ',
            _ => b,
        });
    }
    String::from_utf8(decoded).ok().map(Cow::Owned)
}
