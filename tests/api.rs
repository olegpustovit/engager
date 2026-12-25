//! The server over HTTP. Each case creates its own database and file directory.
use mote::json::{self as j, Val};
use mote_pg::{Param, Pg};
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    path::PathBuf,
    process::{Child, Command, Stdio},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const PUBLIC: &str = "https://engager.example";
const REDIRECT: &str = "https://agent.example/callback";
const RESOURCE: &str = "https://engager.example/mcp";
const FORM: &str = "content-type: application/x-www-form-urlencoded\r\n";

struct Scratch {
    name: String,
    url: String,
    data: PathBuf,
}

fn database_url() -> String {
    std::env::var("APP_DATABASE_URL").expect("run with mote t")
}

fn admin(sql: String) {
    mote_pg::test::run(async move |_| {
        Pg::connect(&database_url()).await?.batch(&sql).await?;
        Ok(())
    });
}

impl Scratch {
    fn new() -> Self {
        let millis = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_millis();
        let name = format!("engager_test_{}_{millis}", std::process::id());
        let url = format!("{}/{name}", database_url().rsplit_once('/').unwrap().0);
        admin(format!("CREATE DATABASE {name}"));
        let data = PathBuf::from("target").join(&name);
        Self { name, url, data }
    }

    fn sql(&self, sql: &str) {
        let (url, sql) = (self.url.clone(), sql.to_owned());
        mote_pg::test::run(async move |_| {
            Pg::connect(&url).await?.batch(&sql).await?;
            Ok(())
        });
    }

    fn account(&self, n: i64) -> String {
        let token = format!("{n:0>42}A");
        let hash = mote_pg::sha256(token.as_bytes());
        let url = self.url.clone();
        mote_pg::test::run(async move |_| {
            let mut db = Pg::connect(&url).await?;
            let subject = n.to_string();
            db.query("INSERT INTO users (id, subject, name, email, rev) OVERRIDING SYSTEM VALUE VALUES ($1, $2, $2, 'person@example.test', 1)", &[Param::Int8(n), Param::Text(&subject)], |_| {}).await?;
            db.query("INSERT INTO docs (owner, kind, id, body, rev) VALUES ($1, 'guide', 'main', '{\"x\":15,\"linkedin\":15,\"min\":0,\"max\":50000,\"by\":\"me\"}', 1)", &[Param::Int8(n)], |_| {}).await?;
            db.query(
                "INSERT INTO mote_sessions (token_hash, subject, expires_at) VALUES ($1, $2, now() + interval '1 day')",
                &[Param::Bytea(&hash), Param::Text(&subject)],
                |_| {},
            )
            .await?;
            Ok(())
        });
        format!("cookie: __Host-session={token}\r\n")
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        if !std::thread::panicking() {
            admin(format!("DROP DATABASE {} WITH (FORCE)", self.name));
        } else {
            // Avoid panicking again if the database is the cause of the test failure.
            let url = database_url();
            let sql = format!("DROP DATABASE {} WITH (FORCE)", self.name);
            let _ = std::panic::catch_unwind(|| admin_query(url, sql));
        }
        let _ = std::fs::remove_dir_all(&self.data);
    }
}

fn admin_query(url: String, sql: String) {
    mote_pg::test::run(async move |_| {
        Pg::connect(&url).await?.batch(&sql).await?;
        Ok(())
    });
}

struct App {
    child: Child,
    port: u16,
}

impl App {
    fn start(db: &Scratch) -> Self {
        Self::with_issuer(db, "http://127.0.0.1:9")
    }

    fn with_issuer(db: &Scratch, issuer: &str) -> Self {
        let port = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let child = Command::new(env!("CARGO_BIN_EXE_engager"))
            .env("APP_DATABASE_URL", &db.url)
            .env("APP_LISTEN", format!("127.0.0.1:{port}"))
            .env("DATA_DIR", &db.data)
            .env("APP_PUBLIC_URL", PUBLIC)
            .env("APP_OIDC_ISSUER", issuer)
            .env("APP_OIDC_CLIENT_ID", "test-client")
            .env("APP_OIDC_CLIENT_SECRET", "test-secret")
            .env("APP_KEK", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=")
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        let app = Self { child, port };
        assert_eq!(app.send("GET", "/healthz", "", "").code, 200);
        app
    }

    fn connect(&self) -> TcpStream {
        let until = Instant::now() + Duration::from_secs(1);
        loop {
            match TcpStream::connect(("127.0.0.1", self.port)) {
                Ok(stream) => {
                    stream.set_read_timeout(Some(Duration::from_secs(1))).unwrap();
                    return stream;
                }
                Err(e) => assert!(Instant::now() < until, "cannot connect: {e}"),
            }
            std::thread::sleep(Duration::from_millis(1));
        }
    }

    fn open(&self, method: &str, path: &str, headers: &str, body: &[u8]) -> TcpStream {
        let mut io = self.connect();
        write!(io, "{method} {path} HTTP/1.1\r\nhost: engager.example\r\nconnection: close\r\n{headers}content-length: {}\r\n\r\n", body.len()).unwrap();
        io.write_all(body).unwrap();
        io
    }

    fn send(&self, method: &str, path: &str, headers: &str, body: &str) -> Answer {
        Answer::read(self.open(method, path, headers, body.as_bytes()))
    }

    fn doc(&self, method: &str, path: &str, cookie: &str, body: &str) -> Answer {
        self.send(method, &format!("/api/docs/{path}"), cookie, body)
    }

    fn sync(&self, cookie: &str, since: i64) -> Answer {
        self.send("GET", &format!("/api/sync?since={since}"), cookie, "").ok(200)
    }

    fn call(&self, token: &str, name: &str, args: &str) -> Answer {
        self.rpc(token, "tools/call", &format!(r#"{{"name":"{name}","arguments":{args}}}"#))
    }

    fn rpc(&self, token: &str, method: &str, params: &str) -> Answer {
        let headers = format!(
            "authorization: Bearer {token}\r\nmcp-protocol-version: 2025-11-25\r\ncontent-type: application/json\r\naccept: application/json, text/event-stream\r\n"
        );
        self.send(
            "POST",
            "/mcp",
            &headers,
            &format!(r#"{{"jsonrpc":"2.0","id":1,"method":"{method}","params":{params}}}"#),
        )
    }
}

impl Drop for App {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

struct Answer {
    code: u16,
    head: String,
    body: String,
}

impl Answer {
    fn read(mut io: TcpStream) -> Self {
        let mut reply = String::new();
        io.read_to_string(&mut reply).unwrap();
        let (head, body) = reply.split_once("\r\n\r\n").unwrap();
        Self { code: head[9..12].parse().unwrap(), head: head.into(), body: body.into() }
    }

    fn ok(self, code: u16) -> Self {
        assert_eq!(self.code, code, "response body: {}", self.body);
        self
    }

    fn header(&self, name: &str) -> &str {
        self.headers(name).next().unwrap()
    }

    fn headers<'a, 'n>(&'a self, name: &'n str) -> impl Iterator<Item = &'a str> + use<'a, 'n> {
        self.head
            .lines()
            .filter_map(|line| line.split_once(':'))
            .filter_map(move |(key, val)| key.eq_ignore_ascii_case(name).then_some(val.trim()))
    }
}

fn sign_in_failure(answer: Answer, status: u16, title: &str, message: &str, retry: &str) -> Answer {
    let answer = answer.ok(status);
    assert_eq!(answer.header("content-type"), "text/html; charset=utf-8");
    assert_eq!(answer.header("cache-control"), "no-store");
    let policy = answer.header("content-security-policy");
    assert!(policy.contains("script-src 'self'") && policy.contains("frame-ancestors 'none'"));
    assert_eq!(answer.header("referrer-policy"), "same-origin");
    assert_eq!(answer.header("x-content-type-options"), "nosniff");
    let cookies: Vec<_> = answer.headers("set-cookie").collect();
    for (name, cookie) in [
        "__Host-oidc",
        "__Host-engager-next",
        "__Host-engager-next-2",
        "__Host-engager-next-3",
        "__Host-engager-next-4",
    ]
    .into_iter()
    .zip(&cookies)
    {
        assert_eq!(*cookie, format!("{name}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0"));
    }
    assert_eq!(cookies.len(), 5);
    assert!(answer.body.contains(&format!("<h1>{title}</h1><p>{message}</p>")));
    assert!(answer.body.contains(&format!("<a href=\"{retry}\">Try again</a>")));
    assert!(!answer.body.contains("<script"));
    answer
}

#[test]
fn sign_in_failures_are_safe_html() {
    const GENERIC: &str = "Sign-in didn’t finish";
    const LOGIN: &str = "/auth/login";
    const NEXT: &str = "/auth/login?next=/guide%3Ftab%3Dconnections%26return%3D%252F%23settings";
    const BROWSER: &str = "accept: text/html\r\nsec-fetch-mode: navigate\r\nsec-fetch-site: cross-site\r\n";
    let db = Scratch::new();
    let provider = TcpListener::bind("127.0.0.1:0").unwrap();
    let issuer = format!("http://{}", provider.local_addr().unwrap());
    let app = App::with_issuer(&db, &issuer);
    let discovery = format!(
        r#"{{"issuer":"{issuer}","authorization_endpoint":"{issuer}/authorize","token_endpoint":"{issuer}/token"}}"#
    );
    let serve = std::thread::spawn(move || {
        let (io, _) = provider.accept().unwrap();
        io.set_read_timeout(Some(Duration::from_secs(1))).unwrap();
        let mut io = BufReader::new(io);
        let mut line = String::new();
        io.read_line(&mut line).unwrap();
        assert!(line.starts_with("GET /.well-known/openid-configuration "));
        while !line.is_empty() && line != "\r\n" {
            line.clear();
            io.read_line(&mut line).unwrap();
        }
        write!(io.get_mut(), "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{discovery}", discovery.len()).unwrap();
    });
    let begin = app.send("GET", NEXT, BROWSER, "").ok(302);
    serve.join().unwrap();
    let state = begin.header("location").split_once("&state=").unwrap().1.split('&').next().unwrap();
    let cookies: Vec<_> = begin
        .headers("set-cookie")
        .filter(|c| !c.contains("Max-Age=0"))
        .map(|c| c.split_once(';').unwrap().0)
        .collect();
    let flow = format!("{BROWSER}cookie: {}\r\n", cookies.join("; "));
    let denied =
        format!("/auth/callback?error=access_denied&error_description=%3Cimg%20src%3Dexample%3E&state={state}");
    let page = sign_in_failure(
        app.send("GET", &denied, &flow, ""),
        403,
        "You don’t have access yet",
        "Microapps ID didn’t let this account into Engager. Ask an admin to allow it, then try again.",
        NEXT,
    );
    assert!(!page.body.contains("<img") && !page.body.contains("%3Cimg") && !page.body.contains(state));
    sign_in_failure(app.send("GET", &denied, BROWSER, ""), 400, GENERIC, "Try again.", LOGIN);
    for query in [
        "error=access_denied&state=%3Csvg%3Einjected-state%3C%2Fsvg%3E".into(),
        format!("error=access_denied&state={state}&iss=https%3A%2F%2Fwrong.example"),
        format!("error=access_denied_extra&state={state}"),
        format!("error=%3Cscript%3Einjected-error%3C%2Fscript%3E&state={state}"),
    ] {
        let page = sign_in_failure(
            app.send("GET", &format!("/auth/callback?{query}"), &flow, ""),
            400,
            GENERIC,
            "Try again.",
            NEXT,
        );
        assert!(!page.body.contains("injected-") && !page.body.contains("wrong.example") && !page.body.contains(state));
    }
    let unavailable = "The Microapps ID service is unavailable. Try again.";
    // The discovery reply has been cached, and the stub stopped before the token request.
    sign_in_failure(
        app.send("GET", &format!("/auth/callback?code=fake-code&state={state}"), &flow, ""),
        502,
        GENERIC,
        unavailable,
        NEXT,
    );
    let disconnected = App::start(&db);
    sign_in_failure(disconnected.send("GET", NEXT, BROWSER, ""), 502, GENERIC, unavailable, NEXT);
    let me = app.send("GET", "/api/me", "accept: text/html\r\n", "").ok(401);
    assert!(me.header("content-type").starts_with("application/json"));
    assert_eq!(me.body, r#"{"error":"sign_in"}"#);
}

fn field<'a>(input: &'a str, name: &str) -> Val<'a> {
    let mut field = None;
    j::object(input.as_bytes(), |k, v| {
        if k == name {
            field = Some(v);
        }
        true
    })
    .unwrap();
    field.unwrap_or_else(|| panic!("missing property {name}"))
}

fn number(input: &str, name: &str) -> i64 {
    let Val::Num(n) = field(input, name) else { panic!("expected number {name}") };
    n.parse().unwrap()
}

fn string(input: &str, name: &str) -> String {
    let Val::Str(s) = field(input, name) else { panic!("expected string {name}") };
    s.into_owned()
}

fn nested<'a>(input: &'a str, name: &str) -> &'a str {
    let Val::Raw(s) = field(input, name) else { panic!("expected nested JSON at {name}") };
    s
}

fn event(io: &mut BufReader<TcpStream>, expected: i64) {
    let until = Instant::now() + Duration::from_secs(1);
    let mut line = String::new();
    loop {
        line.clear();
        assert!(Instant::now() < until && io.read_line(&mut line).unwrap() > 0);
        if let Some(rev) = line.strip_prefix("data: ") {
            assert_eq!(rev.trim().parse::<i64>().unwrap(), expected);
            break;
        }
    }
    // Consume the event delimiter and the HTTP chunk delimiter before checking for another event.
    for _ in 0..2 {
        line.clear();
        io.read_line(&mut line).unwrap();
    }
}

#[test]
fn sync_two_copies_and_isolated_events() {
    let db = Scratch::new();
    let a = App::start(&db);
    let b = App::start(&db);
    let alice = db.account(1);
    let bob = db.account(2);
    assert_eq!(a.send("GET", "/api/sync", "", "").ok(401).body, r#"{"error":"sign_in"}"#);
    let mut tab = BufReader::new(a.open("GET", "/api/events", &alice, b""));
    event(&mut tab, 1);
    b.doc("PUT", "drafts/other", &bob, r#"{"plat":"x","status":"draft","text":"private"}"#).ok(200);
    tab.get_ref().set_read_timeout(Some(Duration::from_millis(80))).unwrap();
    let mut line = String::new();
    assert!(matches!(
        tab.read_line(&mut line).unwrap_err().kind(),
        std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
    ));
    tab.get_ref().set_read_timeout(Some(Duration::from_secs(1))).unwrap();
    assert_eq!(a.sync(&alice, 1).body, r#"{"rev":1,"docs":[],"gone":[]}"#);
    assert_eq!(a.doc("PATCH", "drafts/other", &alice, r#"{"text":"intrusion"}"#).code, 404);
    a.doc("DELETE", "drafts/other", &alice, "").ok(200);
    event(&mut tab, 2);
    assert!(b.sync(&bob, 0).body.contains("private"));
    let first = b
        .doc(
            "PUT",
            "drafts/mine",
            &alice,
            r#"{"plat":"x","status":"draft","nested":{"keep":true,"array":[1]},"by":"from the page"}"#,
        )
        .ok(200);
    let rev = number(&first.body, "rev");
    event(&mut tab, rev);
    assert!(!b.sync(&bob, 0).body.contains("mine"));
    std::thread::scope(|s| {
        s.spawn(|| a.doc("PATCH", "drafts/mine", &alice, r#"{"nested":{"left":1,"array":[2]}}"#).ok(200));
        b.doc("PATCH", "drafts/mine", &alice, r#"{"nested":{"right":2,"nil":null}}"#).ok(200);
    });
    let delta = a.sync(&alice, rev).body;
    assert_eq!(number(&delta, "rev"), rev + 2);
    assert_eq!(delta.matches(r#"["drafts","mine",{"#).count(), 1);
    assert!(!delta.contains("guide") && !delta.contains("private"));
    for present in
        [r#""left": 1"#, r#""right": 2"#, r#""keep": true"#, r#""array": [2]"#, r#""nil": null"#, "from the page"]
    {
        assert!(delta.contains(present), "{delta}");
    }
    assert_eq!(a.sync(&alice, rev + 2).body, format!(r#"{{"rev":{},"docs":[],"gone":[]}}"#, rev + 2));
    a.doc("DELETE", "drafts/mine", &alice, "").ok(200);
    assert!(b.sync(&alice, rev + 2).body.contains(r#""gone":[["drafts","mine"]]"#));
    b.doc("PUT", "drafts/mine", &alice, r#"{"plat":"x","status":"draft","text":"recreated"}"#).ok(200);
    let recreated = a.sync(&alice, rev + 2).body;
    assert!(recreated.contains("recreated") && recreated.ends_with(r#""gone":[]}"#));
    assert_eq!(a.doc("DELETE", "guide/main", &alice, "").code, 409);
}

#[test]
fn imports_atomically_and_survives_restart() {
    let db = Scratch::new();
    let app = App::start(&db);
    let alice = db.account(1);
    let bad = r#"{"docs":[{"path":"lessons/partial","body":{"kind":"write"}},{"path":"drafts/bad","body":{"status":"draft"}}]}"#;
    app.send("POST", "/api/import", &alice, bad).ok(400);
    assert!(!app.sync(&alice, 0).body.contains("partial"));
    let good = r#"{"docs":[{"path":"guide/main","body":{"own":"Imported","by":"me"}},{"path":"posts/new","body":{"plat":"x","kind":"post","url":"https://x.com/1","date":"2026-09-10"}}]}"#;
    assert_eq!(app.send("POST", "/api/import", &alice, good).ok(200).body, r#"{"added":2,"kept":0}"#);
    assert_eq!(app.send("POST", "/api/import", &alice, good).ok(200).body, r#"{"added":0,"kept":2}"#);
    let saved = app.sync(&alice, 0).body;
    assert!(saved.contains("Imported"));
    drop(app);
    let app = App::start(&db);
    assert_eq!(app.sync(&alice, 0).body, saved);
    db.sql("UPDATE mote_sessions SET expires_at = now() - interval '1 second'");
    for path in ["/api/me", "/api/sync", "/api/events", "/api/connections"] {
        assert_eq!(app.send("GET", path, &alice, "").ok(401).body, r#"{"error":"sign_in"}"#);
    }
}

#[test]
fn uploads_and_ranges_are_private_and_limited() {
    let db = Scratch::new();
    let app = App::start(&db);
    let alice = db.account(1);
    let bob = db.account(2);
    let upload = |owner: &str, ty: &str, name: &str, content: &str| {
        app.send("POST", "/api/files", &format!("{owner}content-type: {ty}\r\nx-file-name: {name}\r\n"), content)
    };
    upload(&alice, "text/html", "index.html", "hostile").ok(415);
    upload(&alice, "image/svg+xml", "%gg", "hostile").ok(400);
    let image = upload(&alice, "image/svg+xml", "..%2Fbad%0d%0a.svg", "<svg></svg>").ok(200);
    let id = string(&image.body, "id");
    assert_eq!(number(&image.body, "sizeBytes"), 11);
    let url = format!("/_blob/{id}");
    app.send("GET", &url, &bob, "").ok(404);
    app.send("DELETE", &format!("/api/files/{id}"), &bob, "").ok(200);
    let range = app.send("GET", &url, &format!("{alice}range: bytes=0-4\r\n"), "").ok(206);
    assert_eq!(range.header("content-security-policy"), "sandbox; default-src 'none'");
    assert_eq!(range.header("x-content-type-options"), "nosniff");
    assert_eq!(range.header("content-type"), "image/svg+xml");
    assert_eq!(range.body, "<svg>");
    let attach = upload(&alice, "image/widget+xml", "..%2Fname%22%0d%0a%5cfile.xml", "<h1>hi</h1>").ok(200);
    let attach_id = string(&attach.body, "id");
    let attach = app.send("GET", &format!("/_blob/{attach_id}"), &alice, "").ok(200);
    assert!(attach.header("content-disposition").starts_with("attachment;"));
    assert!(!attach.header("content-disposition").contains(".."));
    let mut oversize = app.connect();
    write!(oversize, "POST /api/files HTTP/1.1\r\nhost: engager.example\r\nconnection: close\r\n{alice}content-type: image/png\r\nx-file-name: a.png\r\nexpect: 100-continue\r\ncontent-length: 20971521\r\n\r\n").unwrap();
    Answer::read(oversize).ok(413);
    db.sql("INSERT INTO files (id, owner, name, ctype, bytes) SELECT 'quota-' || s, 2, 'fill', 'image/png', 20971520 FROM generate_series(1,51) s");
    upload(&bob, "image/png", "over.png", &"x".repeat(5 << 20)).ok(413);
    drop(app);
    let app = App::start(&db);
    assert_eq!(app.send("GET", &url, &alice, "").ok(200).body, "<svg></svg>");
    app.send("DELETE", &format!("/api/files/{id}"), &alice, "").ok(200);
    app.send("GET", &url, &alice, "").ok(404);
}

fn b64(data: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::new();
    for bytes in data.chunks(3) {
        let n = bytes.iter().enumerate().fold(0, |n, (i, &b)| n | u32::from(b) << (16 - 8 * i));
        for i in 0..=bytes.len() {
            out.push(ALPHABET[(n >> (18 - 6 * i) & 63) as usize] as char);
        }
    }
    out
}

fn connect_agent(app: &App, cookie: &str, name: &str) -> (String, String, String) {
    let registration = format!(
        r#"{{"client_name":"{name}","redirect_uris":["{REDIRECT}"],"grant_types":["authorization_code","refresh_token"],"response_types":["code"],"token_endpoint_auth_method":"none"}}"#
    );
    let registered = app.send("POST", "/register", "content-type: application/json\r\n", &registration).ok(201);
    let client = string(&registered.body, "client_id");
    let verifier = "z".repeat(43);
    let challenge = b64(&mote::hash::sha256(verifier.as_bytes()));
    let query = format!(
        "/authorize?client_id={client}&redirect_uri={REDIRECT}&resource={RESOURCE}&scope=engager&response_type=code&code_challenge={challenge}&code_challenge_method=S256"
    );
    assert!(app.send("GET", &query, "", "").ok(303).header("location").starts_with("/auth/login?return_to="));
    let consent = app.send("GET", &query, cookie, "").ok(200);
    assert!(consent.body.contains("name=viewport") && consent.body.contains("class=oauth-consent"));
    assert!(consent.header("content-security-policy").contains("font-src 'self'"));
    assert_eq!(consent.header("referrer-policy"), "same-origin");
    assert!(consent.body.contains("Mona Sans") && consent.body.contains("prefers-color-scheme: dark"));
    let nonce = consent.body.split_once("name=consent value=\"").unwrap().1.split('"').next().unwrap();
    let headers = format!("{cookie}{FORM}origin: {PUBLIC}\r\n");
    let allowed =
        app.send("POST", "/authorize", &headers, &format!("client_id={client}&consent={nonce}&decision=allow")).ok(303);
    let code = allowed.header("location").split_once("code=").unwrap().1.split('&').next().unwrap();
    let tokens = app.send("POST", "/token", FORM, &format!("client_id={client}&resource={RESOURCE}&grant_type=authorization_code&code={code}&code_verifier={verifier}&redirect_uri={REDIRECT}")).ok(200);
    (client, string(&tokens.body, "access_token"), string(&tokens.body, "refresh_token"))
}

fn tool_data(answer: &Answer) -> &str {
    let result = nested(&answer.body, "result");
    if matches!(field(result, "isError"), Val::Bool(true)) {
        panic!("tool failed: {result}");
    }
    nested(result, "structuredContent")
}

#[test]
fn oauth_connections_and_mcp_tools_are_owner_scoped() {
    let db = Scratch::new();
    let app = App::start(&db);
    let alice = db.account(1);
    let bob = db.account(2);
    let (client, token, refresh) = connect_agent(&app, &alice, "Editor");
    let (_, bob_token, _) = connect_agent(&app, &bob, "Other");
    let connections = app.send("GET", "/api/connections", &alice, "").ok(200);
    assert!(connections.body.contains("Editor") && !connections.body.contains("Other"));
    app.send("DELETE", &format!("/api/connections/{client}"), &bob, "").ok(200);
    let tools = app.rpc(&token, "tools/list", "{}").ok(200);
    let mut count = 0;
    j::array(nested(nested(&tools.body, "result"), "tools").as_bytes(), |_| {
        count += 1;
        true
    })
    .unwrap();
    assert_eq!(count, 16);
    let skills = app.rpc(&token, "skills/list", "{}").ok(200);
    assert!(
        skills.body.contains("skill://find-engagement/SKILL.md")
            && skills.body.contains("skill://write-posts/SKILL.md")
    );
    let uri = r#"{"uri":"skill://write-posts/SKILL.md"}"#;
    let entry = app.rpc(&token, "skills/get", uri).ok(200);
    let skill = nested(nested(&entry.body, "result"), "skill");
    assert_eq!(string(skill, "uri"), "skill://write-posts/SKILL.md");
    let read = app.rpc(&token, "resources/read", uri).ok(200);
    let files = nested(nested(&read.body, "result"), "contents");
    let mut text = String::new();
    j::array(files.as_bytes(), |v| {
        let Val::Raw(file) = v else { panic!("expected skill resource") };
        text = string(file, "text");
        true
    })
    .unwrap();
    assert!(text.contains("# Write posts\n\n1. Call get_guide"));
    let mut hash = "sha256:".to_owned();
    for byte in mote::hash::sha256(text.as_bytes()) {
        use std::fmt::Write as _;
        write!(hash, "{byte:02x}").unwrap();
    }
    j::array(nested(skill, "resources").as_bytes(), |v| {
        let Val::Raw(resource) = v else { panic!("expected manifest entry") };
        assert_eq!(string(resource, "digest"), hash);
        assert_eq!(number(resource, "size"), text.len() as i64);
        true
    })
    .unwrap();
    let saved =
        app.call(&token, "save_draft", r#"{"text":"A careful first draft for later.","platform":"linkedin"}"#).ok(200);
    let draft = nested(tool_data(&saved), "draft");
    assert_eq!(string(draft, "written_by"), "Editor");
    let (id, seen) = (string(draft, "id"), string(draft, "updated"));
    assert!(!app.call(&bob_token, "list_drafts", "{}").ok(200).body.contains("careful"));
    let edit =
        |text| app.call(&token, "save_draft", &format!(r#"{{"id":"{id}","seen":"{seen}","text":"{text}"}}"#)).ok(200);
    std::thread::scope(|scope| {
        let a = scope.spawn(|| edit("The future arrives in small steps."));
        let b = edit("A separate revision from this client.");
        let a = a.join().unwrap();
        assert_ne!(a.body.contains("changed since you read it"), b.body.contains("changed since you read it"));
    });
    let refreshed = app
        .send(
            "POST",
            "/token",
            FORM,
            &format!("client_id={client}&resource={RESOURCE}&grant_type=refresh_token&refresh_token={refresh}"),
        )
        .ok(200);
    let new_token = string(&refreshed.body, "access_token");
    assert_ne!(new_token, token);
    app.send("DELETE", &format!("/api/connections/{client}"), &alice, "").ok(200);
    app.call(&new_token, "list_drafts", "{}").ok(401);
    app.call(&bob_token, "list_drafts", "{}").ok(200);
}

#[test]
fn mcp_guide_targets_posts_and_reconciliation() {
    let db = Scratch::new();
    let app = App::start(&db);
    let alice = db.account(1);
    let (_, token, _) = connect_agent(&app, &alice, "Scout");
    let call = |name: &str, args: &str| app.call(&token, name, args).ok(200);
    let guide = call("get_guide", r#"{"skill":"find-engagement"}"#);
    assert!(nested(&guide.body, "result").contains("\"text\":\"# Current rules"));
    assert!(call("get_guide", "{}").body.contains("missing argument"));
    assert!(call("get_guide", r#"{"skill":"find-engagement","wrong":true}"#).body.contains("unknown argument"));
    assert!(
        call("get_guide", r#"{"skill":"unknown"}"#)
            .body
            .contains("skill must be one of: find-engagement, write-posts.")
    );
    let updated = call("update_guide", r#"{"part":"min","value":"1,000","why":"Similar teams"}"#);
    assert_eq!(number(tool_data(&updated), "was"), 0);
    let targets = r#"{"targets":[{"url":"https://x.com/a/status/123","name":"Author","text":"An interesting post","reply":"A first reply"},{"url":"https://www.linkedin.com/posts/b","name":"Writer","text":"An interesting article","reply":"A second reply"}]}"#;
    let added = call("add_targets", targets);
    assert_eq!(nested(tool_data(&added), "already_saved"), "[]");
    assert_eq!(nested(tool_data(&call("add_targets", targets)), "added"), "[]");
    let first = call("list_targets", r#"{"status":"todo","platform":"x","limit":1}"#);
    let mut id = String::new();
    j::array(nested(tool_data(&first), "targets").as_bytes(), |v| {
        let Val::Raw(row) = v else { panic!("expected a target") };
        id = string(row, "id");
        true
    })
    .unwrap();
    let changed = call("update_target", &format!(r#"{{"id":"{id}","reply":"A better suggestion"}}"#));
    assert_eq!(string(tool_data(&changed), "updated"), id);
    app.doc(
        "PATCH",
        &format!("targets/{id}"),
        &alice,
        r#"{"reply":"The user's words","fb":{"note":"Fewer compliments"}}"#,
    )
    .ok(200);
    let feedback = call("list_targets", r#"{"status":"feedback"}"#);
    assert!(tool_data(&feedback).contains("Fewer compliments"));
    let changed = call("update_target", &format!(r#"{{"id":"{id}","reply":"Overwrite this"}}"#));
    assert!(changed.body.contains("The user edited the reply"));
    let lesson = call(
        "save_lessons",
        &format!(
            r#"{{"add":[{{"kind":"write","text":"Start with what the reader will learn","why":"Fewer compliments"}}],"learned":["{id}"]}}"#
        ),
    );
    assert_eq!(number(tool_data(&lesson), "learned"), 1);
    let feedback = call("list_targets", r#"{"status":"feedback"}"#);
    assert_eq!(nested(tool_data(&feedback), "targets"), "[]");
    let draft =
        call("save_draft", r#"{"text":"One small improvement a day keeps the work manageable.","platform":"x"}"#);
    let draft_id = string(nested(tool_data(&draft), "draft"), "id");
    let posted = call("mark_posted", &format!(r#"{{"id":"{draft_id}","date":"2026-10-10"}}"#));
    assert!(string(tool_data(&posted), "post").starts_with("d-"));
    let found = call(
        "reconcile_drafts",
        r#"{"published":[{"url":"https://x.com/a/status/234","text":"One small improvement a day keeps the work manageable."}]}"#,
    );
    assert!(nested(tool_data(&found), "moved").contains("x-234"));
    let stats = r#"{"stats":[{"url":"https://x.com/a/status/234","date":"2026-10-11","views":42},{"url":"https://x.com/a/status/234","date":"2026-10-11","views":43},{"url":"https://x.com/a/status/345","date":"2026-10-11","views":12}]}"#;
    assert!(nested(tool_data(&call("add_stats", stats)), "saved").contains("x-345"));
    let posts = call("list_posts", r#"{"platform":"x","kind":"post","needs":"text"}"#);
    assert!(tool_data(&posts).contains("x-345") && !tool_data(&posts).contains("x-234"));
    let state = app.sync(&alice, 0).body;
    assert!(state.contains(r#""views": 43"#) && !state.contains(r#""views": 42"#));
    assert_eq!(state.matches(r#""d": "2026-10-11""#).count(), 2);
    assert_eq!(string(tool_data(&call("delete_draft", &format!(r#"{{"id":"{draft_id}"}}"#))), "deleted"), draft_id);
}

#[test]
fn mcp_targets_can_be_migrated_corrected_and_deleted() {
    let db = Scratch::new();
    let app = App::start(&db);
    let (alice, bob) = (db.account(1), db.account(2));
    let (_, token, _) = connect_agent(&app, &alice, "Scout");
    let (_, bob_token, _) = connect_agent(&app, &bob, "Other");
    let call = |name: &str, args: &str| app.call(&token, name, args).ok(200);
    let data = |name: &str, args: &str| tool_data(&call(name, args)).to_owned();
    let target = |url: &str, more: &str| format!(r#"{{"url":"{url}","name":"Author","reply":"A reply"{more}}}"#);
    let add = |targets: &[String], more: &str| {
        data("add_targets", &format!(r#"{{"targets":[{}]{more}}}"#, targets.join(",")))
    };
    let listed = |args: &str| data("list_targets", args);

    // A link saved before links were normalized still counts.
    app.doc(
        "PUT",
        "targets/old",
        &alice,
        r#"{"day":"2026-12-01","n":1,"plat":"x","name":"Old","url":"https://twitter.com/Old/status/9?s=20","draft":"Hi","reply":null,"status":"todo"}"#,
    )
    .ok(200);
    let text = r#","text":"A post","followers":6890,"role":"Founder""#;
    let links = [
        "https://x.com/Some/status/1",
        "https://x.com/some/status/1/",
        "https://twitter.com/some/status/1",
        "https://x.com/some/status/1?s=20",
        "https://x.com/old/status/9",
    ];
    let saved = add(&links.map(|url| target(url, text)), r#","day":"2026-12-21""#);
    assert_eq!(nested(&saved, "added"), r#"["2026-12-21-x-01"]"#);
    assert_eq!(nested(&saved, "already_saved").matches("https://").count(), 4);
    assert!(nested(&saved, "targets").contains("https://x.com/some/status/1"));
    let saved = add(&["https://lnkd.in/p/aB", "https://lnkd.in/p/aB/"].map(|url| target(url, text)), "");
    assert_eq!(nested(&saved, "already_saved"), r#"["https://lnkd.in/p/aB/"]"#);

    // A summary is enough, and a past batch keeps its day and status.
    assert!(
        call("add_targets", &format!(r#"{{"targets":[{}]}}"#, target("https://x.com/a/status/2", "")))
            .body
            .contains("needs the text")
    );
    let past = target("https://x.com/a/status/2", r#","why":"A summary","day":"2026-12-20","status":"done""#);
    assert_eq!(nested(&add(&[past], ""), "added"), r#"["2026-12-20-x-01"]"#);
    assert!(listed(r#"{"day":"2026-12-20","status":"done"}"#).contains("A summary"));
    let day = listed(r#"{"day":"2026-12-21","limit":200}"#);
    assert!(day.contains(r#""followers":6890"#) && day.contains(r#""role":"Founder""#));
    assert!(call("list_targets", r#"{"limit":201}"#).body.contains("between 1 and 200"));

    // Status: many at once, safe to repeat, with a record of who changed it.
    let done = r#"{"ids":["2026-12-21-x-01","2026-12-21-x-01","nope"],"status":"done","note":"Migrated"}"#;
    let first = data("set_target_status", done);
    assert_eq!(nested(&first, "updated"), r#"["2026-12-21-x-01"]"#);
    assert_eq!(nested(&first, "not_found"), r#"["nope"]"#);
    assert_eq!(nested(&data("set_target_status", done), "unchanged"), r#"["2026-12-21-x-01"]"#);
    assert!(listed(r#"{"status":"done"}"#).contains("2026-12-21-x-01"));
    assert!(!listed(r#"{"status":"todo"}"#).contains("2026-12-21-x-01"));
    let link = r#"{"ids":["2026-12-21-x-01"],"status":"done","replied_url":"https://x.com/me/status/77","replied_at":"2026-12-21"}"#;
    assert_eq!(nested(&data("set_target_status", link), "updated"), r#"["2026-12-21-x-01"]"#);
    let full = data("get_target", r#"{"id":"2026-12-21-x-01"}"#);
    let full = nested(&full, "target");
    assert_eq!((string(full, "done_at"), number(full, "followers")), ("2026-12-21".into(), 6890));
    assert_eq!(nested(full, "history").matches(r#""by":"Scout""#).count(), 2);
    assert!(nested(full, "history").contains("Migrated"));
    assert!(data("list_posts", r#"{"kind":"reply"}"#).contains("x-77"));
    assert!(call("set_target_status", &link.replace("\"done\"", "\"skipped\"")).body.contains("go with status done"));
    assert!(
        call("set_target_status", &link.replace("2026-12-21\"}", "yesterday\"}")).body.contains("replied_at must be")
    );

    // Corrections, also on a finished target. The suggestion stays protected.
    let moved = r#"{"id":"2026-12-21-x-01","day":"2026-12-20","followers":7000}"#;
    assert_eq!(string(&data("update_target", moved), "updated"), "2026-12-21-x-01");
    let moved = app.sync(&alice, 0).body;
    assert!(moved.contains(r#""n": 2"#) && moved.contains(r#""fol": 7000"#));
    assert!(call("update_target", r#"{"id":"2026-12-21-x-01","reply":"New"}"#).body.contains("not todo"));
    assert!(call("update_target", r#"{"id":"2026-12-21-x-01"}"#).body.contains("at least one field"));
    assert!(
        call("update_target", r#"{"id":"old","url":"https://twitter.com/a/status/2"}"#)
            .body
            .contains("already has this link")
    );

    // Deleting is all or nothing, asks for the user's word when they used the target, and stays inside the account.
    app.doc("PATCH", "targets/old", &alice, r#"{"fb":{"note":"Too short"}}"#).ok(200);
    assert_eq!(nested(nested(&data("get_target", r#"{"id":"old"}"#), "target"), "feedback"), r#"["Too short"]"#);
    let both = r#"{"ids":["2026-12-20-x-01","old"]"#;
    assert!(call("delete_target", &format!("{both}}}")).body.contains("Nothing was deleted"));
    let foreign = app.call(&bob_token, "delete_target", &format!(r#"{both},"user_asked":true}}"#)).ok(200);
    assert_eq!(nested(tool_data(&foreign), "deleted"), "[]");
    let gone = data("delete_target", &format!(r#"{both},"user_asked":true}}"#));
    assert_eq!(nested(&gone, "deleted"), r#"["2026-12-20-x-01","old"]"#);
    assert!(call("get_target", r#"{"id":"old"}"#).body.contains("There is no target old"));
}

#[test]
fn oauth_migration_matches_the_pinned_engine() {
    assert_eq!(include_str!("../migrations/0005_oauth.sql"), mote_auth::oauth::SCHEMA);
}

#[test]
fn consent_styles_only_reference_served_page_assets() {
    let db = Scratch::new();
    let app = App::start(&db);
    let page = app.send("GET", "/", "", "").ok(200);
    if page.body.contains("Run <code>mote ui</code> to build the interface.") {
        // The server branch embeds a placeholder until the page branch is merged.
        return;
    }
    let css = include_str!("../src/consent.css");
    let mut assets = 0;
    for value in css.split("url(").skip(1) {
        let asset = value.split_once(')').expect("complete CSS url()").0.trim().trim_matches(['"', '\'']);
        if asset.starts_with("/assets/") {
            app.send("HEAD", asset, "", "").ok(200);
            assets += 1;
        }
    }
    assert!(assets >= 2, "expected both Mona Sans subsets");
}
