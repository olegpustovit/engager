mod catalog;
mod drafts;
mod edits;
mod guide;
mod link;
mod similarity;
mod targets;
mod tracking;
pub(crate) mod value;

use crate::{app, db::docs as sql, docs, web};
use mote::log::{self, F};
use mote_mcp::{Auth, Call, Check, Checking, Server, ToolResult};
use mote_pg as pg;
use value::Value as V;

const HELP: &str = "Engager keeps the user's replies, post drafts, rules and lessons for LinkedIn and X. Load the find-engagement or write-posts skill, or call get_guide, before you write anything. You never publish; the user does.";

pub fn server(public: &str) -> Server {
    Server::new("engager", "0.1.0", &catalog::TOOLS)
        .instructions(HELP)
        .skills(&catalog::SKILLS)
        .allow_origin(public)
        .protect(Auth {
            resource: format!("{public}/mcp"),
            authorization_servers: vec![public.to_owned()],
            scopes: vec!["engager".into()],
            check,
        })
}

fn check(token: String) -> Checking {
    Box::pin(async move {
        match app().oauth.check(&token).await {
            Ok(Some(identity)) => Check::Allow(format!("{}:{}", identity.subject, identity.client_name)),
            Ok(None) => Check::Invalid,
            Err(_) => Check::Unavailable,
        }
    })
}

#[derive(Debug)]
enum Error {
    Fix(String),
    Db(pg::Error),
}

type Result<T> = std::result::Result<T, Error>;

async fn compare<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T> {
    Ok(mote::rt::blocking(f).await.map_err(pg::Error::from)?)
}

fn fix(message: impl Into<String>) -> Error {
    Error::Fix(message.into())
}
impl From<pg::Error> for Error {
    fn from(e: pg::Error) -> Self {
        Self::Db(e)
    }
}

struct Doc {
    id: String,
    body: V,
    proof_edits: Option<i32>,
    user_text: Option<String>,
}

fn read_doc(id: &str, body: &str, proof_edits: Option<i32>, user_text: Option<&str>) -> Doc {
    Doc {
        id: id.into(),
        body: V::parse(body).expect("PostgreSQL returned a JSON object"),
        proof_edits,
        user_text: user_text.map(str::to_owned),
    }
}

struct Store<'a> {
    db: &'a mut pg::Pg,
    owner: i64,
    by: &'a str,
    rev: i64,
    changed: bool,
    cleanup: Vec<String>,
    now: String,
    day: String,
}

impl Store<'_> {
    async fn get(&mut self, kind: &str, id: &str) -> Result<Option<Doc>> {
        if !docs::valid_id(id) {
            return Ok(None);
        }
        let mut found = None;
        sql::get(self.db, self.owner, kind, id, |row| {
            found = Some(read_doc(row.id, row.body.0, row.proof_edits, row.user_text))
        })
        .await?;
        Ok(found)
    }

    async fn list(&mut self, kind: &str) -> Result<Vec<Doc>> {
        let mut docs = Vec::new();
        sql::list(self.db, self.owner, kind, 100, |row| {
            docs.push(read_doc(row.id, row.body.0, row.proof_edits, row.user_text))
        })
        .await?;
        Ok(docs)
    }

    async fn put(&mut self, kind: &str, id: &str, body: &V) -> Result<()> {
        if docs::path(&format!("{kind}/{id}")).is_none() {
            return Err(fix("The document id is invalid."));
        }
        let raw = body.as_json();
        sql::put(self.db, self.owner, kind, id, &raw, self.rev).await?;
        self.changed = true;
        Ok(())
    }

    async fn patch(&mut self, kind: &str, id: &str, body: &V) -> Result<bool> {
        if !docs::valid_id(id) {
            return Ok(false);
        }
        let raw = body.as_json();
        let found = sql::patch(self.db, self.owner, kind, id, &raw, self.rev, |_| {}).await? != 0;
        self.changed |= found;
        Ok(found)
    }

    async fn delete(&mut self, kind: &str, id: &str) -> Result<()> {
        if docs::valid_id(id) {
            sql::remove(self.db, self.owner, kind, id, self.rev).await?;
            self.changed = true;
        }
        Ok(())
    }

    async fn id(&mut self, prefix: &str) -> Result<String> {
        let mut id = None;
        sql::new_id(self.db, |row| id = Some(format!("{prefix}{}", row.id))).await?;
        id.ok_or_else(|| web::missing_row().into())
    }

    async fn by_url(&mut self, kind: &str, url: &str) -> Result<Option<String>> {
        let mut found = None;
        sql::find_url(self.db, self.owner, kind, url, |row| found = Some(row.id.to_owned())).await?;
        Ok(found)
    }

    async fn post_id(&mut self, platform: &str, url: &str) -> Result<String> {
        if platform == "x" {
            for (at, matched) in url.match_indices("status/") {
                let tail = &url[at + matched.len()..];
                let digits = &tail[..tail.len() - tail.trim_start_matches(|c: char| c.is_ascii_digit()).len()];
                if !digits.is_empty() && digits.len() <= 78 {
                    return Ok(format!("x-{digits}"));
                }
            }
            self.id("x-").await
        } else {
            if let Some(digits) = url.split(|c: char| !c.is_ascii_digit()).find(|s| (15..=77).contains(&s.len())) {
                return Ok(format!("li-{digits}"));
            }
            self.id("li-").await
        }
    }
}

/// The host of an http(s) link in lower case.
fn host(url: &str) -> Option<String> {
    let (scheme, tail) = url.split_once("://")?;
    if !(scheme.eq_ignore_ascii_case("https") || scheme.eq_ignore_ascii_case("http")) {
        return None;
    }
    let authority = tail.split(['/', '?', '#']).next()?;
    let host = authority.rsplit('@').next()?;
    let host = match host.split_once(':') {
        Some((host, port)) if port.is_empty() || port.parse::<u16>().is_ok() => host,
        Some(_) => return None,
        None => host,
    };
    let host = web::decode(host, false)?.to_ascii_lowercase();
    if host.contains(|c: char| {
        c.is_whitespace() || c.is_control() || matches!(c, '/' | '\\' | '?' | '#' | '%' | '[' | ']' | '@' | ':')
    }) {
        return None;
    }
    Some(host)
}

fn platform(url: &str) -> Option<&'static str> {
    let host = host(url)?;
    let is = |domain| host == domain || host.strip_suffix(domain).is_some_and(|s| s.ends_with('.'));
    if is("x.com") || is("twitter.com") {
        Some("x")
    } else if is("linkedin.com") || is("lnkd.in") {
        Some("linkedin")
    } else {
        None
    }
}

fn site(platform: &str) -> &str {
    if platform == "x" { "X" } else { "LinkedIn" }
}

async fn run(call: Call, name: &str, read: bool) -> ToolResult {
    let Some((owner, by)) = call.subject.as_deref().and_then(|s| s.split_once(':')) else {
        return ToolResult::error("Sign in to Engager first.");
    };
    let Ok(owner) = owner.parse::<i64>() else { return ToolResult::error("Sign in to Engager first.") };
    let Some(args) = V::parse(call.args.raw()) else { return ToolResult::error("Send arguments as an object.") };
    let schema = catalog::TOOLS.iter().find(|t| t.name == name).expect("registered tool").input;
    let schema = V::parse(schema).expect("tool schema");
    let result = async {
        validate(&args, &schema, "")?;
        if name == "list_edits" {
            return Ok(ToolResult::json(edits::list(owner, &args).await?));
        }
        if name == "add_media" {
            return Ok(ToolResult::json(drafts::add_media(owner, by, &args).await?.as_json().into_bytes()));
        }
        let body = transact(owner, by, name, read, args).await?;
        Ok(if name == "get_guide" {
            ToolResult::text(body.s("guide"))
        } else {
            ToolResult::json(body.as_json().into_bytes())
        })
    }
    .await;
    match result {
        Ok(reply) => reply,
        Err(Error::Fix(message)) => ToolResult::error(message),
        Err(Error::Db(e)) => {
            log::event("error", "Engager tool failed", &[("state", F::S(e.sqlstate().unwrap_or("io")))]);
            ToolResult::error("Engager could not reach its data. Try again.")
        }
    }
}

fn validate(value: &V, schema: &V, path: &str) -> Result<()> {
    let valid_type = match schema.s("type") {
        "string" => value.string().is_some(),
        "integer" => value.int().is_some(),
        "boolean" => matches!(value, V::Bool(_)),
        "array" => value.array().is_some(),
        "object" => value.fields().is_some(),
        _ => true,
    };
    if !valid_type {
        return Err(fix(format!("{path} must be of type {}.", schema.s("type"))));
    }
    if let Some(properties) = schema.get("properties").fields() {
        let name = |key: &str| if path.is_empty() { key.to_owned() } else { format!("{path}.{key}") };
        for required in schema.a("required").iter().filter_map(V::string) {
            if matches!(value.get(required), V::Null) {
                return Err(fix(format!("{} is required.", name(required))));
            }
        }
        for (key, val) in value.fields().unwrap_or_default() {
            let Some(rule) = schema.get("properties").field(key) else {
                let keys = properties.iter().map(|(key, _)| key.as_str()).collect::<Vec<_>>().join(", ");
                return Err(fix(format!("Unknown field {}. Use: {keys}.", name(key))));
            };
            validate(val, rule, &name(key))?;
        }
    }
    let choices = schema.a("enum");
    if !choices.is_empty() && !choices.iter().any(|choice| choice.string() == value.string()) {
        let choices = choices.iter().filter_map(V::string).collect::<Vec<_>>().join(", ");
        return Err(fix(format!("{path} must be one of: {choices}.")));
    }
    if let Some(entries) = value.array() {
        let (min, max) = (schema.get("minItems").int().unwrap_or(0), schema.get("maxItems").int().unwrap_or(i64::MAX));
        if !(min..=max).contains(&(entries.len() as i64)) {
            return Err(fix(format!("{path} must have between {min} and {max} items.")));
        }
        for (i, entry) in entries.iter().enumerate() {
            validate(entry, schema.get("items"), &format!("{path}[{i}]"))?;
        }
    }
    if let Some(s) = value.string()
        && let Some(max) = schema.get("maxLength").int()
        && s.encode_utf16().count() > max as usize
    {
        return Err(fix(format!("{path} must be at most {max} characters.")));
    }
    if let Some(n) = value.int() {
        let (min, max) =
            (schema.get("minimum").int().unwrap_or(i64::MIN), schema.get("maximum").int().unwrap_or(i64::MAX));
        if !(min..=max).contains(&n) && max == i64::MAX {
            return Err(fix(format!("{path} must be at least {min}.")));
        }
        if !(min..=max).contains(&n) {
            return Err(fix(format!("{path} must be between {min} and {max}.")));
        }
    }
    Ok(())
}

async fn transact(owner: i64, by: &str, name: &str, read: bool, args: V) -> Result<V> {
    let mut db = pg::get().await?;
    let mut tx = db.transaction().await?;
    let rev = if read {
        sql::snapshot(&mut tx).await?;
        0
    } else {
        docs::bump(&mut tx, owner).await?
    };
    let (mut now, mut day) = (String::new(), String::new());
    sql::clock(&mut tx, |row| {
        now = row.now.to_owned();
        day = row.day.to_owned();
    })
    .await?;
    let mut store = Store { db: &mut tx, owner, by, rev, changed: false, cleanup: Vec::new(), now, day };
    let event = match name {
        "get_guide" => guide::get(&mut store, &args).await,
        "update_guide" => guide::update(&mut store, &args).await,
        "save_lessons" => guide::lessons(&mut store, &args).await,
        "list_drafts" => drafts::list(&mut store, &args).await,
        "save_draft" => drafts::save(&mut store, &args).await,
        "mark_posted" => drafts::mark(&mut store, &args).await,
        "reconcile_drafts" => drafts::reconcile(&mut store, &args).await,
        "delete_draft" => drafts::delete(&mut store, &args).await,
        "remove_media" => drafts::remove_media(&mut store, &args).await,
        "add_targets" => targets::add(&mut store, &args).await,
        "list_targets" => targets::list(&mut store, &args).await,
        "get_target" => targets::get(&mut store, &args).await,
        "update_target" => targets::update(&mut store, &args).await,
        "set_target_status" => targets::set_status(&mut store, &args).await,
        "delete_target" => targets::delete(&mut store, &args).await,
        "list_posts" => tracking::list_posts(&mut store, &args).await,
        "add_stats" => tracking::add_stats(&mut store, &args).await,
        _ => unreachable!("registered tool"),
    };
    let changed = store.changed;
    let cleanup = store.cleanup;
    if event.is_ok() && (read || changed) {
        web::finish(tx, changed).await?;
        drop(db);
        for id in cleanup {
            crate::files::clean_removed(&id).await;
        }
    } else {
        tx.rollback().await?;
    }
    event
}
