use crate::{
    app,
    db::{ai as sql, docs},
    web,
};
use mote::{
    client,
    http::{Ctx, Reply, Req},
    json::{self as j, Val},
    rt,
};
use mote_pg as pg;
use mote_tls::Tls;
use std::{borrow::Cow, io, time::Duration};

pub const PROMPT_BYTES: usize = 100 << 10;
const DIAL_TIME: Duration = Duration::from_secs(90);

#[derive(Clone, Copy)]
enum Provider {
    Anthropic,
    OpenAi,
    OpenRouter,
}

impl Provider {
    fn parse(name: &str) -> Option<Self> {
        Some(match name {
            "anthropic" => Self::Anthropic,
            "openai" => Self::OpenAi,
            "openrouter" => Self::OpenRouter,
            _ => return None,
        })
    }

    fn host(self) -> &'static str {
        match self {
            Self::Anthropic => "api.anthropic.com",
            Self::OpenAi => "api.openai.com",
            Self::OpenRouter => "openrouter.ai",
        }
    }

    fn models(self) -> &'static str {
        match self {
            Self::Anthropic => "/v1/models?limit=1000",
            Self::OpenAi => "/v1/models",
            Self::OpenRouter => "/api/v1/models/user",
        }
    }

    fn completion(self) -> (&'static str, &'static [u8]) {
        match self {
            Self::Anthropic => ("/v1/messages", b",\"max_tokens\":8000"),
            Self::OpenAi => ("/v1/chat/completions", b",\"max_completion_tokens\":8000,\"store\":false"),
            Self::OpenRouter => ("/api/v1/chat/completions", b",\"max_tokens\":8000"),
        }
    }
}

fn field<'a>(input: &'a [u8], name: &str) -> Option<Val<'a>> {
    let mut field = None;
    j::object(input, |key, value| {
        if key == name {
            field = Some(value);
        }
        true
    })?;
    field
}

fn string<'a>(input: &'a [u8], name: &str) -> Option<Cow<'a, str>> {
    match field(input, name)? {
        Val::Str(s) => Some(s),
        _ => None,
    }
}

fn raw<'a>(input: &'a [u8], name: &str) -> Option<&'a [u8]> {
    match field(input, name)? {
        Val::Raw(s) => Some(s.as_bytes()),
        _ => None,
    }
}

async fn request(provider: Provider, key: &str, path: &str, post: Option<Vec<u8>>) -> io::Result<Vec<u8>> {
    if key.is_empty() || !key.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(io::Error::other("invalid key format"));
    }
    let host = provider.host();
    let auth = match provider {
        Provider::Anthropic => format!("x-api-key: {key}\r\nanthropic-version: 2026-10-21\r\n"),
        _ => format!("authorization: Bearer {key}\r\n"),
    };
    let method = if post.is_some() { "POST" } else { "GET" };
    let body = post.unwrap_or_default();
    let mut wire = format!("{method} {path} HTTP/1.1\r\nhost: {host}\r\n{auth}content-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", body.len()).into_bytes();
    wire.extend(&body);
    let mut response = client::send(Tls::connect(host, 443).await?, &wire).await?.limit(8 << 20);
    if response.status != 200 {
        return Err(io::Error::other("provider rejected the request"));
    }
    let mut output = Vec::new();
    while let Some(piece) = response.next().await? {
        output.extend_from_slice(piece);
    }
    Ok(output)
}

#[derive(Ord, PartialOrd, Eq, PartialEq)]
enum Created {
    Timestamp(i64),
    Date(String),
}

async fn model_list(provider: Provider, key: &str) -> Option<Vec<(Created, String)>> {
    let list = request(provider, key, provider.models(), None).await.ok()?;
    let mut models = Vec::new();
    j::array(raw(&list, "data")?, |entry| {
        let Val::Raw(entry) = entry else { return false };
        let Some(id) = string(entry.as_bytes(), "id") else { return false };
        let created = match provider {
            Provider::Anthropic => {
                Created::Date(string(entry.as_bytes(), "created_at").unwrap_or_default().into_owned())
            }
            _ => Created::Timestamp(match field(entry.as_bytes(), "created") {
                Some(Val::Num(n)) => n.parse().unwrap_or_default(),
                _ => 0,
            }),
        };
        models.push((created, id.into_owned()));
        true
    })?;
    models.sort_unstable_by(|a, b| b.cmp(a));
    Some(models)
}

fn prompt_text(provider: Provider, input: &[u8]) -> Option<String> {
    let mut text = String::new();
    if matches!(provider, Provider::Anthropic) {
        j::array(raw(input, "content")?, |entry| {
            if let Val::Raw(block) = entry
                && string(block.as_bytes(), "type").as_deref() == Some("text")
                && let Some(part) = string(block.as_bytes(), "text")
            {
                text.push_str(&part);
            }
            true
        })?;
    } else {
        let mut first = true;
        j::array(raw(input, "choices")?, |entry| {
            if first
                && let Val::Raw(choice) = entry
                && let Some(message) = raw(choice.as_bytes(), "message")
                && let Some(part) = string(message, "content")
            {
                text.push_str(&part);
            }
            first = false;
            true
        })?;
    }
    (!text.is_empty()).then_some(text)
}

fn provider_failed(c: &mut Ctx) -> Reply {
    web::error(
        c,
        502,
        "provider",
        "The AI provider could not complete the request. Check the key and model, or try again.",
    )
}

fn no_key(c: &mut Ctx) -> Reply {
    web::error(c, 409, "no_key", "Add an AI key in Connections first.")
}

pub async fn put(owner: i64, r: &Req<'_>, c: &mut Ctx) -> Reply {
    let Some(name) = string(r.body, "provider") else { return bad_key(c) };
    let Some(provider) = Provider::parse(&name) else { return bad_key(c) };
    let Some(key) = string(r.body, "key") else { return bad_key(c) };
    let Some(model) = string(r.body, "model") else { return bad_key(c) };
    let key = key.trim();
    let model = model.trim();
    if !(1..=512).contains(&key.len())
        || !key.bytes().all(|b| b.is_ascii_graphic())
        || !(1..=250).contains(&model.len())
    {
        return bad_key(c);
    }
    let lookup = rt::timeout(DIAL_TIME, model_list(provider, key));
    let Some(Ok(Some(models))) = c.while_connected(lookup).await else { return provider_failed(c) };
    if !models.iter().any(|(_, id)| id == model) {
        return web::error(c, 400, "model", "The selected model is unavailable with this key.");
    }
    let sealed = mote_tls::seal(&app().kek, &owner.to_be_bytes(), key.as_bytes());
    let hint = key.get(key.len().saturating_sub(4)..).unwrap_or_default();
    let stored = async { sql::store(&mut *pg::get().await?, owner, &name, model, &sealed, hint).await }.await;
    match stored {
        Ok(()) => web::const_json(200, b"{}"),
        Err(e) => web::internal(c, e),
    }
}

fn bad_key(c: &mut Ctx) -> Reply {
    web::error(c, 400, "ai_key", "Send a supported provider, API key and model.")
}

pub async fn delete(owner: i64, c: &mut Ctx) -> Reply {
    let deleted = async { sql::remove(&mut *pg::get().await?, owner).await }.await;
    match deleted {
        Ok(()) => web::const_json(200, b"{}"),
        Err(e) => web::internal(c, e),
    }
}

struct Key {
    provider: Provider,
    key: String,
    model: String,
}

async fn load(db: &mut pg::Pg, owner: i64) -> Result<Option<Key>, pg::Error> {
    let mut loaded = None;
    let found = sql::get(db, owner, |row| {
        let provider = Provider::parse(row.provider);
        let key = mote_tls::open(&app().kek, &owner.to_be_bytes(), row.sealed).and_then(|b| String::from_utf8(b).ok());
        if let (Some(provider), Some(key)) = (provider, key) {
            loaded = Some(Key { provider, key, model: row.model.to_owned() });
        }
    })
    .await?;
    if found != 0 && loaded.is_none() {
        return Err(io::Error::other("stored key could not be opened").into());
    }
    Ok(loaded)
}

pub async fn models(owner: i64, c: &mut Ctx) -> Reply {
    let key = async { load(&mut *pg::get().await?, owner).await }.await;
    let key = match key {
        Ok(Some(key)) => key,
        Ok(None) => return no_key(c),
        Err(e) => return web::internal(c, e),
    };
    let lookup = rt::timeout(DIAL_TIME, model_list(key.provider, &key.key));
    let Some(Ok(Some(models))) = c.while_connected(lookup).await else { return provider_failed(c) };
    c.out.extend_from_slice(b"{\"models\":[");
    for (i, (_, model)) in models.iter().take(200).enumerate() {
        if i != 0 {
            c.out.push(b',');
        }
        j::str(&mut c.out, model.as_bytes());
    }
    c.out.extend_from_slice(b"]}");
    web::json(200)
}

enum Reservation {
    Accepted(Key),
    NoKey,
    Limited,
}

async fn reserve(owner: i64) -> Result<Reservation, pg::Error> {
    let mut db = pg::get().await?;
    let mut tx = db.transaction().await?;
    docs::lock(&mut tx, owner, |_| {}).await?;
    let Some(key) = load(&mut tx, owner).await? else {
        tx.rollback().await?;
        return Ok(Reservation::NoKey);
    };
    sql::prune(&mut tx, owner).await?;
    let allowed = sql::reserve(&mut tx, owner, |_| {}).await? != 0;
    tx.commit().await?;
    Ok(if allowed { Reservation::Accepted(key) } else { Reservation::Limited })
}

pub async fn complete(owner: i64, r: &Req<'_>, c: &mut Ctx) -> Reply {
    let Some(prompt) = string(r.body, "prompt").filter(|p| !p.trim().is_empty()) else {
        return web::error(c, 400, "prompt", "Send a prompt as text.");
    };
    if prompt.len() > PROMPT_BYTES {
        return web::error(c, 413, "prompt_size", "The prompt can be at most 100 KB.");
    }
    let key = match reserve(owner).await {
        Ok(Reservation::Accepted(key)) => key,
        Ok(Reservation::NoKey) => return no_key(c),
        Ok(Reservation::Limited) => {
            c.header("retry-after", "60");
            return web::error(c, 429, "rate_limited", "Too many requests. Try again in a minute.");
        }
        Err(e) => return web::internal(c, e),
    };
    let (path, token_limit) = key.provider.completion();
    let mut input = b"{\"model\":".to_vec();
    j::str(&mut input, key.model.as_bytes());
    input.extend_from_slice(token_limit);
    input.extend_from_slice(b",\"messages\":[{\"role\":\"user\",\"content\":");
    j::str(&mut input, prompt.as_bytes());
    input.extend_from_slice(b"}]}");
    let call = rt::timeout(DIAL_TIME, request(key.provider, &key.key, path, Some(input)));
    let Some(Ok(Ok(result))) = c.while_connected(call).await else { return provider_failed(c) };
    let Some(text) = prompt_text(key.provider, &result) else { return provider_failed(c) };
    c.out.extend_from_slice(b"{\"text\":");
    j::str(&mut c.out, text.as_bytes());
    c.out.push(b'}');
    web::json(200)
}

pub fn decode_kek(encoded: &str) -> Option<[u8; 32]> {
    let encoded = encoded.strip_suffix('=').unwrap_or(encoded);
    if encoded.len() != 43 {
        return None;
    }
    let mut out = [0; 32];
    let (mut value, mut bits, mut at) = (0u16, 0, 0);
    for b in encoded.bytes() {
        let digit = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return None,
        };
        value = (value << 6) | u16::from(digit);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out[at] = (value >> bits) as u8;
            at += 1;
        }
    }
    (value & ((1 << bits) - 1) == 0).then_some(out)
}

#[cfg(test)]
#[test]
fn extracts_provider_text_without_exposing_other_fields() {
    let anthropic = br#"{"content":[{"type":"thinking","thinking":"private"},{"type":"text","text":"Hello"},{"type":"text","text":" world"}]}"#;
    assert_eq!(prompt_text(Provider::Anthropic, anthropic).as_deref(), Some("Hello world"));
    let chat = br#"{"choices":[{"message":{"content":"Hello world","reasoning":"private"}},{"message":{"content":"ignored"}}]}"#;
    for provider in [Provider::OpenAi, Provider::OpenRouter] {
        assert_eq!(prompt_text(provider, chat).as_deref(), Some("Hello world"));
        assert!(prompt_text(provider, br#"{"choices":[{"message":{"content":null}}]}"#).is_none());
    }
}
