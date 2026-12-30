#![forbid(unsafe_code)]
mod account;
mod agent;
mod ai;
mod db;
mod docs;
mod files;
mod partial_upload;
mod ui;
mod upload_link;
mod web;

use mote::{
    conf,
    http::{Ctx, Reply, Req},
    log::{self, F},
    rt,
    upload::{self, Take},
};
use mote_auth::{Config, Provider};
use mote_pg as pg;
use std::{process::ExitCode, sync::OnceLock};

pub const CHANGES: &str = "engager_changes";
thread_local!(static FEED: pg::Feed = pg::Feed::new(CHANGES));

struct App {
    public: &'static str,
    signin: Provider,
    files: mote_files::Dir,
    partials: partial_upload::Directory,
    kek: [u8; 32],
    oauth: mote_auth::oauth::OAuth,
    mcp: mote_mcp::Server,
}
static APP: OnceLock<App> = OnceLock::new();
fn app() -> &'static App {
    APP.get().expect("installed before serving")
}

const CONSENT_CSS: &str = include_str!("consent.css");
const PAGE_POLICY: &str = "default-src 'self'; style-src 'self' 'unsafe-inline'; style-src-attr 'unsafe-inline'; script-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

fn page_headers(c: &mut Ctx) {
    c.header("content-security-policy", PAGE_POLICY);
    c.header("referrer-policy", "same-origin");
    c.header("x-content-type-options", "nosniff");
}

fn auth_headers(c: &mut Ctx) {
    page_headers(c);
    c.header("cache-control", "no-store");
}

fn take(r: &Req<'_>) -> Take {
    if (r.method, r.path) == ("POST", "/api/files") || partial_upload::takes_body(r) {
        // Check a stated length after authorizing the request, so errors can be JSON.
        let limit = if r.header("content-length").is_some() { u64::MAX } else { files::SINGLE_BYTES };
        return Take::Stream(limit);
    }
    Take::Whole(match (r.method, r.path) {
        ("POST", "/api/import") => docs::IMPORT_BYTES,
        ("POST", "/api/ai") => 6 * ai::PROMPT_BYTES + 1024,
        ("PATCH", path) if path.starts_with("/api/docs/targets/") || path.starts_with("/api/docs/drafts/") => {
            docs::PROOF_PATCH_BYTES + 1
        }
        // A batch can carry 50 full posts, including text escaped in the JSON request.
        ("POST", "/mcp") => 8 << 20,
        _ => docs::DOCUMENT_BYTES + 1,
    })
}

async fn route(r: &Req<'_>, c: &mut Ctx) -> Reply {
    match (r.method, r.path) {
        ("GET" | "HEAD", "/healthz") => return web::text(200, b"ok"),
        (_, "/upload") => {
            c.header("cache-control", "no-store");
            return partial_upload::route(r, c).await;
        }
        #[cfg(feature = "count")]
        ("GET", "/debug/allocs") => {
            mote::json::num(&mut c.out, mote::count::allocations() as i64, 1);
            return web::json(200);
        }
        _ => {}
    }
    let app = app();
    if r.path == "/mcp" || app.mcp.metadata_path() == Some(r.path) {
        c.header("cache-control", "no-store");
        return app.mcp.handle(r, c).await;
    }
    if let Some(mut reply) = app.oauth.handle(r, c, account::oauth_subject).await {
        if (r.method, r.path, reply.status) == ("GET", "/authorize", 200) {
            // Chromium sends a null Origin for a form under no-referrer. Consent requires a same-origin POST.
            reply.extra = "Cache-Control: no-store\r\nPragma: no-cache\r\nReferrer-Policy: same-origin\r\nX-Content-Type-Options: nosniff\r\n";
        }
        return reply;
    }
    let page_api = r.path == "/api" || r.path.starts_with("/api/") || r.path.starts_with("/_blob/");
    let auth = r.path.starts_with("/auth/");
    let ai_write = matches!((r.method, r.path), ("PUT", "/api/ai/key") | ("POST", "/api/ai"));
    if page_api || auth {
        // The OAuth client and the identity provider reach these endpoints through top-level redirects.
        let sign_in = r.method == "GET" && matches!(r.path, "/auth/login" | "/auth/callback");
        let navigation = sign_in && r.header("sec-fetch-mode").is_none_or(|mode| mode == "navigate");
        let foreign = r.header("origin").is_some_and(|o| o != app.public)
            || r.header("sec-fetch-site").is_some_and(|s| !matches!(s, "same-origin" | "none"));
        if !navigation && (foreign || !mote_auth::same_origin(r, app.public)) {
            if sign_in {
                auth_headers(c);
                return account::SignInFailure::Origin.reply(c, "/");
            }
            if ai_write {
                return web::const_json(403, br#"{"error":"origin"}"#);
            }
            return web::error(c, 403, "origin", "Open Engager to make this request.");
        }
        if auth {
            auth_headers(c);
            return match (r.method, r.path) {
                ("GET", "/auth/login") => account::login(r, c).await,
                ("GET", "/auth/callback") => account::callback(r, c).await,
                ("POST", "/auth/logout") => account::logout(r, c).await,
                _ => web::not_found(c),
            };
        }
        let owner = match account::owner(r.header("cookie")).await {
            Ok(Some(owner)) => owner,
            Ok(None) => return web::sign_in(),
            Err(e) if ai_write => return ai::database_error(&e),
            Err(e) => return web::internal(c, e),
        };
        c.header("cache-control", "no-store");
        return match (r.method, r.path) {
            ("PUT", "/api/ai/key") => ai::put(owner, r, c).await,
            ("DELETE", "/api/ai/key") => ai::delete(owner, c).await,
            ("GET", "/api/ai/models") => ai::models(owner, c).await,
            ("POST", "/api/ai") => ai::complete(owner, r, c).await,
            ("GET", "/api/connections") => account::connections(owner, c).await,
            ("DELETE", path) if path.starts_with("/api/connections/") => {
                account::disconnect(owner, &path[17..], c).await
            }
            ("GET", "/api/me") => account::me(owner, c).await,
            ("GET", "/api/sync") => docs::sync(owner, r, c).await,
            ("GET", "/api/events") => docs::events(owner, r, c),
            ("POST", "/api/files") => files::upload(owner, r, c).await,
            ("POST", "/api/files/upload") => partial_upload::create(owner, r, c).await,
            ("GET" | "HEAD", path) if path.starts_with("/_blob/") => files::get(owner, &path[7..], r, c).await,
            ("DELETE", path) if path.starts_with("/api/files/") => files::delete(owner, &path[11..], c).await,
            ("POST", "/api/import") => docs::import(owner, r, c).await,
            (_, path) if path.starts_with("/api/docs/") => docs::write(owner, &path[10..], r, c).await,
            _ => web::not_found(c),
        };
    }
    if matches!(r.method, "GET" | "HEAD") && !r.path.starts_with("/.well-known/") && r.path != "/mcp" {
        page_headers(c);
        ui::serve(r)
    } else {
        web::not_found(c)
    }
}

struct Settings {
    database: conf::Secret,
    public: &'static str,
    issuer: &'static str,
    client_id: &'static str,
    client_secret: conf::Secret,
    kek: conf::Secret,
    listen: Option<&'static str>,
    db_max: usize,
    db_idle: pg::Idle,
}

fn logged_path(path: &str) -> &str {
    // Only fixed routes can appear in the log. Unknown paths can reach us from links
    // meant for other services, and document IDs are user-provided.
    match path {
        "/" | "/healthz" | "/auth/login" | "/auth/callback" | "/auth/logout" | "/authorize" | "/register"
        | "/token" | "/revoke" | "/upload" | "/mcp" | "/api/sync" | "/api/events" | "/api/files"
        | "/api/files/upload" => path,
        _ => "",
    }
}

fn run() -> Result<(), Box<dyn std::error::Error>> {
    let settings = conf::load("APP_", |env| Settings {
        database: env.secret("DATABASE_URL"),
        public: env.text("PUBLIC_URL").trim_end_matches('/'),
        issuer: env.text("OIDC_ISSUER"),
        client_id: env.text("OIDC_CLIENT_ID"),
        client_secret: env.secret("OIDC_CLIENT_SECRET"),
        kek: env.secret("KEK"),
        listen: env.opt("LISTEN"),
        db_max: env.parse_or("DB_MAX", 2),
        db_idle: env.parse_or("DB_IDLE_SECS", pg::Idle::default()),
    })?;
    let port = conf::load("", |env| env.parse_or("PORT", 8080u16))?;
    let listen = settings.listen.map(str::to_owned).unwrap_or_else(|| format!("127.0.0.1:{port}"));
    let signin = Provider::new(Config {
        issuer: settings.issuer.to_owned(),
        client_id: settings.client_id.to_owned(),
        client_secret: Some(settings.client_secret.expose().to_owned()),
        redirect_uri: format!("{}/auth/callback", settings.public),
    })
    .map_err(|_| "Invalid OIDC settings")?;
    let data = conf::load("", |env| env.text("DATA_DIR"))?;
    let directory = std::path::Path::new(data).join("files");
    std::fs::create_dir_all(&directory)?;
    let files = mote_files::Dir::open(&directory)?;
    let partials = partial_upload::Directory::open(directory)?;
    let kek = ai::decode_kek(settings.kek.expose()).ok_or("APP_KEK must contain 32 base64-encoded bytes")?;
    let oauth = mote_auth::oauth::OAuth::new(mote_auth::oauth::Config {
        public_url: settings.public.to_owned(),
        resource_url: format!("{}/mcp", settings.public),
        scope: "engager".into(),
        app_name: "Engager".into(),
        login_path: "/auth/login".into(),
        consent_css: CONSENT_CSS.into(),
    })?;
    let mcp = agent::server(settings.public);
    APP.set(App { public: settings.public, signin, files, partials, kek, oauth, mcp }).ok().expect("install once");
    pg::configure(settings.database.expose(), settings.db_max);
    pg::set_idle(settings.db_idle);
    log::paths(logged_path);
    rt::run(async move {
        if let Err(e) = serve(&listen).await {
            log::event("error", "startup failed", &[("state", F::S(e.sqlstate().unwrap_or("io")))]);
            std::process::exit(1);
        }
    })?;
    Ok(())
}

async fn serve(listen: &str) -> Result<(), pg::Error> {
    let schema = pg::migrate(&mut *pg::get().await?, db::MIGRATIONS).await?;
    let listener = std::net::TcpListener::bind(listen)?;
    log::event("info", "ready", &[("listen", F::S(listen)), ("schema", F::N(schema))]);
    rt::spawn(files::cleanup());
    Ok(upload::serve_on(listener, upload::Limits::default(), take, &route).await?)
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("{e}");
            ExitCode::FAILURE
        }
    }
}
