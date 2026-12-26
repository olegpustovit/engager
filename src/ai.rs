mod catalog;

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
    Groq,
}

impl Provider {
    fn name(self) -> &'static str {
        match self {
            Self::Anthropic => "anthropic",
            Self::OpenAi => "openai",
            Self::OpenRouter => "openrouter",
            Self::Groq => "groq",
        }
    }

    fn parse(name: &str) -> Option<Self> {
        Some(match name {
            "anthropic" => Self::Anthropic,
            "openai" => Self::OpenAi,
            "openrouter" => Self::OpenRouter,
            "groq" => Self::Groq,
            _ => return None,
        })
    }

    fn host(self) -> &'static str {
        match self {
            Self::Anthropic => "api.anthropic.com",
            Self::OpenAi => "api.openai.com",
            Self::OpenRouter => "openrouter.ai",
            Self::Groq => "api.groq.com",
        }
    }

    fn models(self) -> &'static str {
        match self {
            Self::Anthropic => "/v1/models?limit=1000",
            Self::OpenAi => "/v1/models",
            Self::OpenRouter => "/api/v1/models/user",
            Self::Groq => "/openai/v1/models",
        }
    }

    fn completion(self) -> (&'static str, &'static [u8]) {
        match self {
            Self::Anthropic => ("/v1/messages", b",\"max_tokens\":8000"),
            Self::OpenAi => ("/v1/chat/completions", b",\"max_completion_tokens\":8000,\"store\":false"),
            Self::OpenRouter => ("/api/v1/chat/completions", b",\"max_tokens\":8000"),
            Self::Groq => ("/openai/v1/chat/completions", b",\"max_completion_tokens\":8000"),
        }
    }
}

const GROQ_20B: &str = "openai/gpt-oss-20b";
const GROQ_120B: &str = "openai/gpt-oss-120b";

fn completion_body(provider: Provider, model: &str, prompt: &str) -> Vec<u8> {
    let mut input = b"{\"model\":".to_vec();
    j::str(&mut input, model.as_bytes());
    input.extend_from_slice(provider.completion().1);
    if matches!(provider, Provider::Groq) {
        match model {
            GROQ_20B | GROQ_120B => input.extend_from_slice(br#", "reasoning_effort":"low","include_reasoning":false"#),
            "qwen/qwen3.8-27b" | "meta-models/muse-spark-open" => {
                input.extend_from_slice(br#", "reasoning_effort":"low","reasoning_format":"hidden""#);
            }
            _ => {}
        }
    }
    input.extend_from_slice(b",\"messages\":[{\"role\":\"user\",\"content\":");
    j::str(&mut input, prompt.as_bytes());
    input.extend_from_slice(b"}]}");
    input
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

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Failure {
    NoKey,
    BadKey,
    NoCredit,
    RateLimited,
    Unreachable,
    Provider,
}

impl Failure {
    fn reply(self) -> Reply {
        let (status, body): (_, &[u8]) = match self {
            Self::NoKey => (409, br#"{"error":"no_key"}"#),
            Self::BadKey => (422, br#"{"error":"bad_key"}"#),
            Self::NoCredit => (402, br#"{"error":"no_credit"}"#),
            Self::RateLimited => (429, br#"{"error":"rate_limited"}"#),
            Self::Unreachable => (503, br#"{"error":"unreachable"}"#),
            Self::Provider => (502, br#"{"error":"provider"}"#),
        };
        web::const_json(status, body)
    }

    fn wire(e: io::Error) -> Self {
        match e.kind() {
            io::ErrorKind::FileTooLarge | io::ErrorKind::InvalidData => Self::Provider,
            _ => Self::Unreachable,
        }
    }
}

fn failure(provider: Provider, status: u16, body: &[u8]) -> Failure {
    let error = || raw(body, "error").unwrap_or_default();
    let credit = match (provider, status) {
        (Provider::Anthropic, 400) => string(error(), "message")
            .is_some_and(|s| s.starts_with("Your credit balance is too low to access the Anthropic API")),
        (Provider::Anthropic, 429) => raw(error(), "details")
            .and_then(|d| string(d, "error_code"))
            .is_some_and(|s| s == "enforced_spend_limit_reached"),
        (Provider::Groq, 400) => string(error(), "code").is_some_and(|s| s == "blocked_api_access"),
        (Provider::OpenAi, 429) => string(error(), "code").is_some_and(|s| {
            matches!(
                s.as_ref(),
                "insufficient_quota"
                    | "credit_balance_exhausted"
                    | "billing_hard_limit_reached"
                    | "organization_usage_limit_exceeded"
                    | "organization_spend_limit_exceeded"
                    | "api_key_spend_limit_exceeded"
                    | "project_spend_limit_exceeded"
                    | "usage_limit_exceeded"
            )
        }),
        _ => false,
    };
    if credit {
        return Failure::NoCredit;
    }
    match status {
        401 | 403 => Failure::BadKey,
        402 => Failure::NoCredit,
        498 if matches!(provider, Provider::Groq) => Failure::Unreachable,
        408 | 500..=599 => Failure::Unreachable,
        429 => Failure::RateLimited,
        _ => Failure::Provider,
    }
}

fn provider_response(
    response: client::Response<impl client::Wire>,
    provider: Provider,
) -> impl Future<Output = Result<Vec<u8>, Failure>> {
    let status = response.status;
    let limit = match (provider, status) {
        (_, 200) => 8 << 20,
        // Only these statuses need the provider's error body, and only for classification.
        (Provider::Anthropic, 400 | 429) | (Provider::OpenAi, 429) | (Provider::Groq, 400) => 8 << 10,
        _ => 0,
    };
    let mut response = response.limit(limit);
    // Prepare the response before the future is formed so it only holds one wire.
    async move {
        if limit == 0 {
            return Err(failure(provider, status, &[]));
        }
        let mut output = Vec::new();
        loop {
            match response.next().await {
                Ok(Some(piece)) => output.extend_from_slice(piece),
                Err(e) if status == 200 => return Err(Failure::wire(e)),
                _ => break,
            }
        }
        if status != 200 {
            return Err(failure(provider, status, &output));
        }
        if matches!(provider, Provider::OpenRouter)
            && let Some(error) = raw(&output, "error")
        {
            let status = match field(error, "code") {
                Some(Val::Num(code)) => code.parse().unwrap_or(0),
                _ => 0,
            };
            return Err(failure(provider, status, &[]));
        }
        Ok(output)
    }
}

async fn request(provider: Provider, key: &str, path: &str, post: Option<Vec<u8>>) -> Result<Vec<u8>, Failure> {
    if key.is_empty() || !key.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(Failure::BadKey);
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
    let response = client::send(Tls::connect(host, 443).await.map_err(|_| Failure::Unreachable)?, &wire)
        .await
        .map_err(Failure::wire)?;
    provider_response(response, provider).await
}

async fn model_list(provider: Provider, key: &str) -> Result<Vec<catalog::Model>, Failure> {
    let list = request(provider, key, provider.models(), None).await?;
    catalog::parse(provider, &list).ok_or(Failure::Provider)
}

fn connected_result<T>(result: Option<io::Result<Result<T, Failure>>>) -> Result<T, Failure> {
    match result {
        Some(Ok(result)) => result,
        _ => Err(Failure::Unreachable),
    }
}

pub fn database_error(e: &pg::Error) -> Reply {
    web::log_database(e);
    web::const_json(500, br#"{"error":"internal"}"#)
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
    (!text.trim().is_empty()).then_some(text)
}

enum KeyChange<'a> {
    Save { provider: Provider, key: Cow<'a, str>, model: Option<Cow<'a, str>> },
    Model(Cow<'a, str>),
}

fn key_change(body: &[u8]) -> Option<KeyChange<'_>> {
    let (mut provider, mut key, mut model) = (None, None, None);
    j::object(body, |field, value| match (field, value) {
        ("provider", Val::Str(s)) if provider.is_none() => {
            provider = Provider::parse(&s);
            provider.is_some()
        }
        ("key", Val::Str(s)) if key.is_none() => {
            let valid = (1..=512).contains(&s.trim().len()) && s.trim().bytes().all(|b| b.is_ascii_graphic());
            key = Some(s);
            valid
        }
        ("model", Val::Str(s)) if model.is_none() => {
            let valid = (1..=250).contains(&s.trim().len()) && !s.contains('\0');
            model = Some(s);
            valid
        }
        _ => false,
    })?;
    match (provider, key, model) {
        (Some(provider), Some(key), model) => Some(KeyChange::Save { provider, key, model }),
        (None, None, Some(model)) => Some(KeyChange::Model(model)),
        _ => None,
    }
}

pub async fn put(owner: i64, r: &Req<'_>, c: &mut Ctx) -> Reply {
    let Some(change) = key_change(r.body) else {
        return web::const_json(400, br#"{"error":"ai_key"}"#);
    };
    let (provider, secret, requested, sealed) = match change {
        KeyChange::Save { provider, key, model } => (provider, key, model, None),
        KeyChange::Model(model) => match account_key(owner).await {
            Ok(Some(key)) => (key.provider, Cow::Owned(key.key), Some(model), Some(key.sealed)),
            Ok(None) => return Failure::NoKey.reply(),
            Err(e) => return database_error(&e),
        },
    };
    let secret = secret.trim();
    let lookup = rt::timeout(DIAL_TIME, model_list(provider, secret));
    let models = match connected_result(c.while_connected(lookup).await) {
        Ok(models) => models,
        Err(failure) => return failure.reply(),
    };
    let Some(model) = catalog::select(&models, requested.as_deref().map(str::trim)) else {
        return web::const_json(400, br#"{"error":"model"}"#);
    };
    let stored = async {
        let mut db = pg::get().await?;
        if let Some(sealed) = sealed {
            // A key replaced or deleted during the catalog request must keep its own model.
            return Ok(sql::change_model(&mut db, owner, &sealed, model, |_| {}).await? != 0);
        }
        let sealed = mote_tls::seal(&app().kek, &owner.to_be_bytes(), secret.as_bytes());
        let hint = &secret[secret.len().saturating_sub(4)..];
        sql::store(&mut db, owner, provider.name(), model, &sealed, hint).await?;
        Ok(true)
    }
    .await;
    match stored {
        Ok(true) => models_reply(c, &models, Some(model)),
        Ok(false) => web::const_json(409, br#"{"error":"key_changed"}"#),
        Err(e) => database_error(&e),
    }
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
    sealed: Vec<u8>,
}

async fn load(db: &mut pg::Pg, owner: i64) -> Result<Option<Key>, pg::Error> {
    let mut loaded = None;
    let found = sql::get(db, owner, |row| {
        let provider = Provider::parse(row.provider);
        let key = mote_tls::open(&app().kek, &owner.to_be_bytes(), row.sealed).and_then(|b| String::from_utf8(b).ok());
        if let (Some(provider), Some(key)) = (provider, key) {
            loaded = Some(Key { provider, key, model: row.model.to_owned(), sealed: row.sealed.to_vec() });
        }
    })
    .await?;
    if found != 0 && loaded.is_none() {
        return Err(io::Error::other("stored key could not be opened").into());
    }
    Ok(loaded)
}

async fn account_key(owner: i64) -> Result<Option<Key>, pg::Error> {
    load(&mut *pg::get().await?, owner).await
}

pub async fn models(owner: i64, c: &mut Ctx) -> Reply {
    let key = match account_key(owner).await {
        Ok(Some(key)) => key,
        Ok(None) => return Failure::NoKey.reply(),
        Err(e) => return database_error(&e),
    };
    let lookup = rt::timeout(DIAL_TIME, model_list(key.provider, &key.key));
    match connected_result(c.while_connected(lookup).await) {
        Ok(models) => models_reply(c, &models, None),
        Err(failure) => failure.reply(),
    }
}

fn models_reply(c: &mut Ctx, models: &[catalog::Model], selected: Option<&str>) -> Reply {
    c.out.push(b'{');
    if let Some(model) = selected {
        c.out.extend_from_slice(b"\"model\":");
        j::str(&mut c.out, model.as_bytes());
        c.out.push(b',');
    }
    c.out.extend_from_slice(b"\"models\":[");
    let extra = selected.filter(|id| !models.iter().take(200).any(|m| m.id == *id));
    for (i, model) in
        models.iter().map(|m| m.id.as_str()).take(200 - usize::from(extra.is_some())).chain(extra).enumerate()
    {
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
        return web::const_json(400, br#"{"error":"prompt"}"#);
    };
    if prompt.len() > PROMPT_BYTES {
        return web::const_json(413, br#"{"error":"prompt_size"}"#);
    }
    let key = match reserve(owner).await {
        Ok(Reservation::Accepted(key)) => key,
        Ok(Reservation::NoKey) => return Failure::NoKey.reply(),
        Ok(Reservation::Limited) => {
            c.header("retry-after", "60");
            return Failure::RateLimited.reply();
        }
        Err(e) => return database_error(&e),
    };
    let input = completion_body(key.provider, &key.model, &prompt);
    let call = rt::timeout(DIAL_TIME, request(key.provider, &key.key, key.provider.completion().0, Some(input)));
    let result = match connected_result(c.while_connected(call).await) {
        Ok(result) => result,
        Err(failure) => return failure.reply(),
    };
    let Some(text) = prompt_text(key.provider, &result) else { return Failure::Provider.reply() };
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
    for provider in [Provider::OpenAi, Provider::OpenRouter, Provider::Groq] {
        assert_eq!(prompt_text(provider, chat).as_deref(), Some("Hello world"));
        assert!(prompt_text(provider, br#"{"choices":[{"message":{"content":null}}]}"#).is_none());
        assert!(prompt_text(provider, br#"{"choices":[{"message":{"content":" ","reasoning":"private"}}]}"#).is_none());
    }
}

#[cfg(test)]
#[test]
fn groq_completion_body_uses_supported_reasoning_fields() {
    assert_eq!(Provider::Groq.host(), "api.groq.com");
    assert_eq!(Provider::Groq.models(), "/openai/v1/models");
    assert_eq!(Provider::Groq.completion().0, "/openai/v1/chat/completions");
    for model in [GROQ_20B, GROQ_120B] {
        let body = completion_body(Provider::Groq, model, "One line\nTwo lines");
        assert_eq!(string(&body, "model").as_deref(), Some(model));
        assert!(matches!(field(&body, "max_completion_tokens"), Some(Val::Num("8000"))));
        assert_eq!(string(&body, "reasoning_effort").as_deref(), Some("low"));
        assert!(matches!(field(&body, "include_reasoning"), Some(Val::Bool(false))));
        assert!(field(&body, "reasoning_format").is_none());
        assert_eq!(raw(&body, "messages"), Some(br#"[{"role":"user","content":"One line\nTwo lines"}]"#.as_slice()));
    }
    for model in ["qwen/qwen3.8-27b", "meta-models/muse-spark-open"] {
        let body = completion_body(Provider::Groq, model, "Hello");
        assert_eq!(string(&body, "reasoning_effort").as_deref(), Some("low"), "{model}");
        assert_eq!(string(&body, "reasoning_format").as_deref(), Some("hidden"), "{model}");
        assert!(field(&body, "include_reasoning").is_none(), "{model}");
    }
    for (provider, model) in [(Provider::Groq, "llama-3.1-8b-instant"), (Provider::OpenRouter, GROQ_20B)] {
        let body = completion_body(provider, model, "Hello");
        assert!(field(&body, "reasoning_effort").is_none());
        assert!(field(&body, "include_reasoning").is_none());
        assert!(field(&body, "reasoning_format").is_none());
    }
}

#[cfg(test)]
#[test]
fn accepts_key_setup_and_model_only_changes() {
    assert!(matches!(
        key_change(br#"{"provider":"anthropic","key":"example-test-key"}"#),
        Some(KeyChange::Save { provider: Provider::Anthropic, model: None, .. })
    ));
    assert!(
        matches!(key_change(br#"{"model":"example-chat-model"}"#), Some(KeyChange::Model(model)) if model == "example-chat-model")
    );
    for input in [
        br#"{"provider":"openai","model":"m"}"#.as_slice(),
        br#"{"provider":null,"model":"m"}"#,
        br#"{"provider":"openai","key":"a\nb"}"#,
        br#"{"model":""}"#,
    ] {
        assert!(key_change(input).is_none());
    }
}

#[cfg(test)]
#[test]
fn provider_errors_through_http() {
    use std::{
        io::{Read, Write},
        net::TcpListener,
    };

    pg::test::run(async |_| {
        for (provider, status, body, expected) in [
            (Provider::Anthropic, 401, "{}", Failure::BadKey),
            (
                Provider::Anthropic,
                400,
                r#"{"error":{"message":"Your credit balance is too low to access the Anthropic API. Private details."}}"#,
                Failure::NoCredit,
            ),
            (
                Provider::Anthropic,
                429,
                r#"{"error":{"details":{"error_code":"enforced_spend_limit_reached"}}}"#,
                Failure::NoCredit,
            ),
            (Provider::Anthropic, 429, "{}", Failure::RateLimited),
            (Provider::Anthropic, 529, "{}", Failure::Unreachable),
            (Provider::Anthropic, 400, "{}", Failure::Provider),
            (Provider::OpenAi, 403, "{}", Failure::BadKey),
            (
                Provider::OpenAi,
                429,
                r#"{"error":{"code":"insufficient_quota","message":"Private details"}}"#,
                Failure::NoCredit,
            ),
            (Provider::OpenAi, 429, "{}", Failure::RateLimited),
            (Provider::OpenAi, 504, "{}", Failure::Unreachable),
            (Provider::OpenAi, 404, "{}", Failure::Provider),
            (Provider::OpenRouter, 401, "{}", Failure::BadKey),
            (Provider::OpenRouter, 402, "{}", Failure::NoCredit),
            (Provider::OpenRouter, 200, r#"{"error":{"code":429,"message":"Private details"}}"#, Failure::RateLimited),
            (Provider::OpenRouter, 502, "{}", Failure::Unreachable),
            (Provider::OpenRouter, 422, "{}", Failure::Provider),
            (Provider::Groq, 401, "{}", Failure::BadKey),
            (Provider::Groq, 403, "{}", Failure::BadKey),
            (Provider::Groq, 402, "{}", Failure::NoCredit),
            (
                Provider::Groq,
                400,
                r#"{"error":{"code":"blocked_api_access","message":"Private details"}}"#,
                Failure::NoCredit,
            ),
            (Provider::Groq, 400, "{}", Failure::Provider),
            (Provider::Groq, 429, "{}", Failure::RateLimited),
            (Provider::Groq, 498, "{}", Failure::Unreachable),
            (Provider::Groq, 503, "{}", Failure::Unreachable),
            (Provider::Groq, 422, "{}", Failure::Provider),
        ] {
            for (method, path) in [("GET", provider.models()), ("POST", provider.completion().0)] {
                let listener = TcpListener::bind("127.0.0.1:0").unwrap();
                let address = listener.local_addr().unwrap();
                let request = format!("{method} {path} HTTP/1.1\r\nhost: localhost\r\ncontent-length: 0\r\n\r\n");
                let size = request.len();
                let stub = std::thread::spawn(move || {
                    let (mut wire, _) = listener.accept().unwrap();
                    let mut request = vec![0; size];
                    wire.read_exact(&mut request).unwrap();
                    assert!(request.starts_with(format!("{method} {path} ").as_bytes()));
                    write!(
                        wire,
                        "HTTP/1.1 {status} Stub\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                        body.len()
                    )
                    .unwrap();
                });
                let socket = client::dial("127.0.0.1", address.port()).await.unwrap();
                let response = client::send(socket, request.as_bytes()).await.unwrap();
                assert_eq!(provider_response(response, provider).await, Err(expected));
                stub.join().unwrap();
            }
        }
        for (failure, status, body) in [
            (Failure::NoKey, 409, br#"{"error":"no_key"}"#.as_slice()),
            (Failure::BadKey, 422, br#"{"error":"bad_key"}"#),
            (Failure::NoCredit, 402, br#"{"error":"no_credit"}"#),
            (Failure::RateLimited, 429, br#"{"error":"rate_limited"}"#),
            (Failure::Unreachable, 503, br#"{"error":"unreachable"}"#),
            (Failure::Provider, 502, br#"{"error":"provider"}"#),
        ] {
            let reply = failure.reply();
            assert_eq!(reply.status, status);
            assert!(matches!(reply.body, mote::http::Body::Static(value) if value == body));
        }
        Ok(())
    });
}
