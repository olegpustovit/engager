//! The server over HTTP. Each case creates its own database and file directory.
//! Run the heavier cases one at a time to avoid concurrent database cleanup hitting the two-second limit.
use mote::json::{self as j, Val};
use mote_pg::{Param, Pg};
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::{SocketAddr, TcpListener, TcpStream},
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
    address: SocketAddr,
}

impl App {
    fn start(db: &Scratch) -> Self {
        Self::with_issuer(db, "http://127.0.0.1:9")
    }

    fn with_issuer(db: &Scratch, issuer: &str) -> Self {
        Self::with_stderr(db, issuer, Stdio::inherit())
    }

    fn with_stderr(db: &Scratch, issuer: &str, stderr: Stdio) -> Self {
        let address = mote::test::address();
        let child = Command::new(env!("CARGO_BIN_EXE_engager"))
            .env("APP_DATABASE_URL", &db.url)
            .env("APP_LISTEN", address.to_string())
            .env("DATA_DIR", &db.data)
            .env("APP_PUBLIC_URL", PUBLIC)
            .env("APP_OIDC_ISSUER", issuer)
            .env("APP_OIDC_CLIENT_ID", "test-client")
            .env("APP_OIDC_CLIENT_SECRET", "test-secret")
            .env("APP_KEK", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=")
            .stdout(Stdio::null())
            .stderr(stderr)
            .spawn()
            .unwrap();
        let app = Self { child, address };
        assert_eq!(app.send("GET", "/healthz", "", "").code, 200);
        app
    }

    fn connect(&self) -> TcpStream {
        let until = Instant::now() + Duration::from_secs(1);
        loop {
            match TcpStream::connect(self.address) {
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

#[test]
fn request_log_excludes_secret_paths_and_queries() {
    let db = Scratch::new();
    std::fs::create_dir_all(&db.data).unwrap();
    let path = db.data.join("request.log");
    let log = std::fs::File::create(&path).unwrap();
    let mut app = App::with_stderr(&db, "http://127.0.0.1:9", log.into());
    for prefix in ["/reset/", "/invite/", "/auth/login/"] {
        app.send("GET", &format!("{prefix}path-canary"), "", "");
    }
    app.send("GET", "/auth/callback?code=callback-canary", "", "");
    app.send("HEAD", "/upload?t=upload-canary", "", "").ok(403);
    // Let the loop flush its request lines before reading the log.
    assert!(Command::new("kill").args(["-TERM", &app.child.id().to_string()]).status().unwrap().success());
    assert!(app.child.wait().unwrap().success());
    let log = std::fs::read_to_string(path).unwrap();
    for route in ["/healthz", "/auth/callback", "/upload"] {
        assert!(log.contains(&format!(r#""path":"{route}""#)));
    }
    assert!(log.lines().filter(|line| line.contains(r#""msg":"request""#)).count() >= 6);
    assert!(!log.contains("-canary"));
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
fn serial_sync_two_copies_and_isolated_events() {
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
fn serial_uploads_and_ranges_are_private_and_limited() {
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
    write!(oversize, "POST /api/files HTTP/1.1\r\nhost: engager.example\r\nconnection: close\r\n{alice}content-type: image/png\r\nx-file-name: a.png\r\nexpect: 100-continue\r\ncontent-length: 99614721\r\n\r\n").unwrap();
    Answer::read(oversize).ok(413);
    db.sql("INSERT INTO files (id, owner, name, ctype, bytes) SELECT 'quota-' || n, 2, 'fill', 'image/png', 1073741824 FROM generate_series(1,10) n");
    upload(&bob, "image/png", "over.png", "x").ok(413);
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
    connect_agent_with_resource(app, cookie, name, &format!("&resource={RESOURCE}"))
}

fn connect_agent_with_resource(app: &App, cookie: &str, name: &str, resource: &str) -> (String, String, String) {
    let registration = format!(
        r#"{{"client_name":"{name}","redirect_uris":["{REDIRECT}"],"grant_types":["authorization_code","refresh_token"],"response_types":["code"],"token_endpoint_auth_method":"none"}}"#
    );
    let registered = app.send("POST", "/register", "content-type: application/json\r\n", &registration).ok(201);
    let client = string(&registered.body, "client_id");
    let verifier = "z".repeat(43);
    let challenge = b64(&mote::hash::sha256(verifier.as_bytes()));
    let query = format!(
        "/authorize?client_id={client}&redirect_uri={REDIRECT}{resource}&scope=engager&response_type=code&code_challenge={challenge}&code_challenge_method=S256"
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
    let tokens = app.send("POST", "/token", FORM, &format!("client_id={client}{resource}&grant_type=authorization_code&code={code}&code_verifier={verifier}&redirect_uri={REDIRECT}")).ok(200);
    (client, string(&tokens.body, "access_token"), string(&tokens.body, "refresh_token"))
}

fn tool_data(answer: &Answer) -> &str {
    let result = nested(&answer.body, "result");
    if matches!(field(result, "isError"), Val::Bool(true)) {
        panic!("tool failed: {result}");
    }
    nested(result, "structuredContent")
}

fn tool_error(answer: &Answer) -> String {
    let result = nested(&answer.body, "result");
    assert!(matches!(field(result, "isError"), Val::Bool(true)));
    let mut error = None;
    j::array(nested(result, "content").as_bytes(), |item| {
        if let Val::Raw(item) = item {
            error = Some(string(item, "text"));
        }
        true
    })
    .unwrap();
    error.unwrap()
}

fn target(answer: &Answer) -> &str {
    nested(tool_data(answer), "target")
}

fn synced_target<'a>(sync: &'a Answer, id: &str) -> &'a str {
    synced_document(sync, "targets", id)
}

fn synced_document<'a>(sync: &'a Answer, document_kind: &str, id: &str) -> &'a str {
    let mut document = None;
    j::array(nested(&sync.body, "docs").as_bytes(), |doc| {
        let Val::Raw(tuple) = doc else { return false };
        let mut fields = Vec::new();
        j::array(tuple.as_bytes(), |val| {
            fields.push(val);
            true
        })
        .unwrap();
        if let [Val::Str(kind), Val::Str(found), Val::Raw(body)] = fields.as_slice()
            && kind == document_kind
            && found == id
        {
            assert!(document.replace(*body).is_none());
        }
        true
    })
    .unwrap();
    document.unwrap_or_else(|| panic!("No synced document {document_kind}/{id}"))
}

fn quoted(text: &str) -> String {
    let mut out = Vec::new();
    j::str(&mut out, text.as_bytes());
    String::from_utf8(out).unwrap()
}

fn objects<'a>(data: &'a str, name: &str) -> Vec<&'a str> {
    let mut result = Vec::new();
    j::array(nested(data, name).as_bytes(), |item| {
        let Val::Raw(item) = item else { return false };
        result.push(item);
        true
    })
    .unwrap();
    result
}

#[test]
fn serial_oauth_connections_and_mcp_tools_are_owner_scoped() {
    let db = Scratch::new();
    let app = App::start(&db);
    let alice = db.account(1);
    let bob = db.account(2);
    // Clients that omit resource at authorization, exchange and refresh use our MCP endpoint.
    let (client, token, refresh) = connect_agent_with_resource(&app, &alice, "Editor", "");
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
    assert_eq!(count, 19);
    assert!(tools.body.contains(r#""name":"list_edits""#));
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
        .send("POST", "/token", FORM, &format!("client_id={client}&grant_type=refresh_token&refresh_token={refresh}"))
        .ok(200);
    let new_token = string(&refreshed.body, "access_token");
    assert_ne!(new_token, token);
    app.send("DELETE", &format!("/api/connections/{client}"), &alice, "").ok(200);
    app.call(&new_token, "list_drafts", "{}").ok(401);
    app.call(&bob_token, "list_drafts", "{}").ok(200);
}

#[test]
fn serial_mcp_guide_targets_posts_and_reconciliation() {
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
fn serial_mcp_targets_can_be_migrated_corrected_and_deleted() {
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
fn serial_mcp_targets_keep_post_text_and_protect_user_versions() {
    let db = Scratch::new();
    let app = App::start(&db);
    let (alice, bob) = (db.account(1), db.account(2));
    let (_, token, _) = connect_agent(&app, &alice, "Scout");
    let (_, other, _) = connect_agent(&app, &bob, "Other");
    let call = |name: &str, args: &str| app.call(&token, name, args).ok(200);
    let full = " First line.\r\n\r\nSecond line: <b>текст & 🌻</b>\n ";
    let text = quoted(full);
    let add = call(
        "add_targets",
        &format!(
            r#"{{"day":"2026-03-16","targets":[
            {{"url":"https://x.com/a/status/401","name":"A","reply":"Draft A","text":{text},"summary":"  Two statements.  ","why":"Relevant."}},
            {{"url":"https://x.com/b/status/402","name":"B","reply":"Draft B","summary":"Only the gist."}},
            {{"url":"https://x.com/c/status/403","name":"C","reply":"Draft C","why":"old-style summary"}}
        ]}}"#
        ),
    );
    assert_eq!(nested(tool_data(&add), "needs_text"), r#"["2026-03-16-x-02","2026-03-16-x-03"]"#);
    let get = |id| call("get_target", &format!(r#"{{"id":"{id}"}}"#));
    let first = get("2026-03-16-x-01");
    let first = target(&first);
    assert_eq!(string(first, "text"), full);
    assert_eq!(string(first, "summary"), "Two statements.");
    assert_eq!(string(first, "why"), "Relevant.");
    let legacy = get("2026-03-16-x-03");
    let legacy = target(&legacy);
    assert_eq!(string(legacy, "text"), "");
    assert_eq!(string(legacy, "summary"), "");
    assert_eq!(string(legacy, "why"), "old-style summary");

    let edited = "2026-03-16-x-02";
    let mine = "2026-03-16-x-01";
    let before = app
        .doc(
            "PATCH",
            &format!("targets/{edited}"),
            &alice,
            r#"{"reply":"My reply","fb":{"note":"Mine"},"learned":true,"by":"reader"}"#,
        )
        .ok(200);
    let since = number(&before.body, "rev");
    let update = call("update_target", &format!(r#"{{"id":"{edited}","text":{text},"summary":"  New summary.  "}}"#));
    assert_eq!(string(tool_data(&update), "updated"), edited);
    let delta = app.sync(&alice, since);
    let changed = synced_target(&delta, edited);
    assert_eq!(string(changed, "text"), full);
    assert_eq!(string(changed, "summary"), "New summary.");
    assert_eq!(string(changed, "reply"), "My reply");
    assert_eq!(string(changed, "draft"), "Draft B");
    assert_eq!(string(changed, "by"), "reader");
    assert_eq!(string(nested(changed, "fb"), "note"), "Mine");
    assert!(matches!(field(changed, "learned"), Val::Bool(true)));
    assert!(!delta.body.contains(mine));

    for versions in [r#""Set aside""#, r#"["Set aside","Older"]"#] {
        app.doc("PATCH", &format!("targets/{mine}"), &alice, &format!(r#"{{"mine":{versions}}}"#)).ok(200);
        let saved = get(mine);
        let saved = target(&saved);
        assert!(matches!(field(saved, "edited_by_user"), Val::Bool(true)));
        assert!(matches!(field(saved, "reply"), Val::Null));
        assert!(!saved.contains("Set aside") && !saved.contains(r#""mine":"#));
        for field in ["reply", "why"] {
            let error = tool_error(&call("update_target", &format!(r#"{{"id":"{mine}","{field}":"Overwrite"}}"#)));
            assert!(error.contains(mine) && error.contains("user edited"));
        }
        let error = tool_error(&call("delete_target", &format!(r#"{{"ids":["{mine}"]}}"#)));
        assert!(error.contains(mine) && error.contains("Nothing was deleted"));
    }
    let feedback = call("list_targets", r#"{"status":"feedback"}"#);
    assert_eq!(nested(tool_data(&feedback), "targets"), "[]");
    let listed = call("list_targets", r#"{"status":"todo"}"#);
    assert!(tool_data(&listed).contains(r#""edited_by_user":true"#));
    assert!(!tool_data(&listed).contains("Set aside"));
    let guide = call("get_guide", r#"{"skill":"find-engagement"}"#);
    for phrase in ["word for word", r#"needs \"text\""#] {
        assert!(guide.body.contains(phrase));
    }
    assert!(!guide.body.contains("Set aside"));

    let done = call("set_target_status", &format!(r#"{{"ids":["{mine}"],"status":"done"}}"#));
    assert!(nested(tool_data(&done), "updated").contains(mine));
    let filled = call("update_target", &format!(r#"{{"id":"{mine}","text":{text},"summary":"Fixed."}}"#));
    assert_eq!(string(tool_data(&filled), "updated"), mine);
    let saved = get(mine);
    let saved = target(&saved);
    assert_eq!(string(saved, "status"), "done");
    let sync = app.sync(&alice, 0);
    assert_eq!(nested(synced_target(&sync, mine), "mine").replace(", ", ","), r#"["Set aside","Older"]"#);
    assert!(matches!(field(saved, "reply"), Val::Null));
    assert_eq!(string(saved, "draft"), "Draft A");
    assert_eq!(string(saved, "why"), "Relevant.");
    assert_eq!(string(saved, "summary"), "Fixed.");
    assert!(tool_error(&call("update_target", &format!(r#"{{"id":"{mine}","why":"Other"}}"#))).contains("not todo"));

    for name in ["get_target", "update_target"] {
        let update = if name == "update_target" { r#", "text":"Other""# } else { "" };
        let foreign = app.call(&other, name, &format!(r#"{{"id":"{mine}"{update}}}"#)).ok(200);
        assert!(tool_error(&foreign).contains("There is no target"));
    }
    let foreign = app.call(&other, "list_targets", r#"{"needs":"text"}"#).ok(200);
    assert_eq!(nested(tool_data(&foreign), "targets"), "[]");
    assert!(!app.sync(&bob, 0).body.contains("Set aside"));

    let cut = |s| format!(r#"{{"id":"{edited}","text":{}}}"#, quoted(s));
    for input in ["Post… see more", "Post ...SHOW MORE\u{a0}", "Post read more\n"] {
        let error = tool_error(&call("update_target", &cut(input)));
        assert!(error.contains(edited) && error.contains("cut off"));
    }
    assert!(tool_error(&call("update_target", &cut("\n\u{feff}"))).contains("text is empty"));
    let empty = call("update_target", &format!(r#"{{"id":"{edited}","summary":"  "}}"#));
    assert!(tool_error(&empty).contains("summary is empty"));
    let added = call(
        "add_targets",
        r#"{"targets":[{"url":"https://x.com/a/status/404","name":"D","text":"Truncated… see more","reply":"Hello"}]}"#,
    );
    assert!(tool_error(&added).contains("targets[0].text ends with \"see more\""));
    let added = call(
        "add_targets",
        r#"{"targets":[{"url":"https://x.com/a/status/404","name":"D","text":"  ","reply":"Hello"}]}"#,
    );
    assert!(tool_error(&added).contains("targets[0] needs the text"));
}

#[test]
fn serial_replies_page_routes_round_trip_and_mcp_pages_a_whole_day() {
    let db = Scratch::new();
    let app = App::start(&db);
    let alice = db.account(1);
    let (_, token, _) = connect_agent(&app, &alice, "Scout");
    let full = "Å и 🌻\n\nLast line.";
    let text = quoted(full);
    let body = format!(
        r#"{{"day":"2026-03-16","plat":"x","status":"todo","why":"Reason.","text":{text},"summary":"Gist.","draft":"AI","reply":null,"mine":["Mine","Older"]}}"#
    );
    let put = app.doc("PUT", "targets/page", &alice, &body).ok(200);
    let synced = app.sync(&alice, number(&put.body, "rev") - 1);
    assert_eq!(string(synced_target(&synced, "page"), "text"), full);
    assert_eq!(string(synced_target(&synced, "page"), "summary"), "Gist.");
    assert!(matches!(field(synced_target(&synced, "page"), "reply"), Val::Null));
    let patch = app
        .doc(
            "PATCH",
            "targets/page",
            &alice,
            r#"{"summary":"Changed.","mine":["Set aside"],"reply":"Actually posted","status":"done"}"#,
        )
        .ok(200);
    let synced = app.sync(&alice, number(&patch.body, "rev") - 1);
    let edited = synced_target(&synced, "page");
    assert_eq!(string(edited, "text"), full);
    assert_eq!(string(edited, "summary"), "Changed.");
    assert_eq!(nested(edited, "mine"), r#"["Set aside"]"#);
    assert_eq!(string(edited, "reply"), "Actually posted");
    let patch = app.doc("PATCH", "targets/page", &alice, r#"{"mine":[]}"#).ok(200);
    let empty = app.sync(&alice, number(&patch.body, "rev") - 1);
    assert_eq!(nested(synced_target(&empty, "page"), "mine"), "[]");

    // Include old records with no text, newer records with blank text and rows that the filter must skip.
    let mut import = (0..124)
        .map(|n| {
            let extra = match n % 3 {
                0 => "",
                1 => r#", "text":"\u00a0\n\ufeff""#,
                _ => r#", "text":null"#,
            };
            format!(r#"{{"path":"targets/batch-{n:03}","body":{{"day":"2026-03-16","plat":"x","status":"done","why":"Legacy summary"{extra}}}}}"#)
        })
        .collect::<Vec<_>>();
    import.push(format!(r#"{{"path":"targets/imported","body":{body}}}"#));
    import.push(r#"{"path":"targets/not-missing","body":{"day":"2026-03-16","plat":"x","status":"done","text":"Complete","summary":"Present"}}"#.into());
    import.push(r#"{"path":"targets/earlier","body":{"day":"2026-03-15","plat":"x","status":"done"}}"#.into());
    import.push(
        r#"{"path":"targets/other-platform","body":{"day":"2026-03-16","plat":"linkedin","status":"done"}}"#.into(),
    );
    let imported = app.send("POST", "/api/import", &alice, &format!(r#"{{"docs":[{}]}}"#, import.join(","))).ok(200);
    assert_eq!(number(&imported.body, "added"), 128);
    let synced = app.sync(&alice, 0);
    let saved = synced_target(&synced, "imported");
    assert_eq!(string(saved, "text"), full);
    assert_eq!(string(saved, "summary"), "Gist.");
    assert_eq!(nested(saved, "mine").replace(' ', ""), r#"["Mine","Older"]"#);
    assert_eq!(string(synced_target(&synced, "batch-000"), "why"), "Legacy summary");

    let list = |needs: &str, day: &str, limit: u32, before: &str| {
        app.call(
            &token,
            "list_targets",
            &format!(r#"{{"needs":"{needs}","day":"{day}","status":"done","platform":"x","limit":{limit}{before}}}"#),
        )
        .ok(200)
    };
    let collect = |response: &Answer, ids: &mut Vec<String>| {
        let data = tool_data(response);
        j::array(nested(data, "targets").as_bytes(), |item| {
            let Val::Raw(row) = item else { return false };
            ids.push(string(row, "id"));
            let text = string(row, "text");
            assert!(!text.contains("Complete"));
            assert_eq!(number(row, "text_length"), text.encode_utf16().count() as i64);
            true
        })
        .unwrap();
    };
    let expected = (0..124).rev().map(|n| format!("batch-{n:03}")).collect::<Vec<_>>();
    for needs in ["text", "summary"] {
        let mut ids = Vec::new();
        let all = list(needs, "2026-03-16", 200, "");
        collect(&all, &mut ids);
        assert_eq!(ids, expected);
        assert!(matches!(field(tool_data(&all), "before"), Val::Null));
        ids.clear();
        let mut before = String::new();
        for _ in 0..3 {
            let page = list(needs, "2026-03-16", 50, &before);
            collect(&page, &mut ids);
            before = match field(tool_data(&page), "before") {
                Val::Str(cursor) => format!(r#", "before":"{cursor}""#),
                Val::Null => break,
                _ => panic!("Invalid cursor"),
            };
        }
        assert_eq!(ids, expected);
    }
}

#[test]
fn serial_mcp_accepts_full_post_batches_and_names_document_limit_errors() {
    let db = Scratch::new();
    let app = App::start(&db);
    let alice = db.account(1);
    let (_, token, _) = connect_agent(&app, &alice, "Scout");
    let call = |name: &str, args: &str| app.call(&token, name, args).ok(200);
    let row = |index: usize, text: &str| {
        format!(
            r#"{{"url":"https://x.com/a/status/{index}","name":"Author","reply":"Draft","summary":"An overview.","text":{text}}}"#
        )
    };
    let batch = |rows: &[String], day: &str| format!(r#"{{"day":"{day}","targets":[{}]}}"#, rows.join(","));
    let sizes = (0..50).map(|i| if i == 0 { 3_000 } else { 10_000 });
    let rows = sizes
        .enumerate()
        .map(|(i, n)| row(i + 1000, &quoted(&format!("\n{}x", "🌻".repeat(n - 2)))))
        .collect::<Vec<_>>();
    let args = batch(&rows, "2026-03-16");
    assert!(args.len() > 1_900_000);
    let saved = call("add_targets", &args);
    assert_eq!(nested(tool_data(&saved), "added").matches("2026-03-16-x-").count(), 50);
    for (id, n) in [("2026-03-16-x-01", 3_000), ("2026-03-16-x-50", 10_000)] {
        let got = call("get_target", &format!(r#"{{"id":"{id}"}}"#));
        assert!(string(target(&got), "text") == format!("\n{}x", "🌻".repeat(n - 2)));
    }
    let page = call("list_targets", r#"{"day":"2026-03-16","limit":1}"#);
    j::array(nested(tool_data(&page), "targets").as_bytes(), |item| {
        let Val::Raw(row) = item else { return false };
        assert_eq!(number(row, "text_length"), 2 * 9998 + 2);
        assert_eq!(string(row, "text").encode_utf16().count(), 359);
        true
    })
    .unwrap();

    let oversized = quoted(&"a".repeat(256 << 10));
    let error = call("add_targets", &batch(&[row(2000, r#""Whole post.""#), row(2001, &oversized)], "2026-03-17"));
    let error = tool_error(&error);
    assert!(error.contains("2026-03-17-x-02") && error.contains("256 KB"));
    let empty = call("list_targets", r#"{"day":"2026-03-17"}"#);
    assert_eq!(nested(tool_data(&empty), "targets"), "[]");
    let update = call("update_target", &format!(r#"{{"id":"2026-03-16-x-50","text":{oversized}}}"#));
    assert!(tool_error(&update).contains("2026-03-16-x-50 is too large"));
}

#[test]
fn serial_wording_versions_capture_replies_and_page_through_owned_documents() {
    let db = Scratch::new();
    let app = App::start(&db);
    let (alice, bob) = (db.account(1), db.account(2));
    let (_, token, _) = connect_agent(&app, &alice, "Scout");
    let (_, other, _) = connect_agent(&app, &bob, "Other");
    let call = |name: &str, args: &str| app.call(&token, name, args).ok(200);
    let edit = |args: &str| call("list_edits", args);
    let added = call(
        "add_targets",
        r#"{"day":"2026-03-16","targets":[
        {"url":"https://x.com/a/status/401","name":"A","reply":"First AI","text":"Source only.","why":"Reason."},
        {"url":"https://linkedin.com/feed/update/urn:li:activity:7250000000000000042/","name":"B","reply":"AI as written","text":"Another source."},
        {"url":"https://x.com/a/status/403","name":"C","reply":"One AI","text":"Stranger's words."}]}"#,
    );
    assert_eq!(nested(tool_data(&added), "added").matches("2026-03-16").count(), 3);
    let a = "2026-03-16-x-01";
    let b = "2026-03-16-linkedin-01";
    let c = "2026-03-16-x-02";
    let detail = |id| edit(&format!(r#"{{"kind":"reply","id":"{id}"}}"#));
    assert_eq!(
        string(tool_data(&call("update_target", &format!(r#"{{"id":"{a}","reply":"Second AI"}}"#))), "updated"),
        a
    );
    for words in ["T", "Typing", "Typing is done", "Typing is done"] {
        app.doc("PATCH", &format!("targets/{a}"), &alice, &format!(r#"{{"reply":"{words}"}}"#)).ok(200);
    }
    let before_post = detail(a);
    let versions = objects(tool_data(&before_post), "versions");
    assert_eq!(
        versions.iter().map(|row| string(row, "text")).collect::<Vec<_>>(),
        ["Typing is done", "Second AI", "First AI"]
    );
    assert_eq!(string(versions[1], "agent"), "Scout");
    assert_eq!(string(versions[0], "who"), "me");
    app.doc("PATCH", &format!("targets/{a}"), &alice, r#"{"status":"done","reply":"Actually posted","mine":["Typing is done"],"learned":true,"fb":{"reply":["Too formal"],"note":"Use everyday words"}}"#).ok(200);
    let done = call("set_target_status", &format!(r#"{{"ids":["{b}"],"status":"done"}}"#));
    assert!(nested(tool_data(&done), "updated").contains(b));
    app.doc(
        "PATCH",
        &format!("targets/{c}"),
        &alice,
        r#"{"status":"skipped","mine":["Set aside only"],"fb":{"post":["Off topic"]}}"#,
    )
    .ok(200);

    let data = edit("{}");
    let all = objects(tool_data(&data), "edits");
    assert_eq!(all.iter().map(|row| string(row, "id")).collect::<Vec<_>>(), [c, b, a]);
    assert!(matches!(field(all[0], "user_or_posted_text"), Val::Null));
    assert!(nested(all[0], "skip_reasons").contains("Off topic"));
    assert!(matches!(field(all[1], "posted_as_written"), Val::Bool(true)));
    assert!(matches!(field(all[1], "changed"), Val::Bool(false)));
    assert_eq!(string(all[2], "first_ai_text"), "First AI");
    assert_eq!(string(all[2], "last_ai_text"), "Second AI");
    assert_eq!(string(all[2], "user_or_posted_text"), "Actually posted");
    assert!(matches!(field(all[2], "changed"), Val::Bool(true)));
    assert!(matches!(field(all[2], "posted_as_written"), Val::Bool(false)));
    assert_eq!(string(all[2], "note"), "Use everyday words");
    assert_eq!(string(all[2], "why"), "Reason.");
    assert!(nested(all[2], "reply_reasons").contains("Too formal"));
    assert!(!data.body.contains("Source only") && !data.body.contains("Set aside only"));
    let aside = detail(c);
    let aside = objects(tool_data(&aside), "versions");
    assert_eq!(string(aside[0], "text"), "Set aside only");
    assert!(matches!(field(aside[0], "set_aside"), Val::Bool(true)));

    let first = edit(r#"{"limit":1,"kind":"reply"}"#);
    let cursor = string(tool_data(&first), "before");
    let second = edit(&format!(r#"{{"kind":"reply","before":"{cursor}","limit":1}}"#));
    let data = tool_data(&second);
    assert_eq!(string(objects(data, "edits")[0], "id"), b);
    let cursor = string(data, "before");
    let last = edit(&format!(r#"{{"before":"{cursor}","limit":1}}"#));
    assert_eq!(string(objects(tool_data(&last), "edits")[0], "id"), a);
    assert!(matches!(field(tool_data(&last), "before"), Val::Null));
    let older = detail(a);
    let cursor = string(tool_data(&older), "before");
    let older = edit(&format!(r#"{{"kind":"reply","id":"{a}","before":"{cursor}"}}"#));
    assert_eq!(string(objects(tool_data(&older), "versions")[0], "text"), "First AI");
    let visible = edit(r#"{"platform":"x","include_learned":false}"#);
    assert_eq!(string(objects(tool_data(&visible), "edits")[0], "id"), c);
    let future = edit(r#"{"since":"2099-01-01"}"#);
    assert_eq!(nested(tool_data(&future), "edits"), "[]");
    assert!(tool_error(&edit(r#"{"before":"nonsense"}"#)).contains("before cursor"));
    assert!(tool_error(&edit(r#"{"kind":"reply","id":"unseen","limit":4}"#)).contains("at most 3"));

    for (args, field) in [("{}".to_owned(), "edits"), (format!(r#"{{"id":"{a}","kind":"reply"}}"#), "versions")] {
        let foreign = app.call(&other, "list_edits", &args).ok(200);
        assert_eq!(nested(tool_data(&foreign), field), "[]");
    }
    app.doc("DELETE", &format!("targets/{a}"), &alice, "").ok(200);
    let gone = detail(a);
    assert_eq!(nested(tool_data(&gone), "versions"), "[]");
    db.sql("DO $$ BEGIN IF EXISTS (SELECT FROM wording_versions WHERE doc_id = '2026-03-16-x-01') THEN RAISE EXCEPTION 'history survived deletion'; END IF; END $$");
}

#[test]
fn serial_wording_versions_capture_post_drafts_and_receipts() {
    let db = Scratch::new();
    let app = App::start(&db);
    let alice = db.account(1);
    let (_, token, _) = connect_agent(&app, &alice, "Writer");
    let call = |name: &str, args: &str| app.call(&token, name, args).ok(200);
    let save = call("save_draft", r#"{"platform":"x","text":"The first AI post."}"#);
    let saved = nested(tool_data(&save), "draft");
    let id = string(saved, "id");
    let path = format!("drafts/{id}");
    let seen = string(saved, "updated");
    let redraft = call("save_draft", &format!(r#"{{"id":"{id}","seen":"{seen}","text":"The second AI post."}}"#));
    assert!(!matches!(field(tool_data(&redraft), "draft"), Val::Null));
    app.doc("PATCH", &path, &alice, r#"{"text":"I changed it.","edited":true,"was":null}"#).ok(200);
    app.doc("PATCH", &path, &alice, r#"{"text":"I rewrote it!","edited":true,"was":null}"#).ok(200);
    app.doc("PATCH", &path, &alice, r#"{"text":"I rewrote it.","edited":true,"was":{"text":"I rewrote it!","kind":"proof","by":"AI","at":"2026-12-26T12:00:00Z"}}"#).ok(200);
    app.doc("PATCH", &path, &alice, r#"{"text":"I rewrote it again.","edited":true,"was":null}"#).ok(200);
    app.doc("PATCH", &path, &alice, &format!(r#"{{"status":"posted","post":"d-{id}","was":null}}"#)).ok(200);
    app.doc(
        "PUT",
        &format!("posts/d-{id}"),
        &alice,
        &format!(
            r#"{{"plat":"x","date":"2026-12-26","kind":"post","draft":"{id}","text":"This is what was published."}}"#
        ),
    )
    .ok(200);
    let data = call("list_edits", r#"{"kind":"post"}"#);
    let edits = objects(tool_data(&data), "edits");
    assert_eq!(edits.len(), 1);
    assert_eq!(string(edits[0], "first_ai_text"), "The first AI post.");
    assert_eq!(string(edits[0], "last_ai_text"), "The second AI post.");
    assert_eq!(string(edits[0], "proofread_before_text"), "I rewrote it!");
    assert_eq!(string(edits[0], "proofread_after_text"), "I rewrote it.");
    assert_eq!(string(edits[0], "user_or_posted_text"), "This is what was published.");
    assert!(matches!(field(edits[0], "changed"), Val::Bool(true)));
    let detail = call("list_edits", &format!(r#"{{"kind":"post","id":"{id}"}}"#));
    let recent = objects(tool_data(&detail), "versions");
    assert_eq!(string(recent[0], "text"), "This is what was published.");
    assert!(matches!(field(recent[0], "posted"), Val::Bool(true)));
    assert_eq!(string(recent[2], "who"), "proofread");
    assert_eq!(string(recent[2], "before_proof"), "I rewrote it!");
    let before = string(tool_data(&detail), "before");
    let detail = call("list_edits", &format!(r#"{{"kind":"post","id":"{id}","before":"{before}"}}"#));
    let older = objects(tool_data(&detail), "versions");
    assert_eq!(
        older.iter().map(|row| string(row, "text")).collect::<Vec<_>>(),
        ["I rewrote it!", "The second AI post.", "The first AI post."]
    );
    let sync = app.sync(&alice, 0);
    assert!(!sync.body.contains("The first AI post.") && !sync.body.contains("wording_versions"));

    let unchanged = call("save_draft", r#"{"platform":"x","text":"Making a post about gardens and wetlands."}"#);
    let unchanged = string(nested(tool_data(&unchanged), "draft"), "id");
    let marked = call("mark_posted", &format!(r#"{{"id":"{unchanged}"}}"#));
    assert_eq!(string(tool_data(&marked), "draft"), unchanged);
    let list = call("list_edits", r#"{"kind":"post","limit":1}"#);
    let row = objects(tool_data(&list), "edits")[0];
    assert_eq!(string(row, "user_or_posted_text"), "Making a post about gardens and wetlands.");
    assert!(matches!(field(row, "posted_as_written"), Val::Bool(true)));
}

#[test]
fn serial_wording_versions_backfill_and_bound_history() {
    let db = Scratch::new();
    let url = db.url.clone();
    mote_pg::test::run(async move |_| {
        let mut pg = Pg::connect(&url).await?;
        assert_eq!(mote_pg::migrate(&mut pg, SCHEMA_FIVE).await?, 5);
        Ok(())
    });
    let alice = db.account(1);
    db.sql(r#"INSERT INTO docs (owner,kind,id,body,rev) VALUES
        (1,'targets','old-reply','{"plat":"x","day":"2026-01-08","status":"done","draft":"Old AI","by":"Scout","reply":"Old posted","mine":"Old aside"}',1),
        (1,'drafts','unknown','{"plat":"linkedin","status":"draft","text":"Old manual edit","by":"Writer","edited":true,"was":null,"updated":"2026-01-04T00:00:00Z"}',1),
        (1,'drafts','known','{"plat":"linkedin","status":"draft","text":"Old known AI","by":"Writer","edited":false,"updated":"2026-01-05T00:00:00Z"}',1)"#);
    let app = App::start(&db);
    let (_, token, _) = connect_agent(&app, &alice, "Scout");
    let edit = |args: &str| app.call(&token, "list_edits", args).ok(200);
    let response = edit(r#"{"kind":"post","platform":"linkedin"}"#);
    let rows = objects(tool_data(&response), "edits");
    assert_eq!(string(rows[0], "first_ai_text"), "Old known AI");
    assert!(matches!(field(rows[1], "first_ai_text"), Val::Null));
    assert_eq!(string(rows[1], "user_or_posted_text"), "Old manual edit");
    let response = edit(r#"{"kind":"reply","since":"2026-01-08"}"#);
    let rows = objects(tool_data(&response), "edits");
    assert_eq!(string(rows[0], "first_ai_text"), "Old AI");
    assert_eq!(string(rows[0], "user_or_posted_text"), "Old posted");
    let history = edit(r#"{"kind":"reply","id":"old-reply"}"#);
    assert!(history.body.contains("Old aside"));

    let import = r#"{"docs":[{"path":"targets/imported-edits","body":{"plat":"x","day":"2026-01-09","status":"todo","draft":"First preserved","by":"Scout","mine":[],"reply":null}}]}"#;
    assert_eq!(app.send("POST", "/api/import", &alice, import).ok(200).body, r#"{"added":1,"kept":0}"#);
    assert_eq!(app.send("POST", "/api/import", &alice, import).ok(200).body, r#"{"added":0,"kept":1}"#);
    let imported = edit(r#"{"kind":"reply","id":"imported-edits"}"#);
    assert_eq!(objects(tool_data(&imported), "versions").len(), 1);
    app.doc("PATCH", "targets/imported-edits", &alice, r#"{"status":"done"}"#).ok(200);
    app.doc("PATCH", "targets/imported-edits", &alice, r#"{"status":"todo"}"#).ok(200);
    db.sql("DO $$ BEGIN FOR i IN 1..70 LOOP UPDATE docs SET body = jsonb_set(body, '{draft}', to_jsonb(i::text || repeat('y',1400))) WHERE owner=1 AND kind='targets' AND id='imported-edits'; END LOOP; END $$");
    db.sql("DO $$ BEGIN IF (SELECT count(*) FROM wording_versions WHERE doc_id='imported-edits') <> 65 OR NOT EXISTS (SELECT FROM wording_versions WHERE doc_id='imported-edits' AND posted AND words='First preserved') THEN RAISE EXCEPTION 'history did not keep its bounds and originals'; END IF; END $$");
    let bounded = edit(r#"{"kind":"reply","limit":1}"#);
    let rows = objects(tool_data(&bounded), "edits");
    assert_eq!(string(rows[0], "first_ai_text"), "First preserved");
    assert_eq!(string(rows[0], "last_ai_text").len(), 1000);
    assert!(matches!(field(rows[0], "truncated"), Val::Bool(true)));
    let detail = edit(r#"{"kind":"reply","id":"imported-edits","limit":1}"#);
    assert_eq!(string(objects(tool_data(&detail), "versions")[0], "text").len(), 1402);
    db.sql("DELETE FROM users WHERE id=1; DO $$ BEGIN IF EXISTS (SELECT FROM wording_versions WHERE owner=1) THEN RAISE EXCEPTION 'history survived account deletion'; END IF; END $$");
}

const SCHEMA_FIVE: &[(i64, &str)] = &[
    (1, include_str!("../migrations/0001_init.sql")),
    (2, include_str!("../migrations/0002_engager.sql")),
    (3, include_str!("../migrations/0003_sessions.sql")),
    (4, include_str!("../migrations/0004_file_cleanup.sql")),
    (5, include_str!("../migrations/0005_oauth.sql")),
];

#[test]
fn oauth_migration_matches_the_pinned_engine() {
    assert_eq!(include_str!("../migrations/0005_oauth.sql"), mote_auth::oauth::SCHEMA);
}

#[test]
fn groq_migration_preserves_existing_keys_and_keeps_the_provider_constraint() {
    let db = Scratch::new();
    let url = db.url.clone();
    mote_pg::test::run(async move |_| {
        let mut pg = Pg::connect(&url).await?;
        let schema_seven = [
            SCHEMA_FIVE,
            &[
                (6, include_str!("../migrations/0006_wording_versions.sql")),
                (7, include_str!("../migrations/0007_proofread.sql")),
            ],
        ]
        .concat();
        assert_eq!(mote_pg::migrate(&mut pg, &schema_seven).await?, 7);
        pg.batch("INSERT INTO users (subject, email, name) VALUES ('fixture', 'person@example.test', 'Fixture')")
            .await?;
        pg.batch("INSERT INTO ai_keys VALUES (1, 'anthropic', 'chat', decode('0102', 'hex'), '0001')").await?;
        assert!(pg.batch("UPDATE ai_keys SET provider = 'groq' WHERE owner = 1").await.is_err());
        Ok(())
    });
    let _app = App::start(&db);
    db.sql("DO $$ BEGIN IF NOT EXISTS (SELECT FROM ai_keys WHERE owner=1 AND provider='anthropic' AND model='chat' AND sealed=decode('0102', 'hex') AND hint='0001') THEN RAISE EXCEPTION 'stored key changed'; END IF; END $$");
    db.sql("UPDATE ai_keys SET provider='groq', model='openai/gpt-oss-20b' WHERE owner=1; DO $$ BEGIN UPDATE ai_keys SET provider='unknown' WHERE owner=1; RAISE EXCEPTION 'unknown provider accepted'; EXCEPTION WHEN check_violation THEN NULL; END $$");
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

#[test]
fn serial_proofread_conflicts_replays_and_excludes_ai_corrections_from_feedback() {
    let db = Scratch::new();
    let app = App::start(&db);
    let tab = App::start(&db);
    let (alice, bob) = (db.account(1), db.account(2));
    let (_, token, _) = connect_agent(&app, &alice, "Scout");
    let (_, other, _) = connect_agent(&app, &bob, "Other");
    let path = "targets/proof";
    app.doc(
        "PUT",
        path,
        &alice,
        r#"{"plat":"x","day":"2026-03-16","status":"todo","by":"Scout","draft":"Earlier wording."}"#,
    )
    .ok(200);
    let fixed = r#"{"at":5,"was":"realy","now":"really","kind":"spelling","why":"Missing letter"}"#;
    let proof = |at: u8| format!(r#"{{"fixes":[{fixed}],"kept":[],"at":"2026-03-16T00:00:00.00{at}Z"}}"#);
    let patch = |base: &str, body: &str, at: u8| {
        format!(r#"{{"reply":{},"proof":{},"proof_base":{}}}"#, quoted(body), proof(at), quoted(base))
    };
    let call = |tool: &str, args: &str| app.call(&token, tool, args).ok(200);
    let fresh = "🌿 I realy like this.";
    let polished = "🌿 I really like this.";
    let change = call("update_target", &format!(r#"{{"id":"proof","reply":{}}}"#, quoted(fresh)));
    assert_eq!(string(tool_data(&change), "updated"), "proof");
    let before = number(&app.sync(&alice, 0).body, "rev");
    assert_eq!(
        tab.doc("PATCH", path, &alice, &patch("Earlier wording.", polished, 1)).ok(409).body,
        r#"{"error":"proof_conflict"}"#
    );
    assert_eq!(number(&app.sync(&alice, 0).body, "rev"), before);
    app.doc("PATCH", path, &bob, &patch(fresh, polished, 1)).ok(404);
    assert_eq!(
        tab.doc("PATCH", path, &alice, &patch("🌿 I realy like this. ", polished, 1)).ok(409).body,
        r#"{"error":"proof_conflict"}"#
    );
    let good = patch(fresh, polished, 1);
    let saved = app.doc("PATCH", path, &alice, &good).ok(200);
    assert_eq!(number(&saved.body, "rev"), before + 1);
    assert_eq!(tab.doc("PATCH", path, &alice, &good).ok(200).body, saved.body);
    assert_eq!(number(&app.sync(&alice, 0).body, "rev"), before + 1);
    tab.doc("PATCH", path, &alice, &patch(fresh, "🌿 I really like it.", 2)).ok(409);
    tab.doc("PATCH", path, &alice, &patch(polished, "🌿 I really like it.", 0)).ok(400);
    let sync = app.sync(&alice, 0);
    assert!(sync.body.contains(polished) && sync.body.contains("proof") && !sync.body.contains("proof_base"));
    assert!(!app.sync(&bob, 0).body.contains(polished));
    let get = || call("get_target", r#"{"id":"proof"}"#);
    assert!(matches!(field(nested(tool_data(&get()), "target"), "edited_by_user"), Val::Bool(false)));
    assert_eq!(nested(tool_data(&call("list_targets", r#"{"status":"feedback"}"#)), "targets"), "[]");
    let guide = call("get_guide", r#"{"skill":"find-engagement"}"#);
    assert!(!guide.body.contains(polished));
    let hist = || call("list_edits", r#"{"kind":"reply","id":"proof"}"#);
    let detail = hist();
    let rows = objects(tool_data(&detail), "versions");
    assert_eq!(rows.len(), 3);
    assert_eq!(string(rows[0], "who"), "proofread");
    assert_eq!(string(rows[0], "before_proof"), fresh);
    let summary = call("list_edits", r#"{"kind":"reply"}"#);
    let row = objects(tool_data(&summary), "edits")[0];
    assert_eq!(string(row, "proofread_before_text"), fresh);
    assert_eq!(string(row, "proofread_after_text"), polished);
    assert_eq!(string(row, "final_text"), polished);
    assert!(matches!(field(row, "changed"), Val::Bool(false)));
    assert!(matches!(field(row, "user_text"), Val::Null));
    let unseen = app.call(&other, "list_edits", r#"{"kind":"reply","id":"proof"}"#).ok(200);
    assert_eq!(nested(tool_data(&unseen), "versions"), "[]");

    let typed = "🌿 I really like this. My point.";
    let save_typing = |text| format!(r#"{{"reply":{},"proof":{}}}"#, quoted(text), proof(1));
    app.doc("PATCH", path, &alice, &save_typing("🌿 I really like this. My")).ok(200);
    app.doc("PATCH", path, &alice, &save_typing(typed)).ok(200);
    assert!(matches!(field(nested(tool_data(&get()), "target"), "edited_by_user"), Val::Bool(true)));
    assert!(nested(tool_data(&call("list_targets", r#"{"status":"feedback"}"#)), "targets").contains("proof"));
    let target = get();
    let target = nested(tool_data(&target), "target");
    assert_eq!(string(target, "reply"), typed);
    assert_eq!(string(target, "user_text"), "🌿 I realy like this. My point.");
    let list = call("list_targets", r#"{"status":"feedback"}"#);
    assert_eq!(string(objects(tool_data(&list), "targets")[0], "user_text"), "🌿 I realy like this. My point.");
    let guide = call("get_guide", r#"{"skill":"find-engagement"}"#);
    assert!(guide.body.contains("🌿 I realy like this. My point.") && !guide.body.contains(typed));
    let summary = call("list_edits", r#"{"kind":"reply"}"#);
    let row = objects(tool_data(&summary), "edits")[0];
    assert_eq!(string(row, "user_text"), "🌿 I realy like this. My point.");
    assert!(matches!(field(row, "changed"), Val::Bool(true)));
    let undo = r#"{"reply":"🌿 I realy like this. My point.","proof_base":"🌿 I really like this. My point.","proof":{"fixes":[],"kept":[["realy","really"]],"at":"2026-03-16T00:00:00.002Z"}}"#;
    tab.doc("PATCH", path, &alice, undo).ok(200);
    app.doc("PATCH", path, &alice, r#"{"reply":"I wrote a final line.","proof":null}"#).ok(200);
    let detail = hist();
    let rows = objects(tool_data(&detail), "versions");
    assert_eq!(rows.iter().map(|r| string(r, "who")).collect::<Vec<_>>(), ["me", "proofread", "me"]);
    assert_eq!(string(rows[1], "before_proof"), typed);
    assert_eq!(string(rows[2], "text"), typed);
    let refused = call("update_target", r#"{"id":"proof","reply":"Agent redraft"}"#);
    assert!(tool_error(&refused).contains("The user edited the reply"));
}

#[test]
fn serial_proofread_replaces_metadata_validates_limits_and_clears_on_agent_change() {
    let db = Scratch::new();
    let app = App::start(&db);
    let alice = db.account(1);
    let (_, token, _) = connect_agent(&app, &alice, "Writer");
    let call = |tool: &str, args: &str| app.call(&token, tool, args).ok(200);
    let saved = call("save_draft", r#"{"platform":"x","text":"I realy write here."}"#);
    let draft = nested(tool_data(&saved), "draft");
    let id = string(draft, "id");
    let path = format!("drafts/{id}");
    let correction = r#"{"text":"I really write here.","updated":"2026-12-26T00:00:00.001Z","proof_base":"I realy write here.","proof":{"fixes":[{"at":2,"was":"realy","now":"really","kind":"spelling","why":"Missing letter"}],"kept":[["word","change"]],"at":"2026-12-26T00:00:00.001Z"}}"#;
    app.doc("PATCH", &path, &alice, correction).ok(200);
    let fix = r#"{"at":2,"was":"realy","now":"really","kind":"spelling","why":""}"#;
    for invalid in [
        r#"{"proof":{"fixes":[]}}"#.to_owned(),
        r#"{"proof":{"fixes":[],"kept":[],"at":"invented"}}"#.to_owned(),
        r#"{"proof":{"fixes":[{"at":-1,"was":"a","now":"b","kind":"spelling","why":""}],"kept":[],"at":"2026-12-26T00:00:00.001Z"}}"#.to_owned(),
        r#"{"proof":{"fixes":[{"at":2,"was":"a","now":"b","kind":"other","why":""}],"kept":[],"at":"2026-12-26T00:00:00.001Z"}}"#.to_owned(),
        format!(r#"{{"proof":{{"fixes":[],"kept":[[{},"word"]],"at":"2026-12-26T00:00:00.001Z"}}}}"#, quoted(&"a".repeat(2001))),
        format!(r#"{{"proof":{{"fixes":[],"kept":[{}],"at":"2026-12-26T00:00:00.001Z"}}}}"#, vec![r#"["a","b"]"#; 201].join(",")),
        format!(r#"{{"proof":{{"fixes":[{}],"kept":[],"at":"2026-12-26T00:00:00.001Z"}}}}"#, vec![r#"{"at":2,"was":"a","now":"b","kind":"grammar","why":""}"#; 201].join(",")),
        format!(r#"{{"proof":{{"fixes":[{fix},{fix}],"kept":[],"at":"2026-12-26T00:00:00.002Z"}}}}"#),
        format!(r#"{{"proof":{{"fixes":[{fix}],"kept":[],"at":"2026-12-26T00:00:00.002Z"}}}}"#).replace(r#""at":2"#, r#""at":90"#),
    ] {
        let strict = format!(r#"{{"proof_base":"I really write here.","text":"I really write here.",{}"#, &invalid[1..])
            .replace(".001Z", ".002Z");
        app.doc("PATCH", &path, &alice, &strict).ok(400);
    }
    let undo = r#"{"text":"I realy write here.","updated":"2026-12-26T00:00:00.002Z","proof_base":"I really write here.","proof":{"fixes":[],"kept":[["realy","really"]],"at":"2026-12-26T00:00:00.002Z"}}"#;
    app.doc("PATCH", &path, &alice, undo).ok(200);
    let sync = app.sync(&alice, 0);
    assert!(
        !sync.body.contains("Missing letter") && !sync.body.contains("change") && !sync.body.contains("proof_base")
    );
    let put_back = correction.replace(".001Z", ".003Z");
    app.doc("PATCH", &path, &alice, &put_back).ok(200);
    let history = call("list_edits", &format!(r#"{{"kind":"post","id":"{id}"}}"#));
    let history = objects(tool_data(&history), "versions");
    assert_eq!(history.iter().map(|r| string(r, "who")).collect::<Vec<_>>(), ["proofread", "proofread", "proofread"]);
    assert_eq!(string(history[0], "before_proof"), "I realy write here.");
    assert_eq!(string(history[0], "text"), "I really write here.");
    let redraft =
        call("save_draft", &format!(r#"{{"id":"{id}","seen":"2026-12-26T00:00:00.003Z","text":"A new take."}}"#));
    assert_eq!(string(nested(tool_data(&redraft), "draft"), "text"), "A new take.");
    let sync = app.sync(&alice, 0);
    assert!(sync.body.contains(r#""proof": null"#));
    assert!(!synced_document(&sync, "drafts", &id).contains(r#""mine""#));
    let hist = call("list_edits", &format!(r#"{{"kind":"post","id":"{id}"}}"#));
    let rows = objects(tool_data(&hist), "versions");
    assert_eq!(rows.iter().map(|r| string(r, "who")).collect::<Vec<_>>(), ["ai", "proofread", "proofread"]);
    assert_eq!(string(rows[1], "before_proof"), "I realy write here.");
}

#[test]
fn serial_proofread_typing_keeps_words_when_marks_are_invalid() {
    let db = Scratch::new();
    let app = App::start(&db);
    let tab = App::start(&db);
    let alice = db.account(1);
    let (_, token, _) = connect_agent(&app, &alice, "Scout");
    let path = "targets/stale";
    app.doc(
        "PUT",
        path,
        &alice,
        r#"{"plat":"x","day":"2026-03-16","status":"todo","by":"Scout","draft":"🌿I realy agree."}"#,
    )
    .ok(200);
    let fix = r#"{"at":4,"was":"realy","now":"really","kind":"spelling","why":""}"#;
    let proof = |fixes: &str, at: u8| format!(r#"{{"fixes":[{fixes}],"kept":[],"at":"2026-03-16T00:00:00.{at:03}Z"}}"#);
    let chosen = "🌿I really agree.";
    let type_and_check = |proof: &str, case: &str| {
        let typed = if case == "shifted" { format!("Well, {chosen}") } else { format!("{chosen} My {case}.") };
        let patch = format!(r#"{{"reply":{},"note":{},"proof":{proof}}}"#, quoted(&typed), quoted(case));
        let saved = app.doc("PATCH", path, &alice, &patch).ok(200);
        let sync = tab.sync(&alice, number(&saved.body, "rev") - 1);
        let doc = synced_target(&sync, "stale");
        assert_eq!(string(doc, "reply"), typed, "{case}");
        assert_eq!(string(doc, "note"), case);
        assert!(matches!(field(doc, "proof"), Val::Null), "{case}");
        let history = app.call(&token, "list_edits", r#"{"kind":"reply","id":"stale"}"#).ok(200);
        let latest = objects(tool_data(&history), "versions")[0];
        assert_eq!(string(latest, "who"), "me", "{case}");
        assert_eq!(string(latest, "text"), typed, "{case}");
        typed
    };
    let first = format!(r#"{{"reply":{},"proof":{},"proof_base":"🌿I realy agree."}}"#, quoted(chosen), proof(fix, 0));
    app.doc("PATCH", path, &alice, &first).ok(200);
    let mut base = chosen.to_owned();
    for (i, (marks, case)) in [
        (fix.to_owned(), "old tab"),
        (fix.to_owned(), "shifted"),
        (fix.replace(r#""at":4"#, r#""at":90"#), "outside"),
        (fix.replace(r#""at":4"#, r#""at":1"#), "surrogate"),
        (fix.replace(r#""now":"really""#, r#""now":"wrong""#), "mismatch"),
        (format!("{fix},{fix}"), "overlap"),
        (vec![fix; 201].join(","), "too many"),
        (fix.replace(r#""at":4"#, r#""at":9000000000000000"#), "huge offset"),
        (String::new(), "malformed"),
        (String::new(), "overlong"),
        (String::new(), "unrepresentable"),
    ]
    .into_iter()
    .enumerate()
    {
        let at = i as u8 + 1;
        let more = r#"{"at":16,"was":".","now":"!","kind":"punctuation","why":""}"#;
        let (fixed_words, marks_b) =
            if case == "old tab" { ("🌿I really agree!", format!("{fix},{more}")) } else { (chosen, fix.to_owned()) };
        let correction = format!(
            r#"{{"reply":{},"proof":{},"proof_base":{}}}"#,
            quoted(fixed_words),
            proof(&marks_b, at),
            quoted(&base)
        );
        tab.doc("PATCH", path, &alice, &correction).ok(200);
        let sent = match case {
            "old tab" => proof(&marks, 0),
            "malformed" => "[false]".to_owned(),
            "unrepresentable" => proof(&fix.replace(r#""why":"""#, r#""why":"\u0000""#), at),
            "overlong" => proof(&fix.replace(r#""why":"""#, &format!(r#""why":{}"#, quoted(&"a".repeat(270_000)))), at),
            _ => proof(&marks, at),
        };
        base = type_and_check(&sent, case);
    }
}

#[test]
fn serial_proofread_import_and_agent_writes_keep_wording_with_old_marks() {
    let db = Scratch::new();
    let app = App::start(&db);
    let alice = db.account(1);
    let (_, token, _) = connect_agent(&app, &alice, "Scout");
    let fix = r#"{"fixes":[{"at":2,"was":"realy","now":"really","kind":"spelling","why":""}],"kept":[],"at":"2026-03-16T00:00:00.001Z"}"#;
    let import = format!(
        r#"{{"docs":[
        {{"path":"targets/bad-mark","body":{{"plat":"x","day":"2026-03-16","status":"todo","draft":"I disagree.","reply":"I wrote this.","proof":{fix}}}}},
        {{"path":"targets/bad-shape","body":{{"plat":"x","day":"2026-03-16","status":"todo","draft":"I disagree.","reply":"I rewrote this.","proof":{{"at":42}}}}}},
        {{"path":"targets/old-page","body":{{"plat":"x","day":"2026-03-16","status":"todo","draft":"I realy agree."}}}}
    ]}}"#
    );
    assert_eq!(number(&app.send("POST", "/api/import", &alice, &import).ok(200).body, "added"), 3);
    let sync = app.sync(&alice, 0);
    for (id, reply) in [("bad-mark", "I wrote this."), ("bad-shape", "I rewrote this.")] {
        let doc = synced_target(&sync, id);
        assert!(matches!(field(doc, "proof"), Val::Null));
        assert_eq!(string(doc, "reply"), reply);
        let history = app.call(&token, "list_edits", &format!(r#"{{"kind":"reply","id":"{id}"}}"#)).ok(200);
        let latest = objects(tool_data(&history), "versions")[0];
        assert_eq!(string(latest, "who"), "me");
        assert_eq!(string(latest, "text"), reply);
    }
    let path = "targets/old-page";
    let proof = format!(r#"{{"reply":"I really agree.","proof_base":"I realy agree.","proof":{fix}}}"#);
    app.doc("PATCH", path, &alice, &proof).ok(200);
    // The rollback page can keep old marks when it saves words without a proof field.
    app.doc("PATCH", path, &alice, r#"{"reply":"I changed my mind."}"#).ok(200);
    let changed = app.call(&token, "update_target", r#"{"id":"old-page","text":"The complete source."}"#).ok(200);
    assert_eq!(string(tool_data(&changed), "updated"), "old-page");
    let sync = app.sync(&alice, 0);
    let doc = synced_target(&sync, "old-page");
    assert_eq!(string(doc, "text"), "The complete source.");
    assert_eq!(string(doc, "reply"), "I changed my mind.");
}

#[test]
fn ai_http_errors_have_only_a_code() {
    let db = Scratch::new();
    let app = App::start(&db);
    let alice = db.account(1);
    for (method, path, body) in
        [("PUT", "/api/ai/key", r#"{"model":"example"}"#), ("POST", "/api/ai", r#"{"prompt":"fictional"}"#)]
    {
        assert_eq!(app.send(method, path, &alice, body).ok(409).body, r#"{"error":"no_key"}"#);
        assert_eq!(app.send(method, path, "", body).ok(401).body, r#"{"error":"sign_in"}"#);
    }
    assert_eq!(app.send("PUT", "/api/ai/key", &alice, "{}").ok(400).body, r#"{"error":"ai_key"}"#);
    assert_eq!(app.send("POST", "/api/ai", &alice, "{}").ok(400).body, r#"{"error":"prompt"}"#);
}

const TUS: &str = "tus-resumable: 1.0.0\r\n";

fn media_link(app: &App, token: &str, draft: &str, name: &str, size: usize) -> (String, String) {
    let answer = app
        .call(
            token,
            "add_media",
            &format!(r#"{{"draft":"{draft}","files":[{{"id":"local","name":{},"size":{size}}}]}}"#, quoted(name)),
        )
        .ok(200);
    let item = objects(tool_data(&answer), "uploads")[0];
    assert_eq!(string(item, "fileId"), "local");
    assert_eq!(string(item, "credentials"), "omit");
    let url = string(item, "url");
    (url.strip_prefix(PUBLIC).unwrap().to_owned(), string(item, "command"))
}

fn media_patch(app: &App, path: &str, offset: usize, body: &str) -> Answer {
    app.send(
        "PATCH",
        path,
        &format!("{TUS}content-type: application/offset+octet-stream\r\nupload-offset: {offset}\r\n"),
        body,
    )
}

fn media_offset(app: &App, path: &str) -> usize {
    app.send("HEAD", path, TUS, "").ok(200).header("upload-offset").parse().unwrap()
}

#[test]
fn serial_agent_media_upload_attaches_once_notifies_and_stays_removed() {
    let db = Scratch::new();
    let app = App::start(&db);
    let (owner, other) = (db.account(1), db.account(2));
    let (_, token, _) = connect_agent(&app, &owner, "Media Agent");
    let (_, other_token, _) = connect_agent(&app, &other, "Other");
    let original = r#"{"plat":"x","status":"draft","text":"An invented post","by":"Media Agent","edited":false,"was":{"text":"An earlier draft"}}"#;
    app.doc("PUT", "drafts/first", &owner, original).ok(200);
    let rev = number(&app.sync(&owner, 0).body, "rev");
    let data = "0000ftypisom123456789";
    let (path, command) = media_link(&app, &token, "first", "lé clip's.mov", data.len());
    assert!(command.contains("'lé clip'\\''s.mov'"));
    assert_eq!(number(&app.sync(&owner, 0).body, "rev"), rev);
    let bad = app
        .call(&other_token, "add_media", r#"{"draft":"first","files":[{"id":"f","name":"f.png","size":8}]}"#)
        .ok(200);
    assert!(tool_error(&bad).contains("no draft"));
    let bad =
        app.call(&token, "add_media", r#"{"draft":"first","files":[{"id":"f","name":"f.exe","size":8}]}"#).ok(200);
    assert!(tool_error(&bad).contains("mp4"));
    let mut invalid = app.connect();
    write!(invalid, "PUT {path}a HTTP/1.1\r\nhost: engager.example\r\nconnection: close\r\nexpect: 100-continue\r\ncontent-length: 99\r\n\r\n").unwrap();
    assert!(Answer::read(invalid).ok(403).body.contains("add_media"));
    let mut events = BufReader::new(app.open("GET", "/api/events", &owner, b""));
    let next_event = |events: &mut BufReader<TcpStream>| {
        loop {
            let mut line = String::new();
            assert_ne!(events.read_line(&mut line).unwrap(), 0);
            if let Some(rev) = line.strip_prefix("data: ") {
                break rev.trim().parse::<i64>().unwrap();
            }
        }
    };
    assert_eq!(next_event(&mut events), rev);
    let uploaded =
        app.send("PUT", &path, "content-type: text/plain\r\norigin: https://elsewhere.test\r\n", data).ok(200);
    let id = string(&uploaded.body, "id");
    let blob = format!("/_blob/{id}");
    assert_eq!(next_event(&mut events), rev + 1);
    assert_eq!(uploaded.headers("access-control-allow-origin").count(), 0);
    assert_eq!(string(&uploaded.body, "contentType"), "video/quicktime");
    assert_eq!(app.send("GET", &blob, &owner, "").ok(200).body, data);
    assert_eq!(app.send("GET", &blob, &format!("{owner}range: bytes=4-7\r\n"), "").ok(206).body, "ftyp");
    app.send("GET", &blob, &other, "").ok(404);
    let listed = app.call(&token, "list_drafts", "{}").ok(200);
    let draft = objects(tool_data(&listed), "drafts")[0];
    let media = objects(draft, "media")[0];
    assert_eq!(string(media, "id"), id);
    assert_eq!(string(media, "added_by"), "Media Agent");
    assert!(matches!(field(draft, "edited_by_user"), Val::Bool(false)));
    let synced = app.sync(&owner, rev);
    assert!(synced.body.contains("An earlier draft") && synced.body.contains(&id));
    assert_eq!(app.send("PUT", &path, "", "retry").ok(200).body, uploaded.body);
    let remove = format!(r#"{{"draft":"first","id":"{id}"}}"#);
    let removed = app.call(&token, "remove_media", &remove).ok(200);
    assert_eq!(string(tool_data(&removed), "removed"), id);
    assert_eq!(app.send("PUT", &path, "", data).ok(200).body, uploaded.body);
    app.send("GET", &blob, &owner, "").ok(404);
    assert_eq!(number(&app.sync(&owner, 0).body, "rev"), rev + 2);
}

#[test]
fn serial_tus_resumes_after_a_disconnect_and_restart_and_excludes_other_writers() {
    let db = Scratch::new();
    let app = App::start(&db);
    let owner = db.account(1);
    let (_, token, _) = connect_agent(&app, &owner, "Media Agent");
    app.doc("PUT", "drafts/movie", &owner, r#"{"plat":"x","status":"draft","text":"A movie"}"#).ok(200);
    let data = "0000ftypisom123456789";
    let (path, _) = media_link(&app, &token, "movie", "movie.mp4", data.len());
    assert_eq!(app.send("OPTIONS", "/upload", "", "").ok(204).header("tus-version"), "1.0.0");
    assert_eq!(media_offset(&app, &path), 0);
    assert_eq!(media_patch(&app, &path, 4, "bad").ok(409).header("upload-offset"), "0");
    assert_eq!(media_patch(&app, &path, 0, &data[..4]).ok(204).header("upload-offset"), "4");
    let mut socket = app.connect();
    write!(socket, "PATCH {path} HTTP/1.1\r\nhost: engager.example\r\nconnection: close\r\n{TUS}content-type: application/offset+octet-stream\r\nupload-offset: 4\r\ncontent-length: 8\r\n\r\n{}", &data[4..7]).unwrap();
    let start = Instant::now();
    while media_offset(&app, &path) != 7 {
        assert!(start.elapsed() < Duration::from_millis(400));
        std::thread::sleep(Duration::from_millis(2));
    }
    media_patch(&app, &path, 7, "x").ok(423);
    socket.shutdown(std::net::Shutdown::Write).unwrap();
    Answer::read(socket).ok(400);
    assert_eq!(media_offset(&app, &path), 7);
    drop(app);
    let app = App::start(&db);
    assert_eq!(media_offset(&app, &path), 7);
    media_patch(&app, &path, 7, &data[7..12]).ok(204);
    media_patch(&app, &path, 12, &data[12..]).ok(204);
    assert_eq!(media_offset(&app, &path), data.len());
    let replay = app.send("PUT", &path, "", data).ok(200);
    let blob = format!("/_blob/{}", string(&replay.body, "id"));
    let got = app.send("GET", &blob, &owner, "").ok(200);
    assert_eq!(got.header("content-type"), "video/mp4");
    assert_eq!(mote_pg::sha256(got.body.as_bytes()), mote_pg::sha256(data.as_bytes()));
}

#[test]
fn serial_media_limits_type_checks_inline_and_draft_conflicts() {
    let db = Scratch::new();
    let app = App::start(&db);
    let owner = db.account(1);
    let (_, token, _) = connect_agent(&app, &owner, "Media Agent");
    let draft = r#"{"plat":"x","status":"draft","text":"Test draft"}"#;
    for id in ["open", "deleted", "posted"] {
        app.doc("PUT", &format!("drafts/{id}"), &owner, draft).ok(200);
    }
    let bytes = "0000ftypisom";
    let (deleted, _) = media_link(&app, &token, "deleted", "clip.mp4", bytes.len());
    let (posted, _) = media_link(&app, &token, "posted", "clip.mp4", bytes.len());
    app.doc("DELETE", "drafts/deleted", &owner, "").ok(200);
    app.doc("PATCH", "drafts/posted", &owner, r#"{"status":"posted"}"#).ok(200);
    assert!(app.send("PUT", &deleted, "", bytes).ok(409).body.contains("deleted"));
    assert!(app.send("POST", &posted, "", bytes).ok(409).body.contains("no longer open"));
    assert_eq!(std::fs::read_dir(db.data.join("files")).unwrap().count(), 0);
    assert_eq!(std::fs::read_dir(db.data.join("uploads")).unwrap().count(), 0);
    let bad = app
        .call(&token, "add_media", r#"{"draft":"open","files":[{"id":"f","name":"f.png","size":1073741825}]}"#)
        .ok(200);
    assert!(!bad.body.contains("/upload?t="));
    let bad = app
        .call(
            &token,
            "add_media",
            r#"{"draft":"open","files":[{"id":"f","name":"f.png","size":8,"data":"AAAAAAAAAAA="}]}"#,
        )
        .ok(200);
    assert!(tool_error(&bad).contains("contents"));
    let inline = app
        .call(
            &token,
            "add_media",
            r#"{"draft":"open","files":[{"id":"f","name":"f.png","size":8,"data":"iVBORw0KGgo="}]}"#,
        )
        .ok(200);
    assert_eq!(objects(tool_data(&inline), "attached").len(), 1);
    let (bad_type, _) = media_link(&app, &token, "open", "clip.mp4", 12);
    app.send("PUT", &bad_type, "", "badbadbadbad").ok(415);
    let (mismatch, _) = media_link(&app, &token, "open", "clip.mp4", 20);
    app.send("PUT", &mismatch, "", bytes).ok(400);
    assert_eq!(media_offset(&app, &mismatch), 0);
    let (oversized, _) = media_link(&app, &token, "open", "clip.mp4", 1 << 30);
    let headers = format!("{TUS}content-type: application/offset+octet-stream\r\nupload-offset: 0\r\n");
    for framing in
        ["content-length: 99614721\r\nexpect: 100-continue\r\n\r\n", "transfer-encoding: chunked\r\n\r\n5f00001\r\n"]
    {
        let mut io = app.connect();
        write!(io, "PATCH {oversized} HTTP/1.1\r\nhost: engager.example\r\nconnection: close\r\n{headers}{framing}")
            .unwrap();
        io.shutdown(std::net::Shutdown::Write).unwrap();
        Answer::read(io).ok(413);
    }
    media_patch(&app, &oversized, 0, bytes).ok(204);
    db.sql("INSERT INTO files (id, owner, name, ctype, bytes) SELECT 'quota-' || n, 1, 'quota', 'video/mp4', 1073741824 FROM generate_series(1,9) n");
    // The unfinished transfer reserves its full declared size, including bytes still to come.
    let (reserved, _) = media_link(&app, &token, "open", "clip.mp4", bytes.len());
    media_patch(&app, &reserved, 0, bytes).ok(413);
}

#[test]
fn serial_agent_media_removal_respects_human_work_and_shared_references() {
    let db = Scratch::new();
    let app = App::start(&db);
    let owner = db.account(1);
    let (_, token, _) = connect_agent(&app, &owner, "Media Agent");
    let img = app
        .send("POST", "/api/files", &format!("{owner}content-type: image/png\r\nx-file-name: f.png\r\n"), "synthetic")
        .ok(200);
    let id = string(&img.body, "id");
    let blob = format!("/_blob/{id}");
    let media = format!(r#"[{{"id":"{id}","type":"image/png","name":"f.png"}}]"#);
    let body = format!(r#"{{"plat":"x","status":"draft","text":"Test","media":{media},"by":"Media Agent"}}"#);
    for id in ["a", "b"] {
        app.doc("PUT", &format!("drafts/{id}"), &owner, &body).ok(200);
    }
    app.doc("PUT", "posts/c", &owner, &format!(r#"{{"plat":"x","kind":"post","media":{media}}}"#)).ok(200);
    let bad = app.call(&token, "remove_media", &format!(r#"{{"draft":"a","id":"{id}"}}"#)).ok(200);
    assert!(tool_error(&bad).contains("asked"));
    let removed =
        app.call(&token, "remove_media", &format!(r#"{{"draft":"a","id":"{id}","user_asked":true}}"#)).ok(200);
    assert_eq!(string(tool_data(&removed), "removed"), id);
    let file_api = format!("/api/files/{id}");
    app.send("DELETE", &file_api, &owner, "").ok(200);
    app.send("GET", &blob, &owner, "").ok(200);
    let deleted = app.call(&token, "delete_draft", r#"{"id":"b","user_asked":true}"#).ok(200);
    assert_eq!(string(tool_data(&deleted), "deleted"), "b");
    app.send("GET", &blob, &owner, "").ok(200);
    app.doc("DELETE", "posts/c", &owner, "").ok(200);
    app.doc("PUT", "drafts/d", &owner, &body).ok(200);
    let deleted = app.call(&token, "delete_draft", r#"{"id":"d","user_asked":true}"#).ok(200);
    assert_eq!(string(tool_data(&deleted), "deleted"), "d");
    app.send("GET", &blob, &owner, "").ok(404);
    assert!(!db.data.join("files").join(id).exists());
}

#[test]
fn serial_media_command_runs_with_a_quoted_unicode_name() {
    let db = Scratch::new();
    let app = App::start(&db);
    let owner = db.account(1);
    let (_, token, _) = connect_agent(&app, &owner, "Media Agent");
    app.doc("PUT", "drafts/clip", &owner, r#"{"plat":"x","status":"draft","text":"A test clip"}"#).ok(200);
    let name = "lé clip's.mp4";
    let size = 70 << 20;
    let mut file = std::fs::File::create(db.data.join(name)).unwrap();
    file.write_all(b"0000ftypisom").unwrap();
    file.set_len(size as u64).unwrap();
    drop(file);
    let (path, command) = media_link(&app, &token, "clip", name, size);
    // Seed a non-aligned offset so the command must recover an interrupted part.
    media_patch(&app, &path, 0, "0000ftypisom").ok(204);
    let command = command.replace(PUBLIC, &format!("http://{}", app.address));
    for _ in 0..2 {
        let output = Command::new("sh").arg("-c").arg(&command).current_dir(&db.data).output().unwrap();
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    }
    assert_eq!(media_offset(&app, &path), size);
    let answer = app.send("PUT", &path, "", "").ok(200);
    let final_file = db.data.join("files").join(string(&answer.body, "id"));
    let sha = |file: &std::path::Path| Command::new("sha256sum").arg(file).output().unwrap().stdout[..64].to_vec();
    assert_eq!(sha(&final_file), sha(&db.data.join(name)));
}

#[test]
fn large_file_constraint_accepts_exactly_one_gibibyte() {
    let db = Scratch::new();
    let _app = App::start(&db);
    db.account(1);
    db.sql(
        "INSERT INTO files (id, owner, name, ctype, bytes) VALUES ('exact', 1, 'test.mp4', 'video/mp4', 1073741824)",
    );
    db.sql("DO $$ BEGIN UPDATE files SET bytes = 1073741825 WHERE id = 'exact'; RAISE EXCEPTION 'a file larger than 1 GiB was accepted'; EXCEPTION WHEN check_violation THEN NULL; END $$");
}

#[test]
fn serial_media_token_expiry_and_owner_are_enforced() {
    let db = Scratch::new();
    let app = App::start(&db);
    let owner = db.account(1);
    db.account(2);
    app.doc("PUT", "drafts/first", &owner, r#"{"plat":"x","status":"draft","text":"Test draft"}"#).ok(200);
    let data = "0000ftypisom";
    let sign = |owner: i64, expires: u64| {
        let payload = format!(
            r#"{{"v":1,"id":"00000000000000000000000000000001","owner":{owner},"draft":"first","expires":{expires},"size":12,"type":"video/mp4","name":"t.mp4","by":"Test Client"}}"#
        );
        let encoded = b64(payload.as_bytes());
        let key = mote::hash::hmac_sha256(&[0; 32], b"engager/media-upload/v1");
        let mac = b64(&mote::hash::hmac_sha256(&key, encoded.as_bytes()));
        format!("/upload?t={encoded}.{mac}")
    };
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_secs();
    assert!(app.send("PUT", &sign(1, now - 1), "", data).ok(403).body.contains("add_media"));
    app.send("PUT", &sign(2, now + 60), &owner, data).ok(409);
    let state = app.sync(&owner, 0).body;
    assert!(!state.contains("t.mp4"));
    assert_eq!(std::fs::read_dir(db.data.join("files")).unwrap().count(), 0);
}

#[test]
fn serial_cleanup_reclaims_an_expired_partial_upload() {
    let db = Scratch::new();
    let app = App::start(&db);
    let owner = db.account(1);
    let (_, token, _) = connect_agent(&app, &owner, "Media Agent");
    app.doc("PUT", "drafts/clip", &owner, r#"{"plat":"x","status":"draft","text":"Test"}"#).ok(200);
    let (path, _) = media_link(&app, &token, "clip", "clip.mp4", 20);
    media_patch(&app, &path, 0, "0000ftyp").ok(204);
    assert_eq!(std::fs::read_dir(db.data.join("uploads")).unwrap().count(), 1);
    drop(app);
    db.sql("UPDATE file_cleanup SET after = now() - interval '1 second' WHERE id LIKE 'partial:%'");
    let app = App::start(&db);
    let start = Instant::now();
    while media_offset(&app, &path) != 0 {
        assert!(start.elapsed() < Duration::from_millis(500));
        std::thread::sleep(Duration::from_millis(2));
    }
    assert_eq!(std::fs::read_dir(db.data.join("uploads")).unwrap().count(), 0);
}

#[test]
fn serial_media_checks_the_prefix_and_rechecks_closed_drafts() {
    let db = Scratch::new();
    let app = App::start(&db);
    let owner = db.account(1);
    let (_, token, _) = connect_agent(&app, &owner, "Media Agent");
    let draft = r#"{"plat":"x","status":"draft","text":"Test draft"}"#;
    app.doc("PUT", "drafts/first", &owner, draft).ok(200);
    let (path, _) = media_link(&app, &token, "first", "clip.mp4", 1024);
    media_patch(&app, &path, 0, &"x".repeat(511)).ok(204);
    let mismatch = media_patch(&app, &path, 511, "x").ok(415);
    assert!(mismatch.body.contains("contents do not match"));
    assert_eq!(media_offset(&app, &path), 0);
    assert_eq!(std::fs::read_dir(db.data.join("uploads")).unwrap().count(), 0);

    let (path, _) = media_link(&app, &token, "first", "clip.mp4", 1024);
    media_patch(&app, &path, 0, "0000ftypisom").ok(204);
    // Exercise the status the other branch will allow without changing this branch's migrations.
    db.sql("ALTER TABLE docs DROP CONSTRAINT docs_draft_status; UPDATE docs SET body = jsonb_set(body, '{status}', '\"dropped\"') WHERE kind = 'drafts' AND id = 'first'");
    let closed = media_patch(&app, &path, 12, "x").ok(409);
    assert_eq!(string(&closed.body, "error"), "draft_closed");
    assert!(closed.body.contains("no longer open"));
    assert_eq!(std::fs::read_dir(db.data.join("uploads")).unwrap().count(), 0);
}

#[test]
fn serial_media_command_stops_immediately_on_a_permanent_refusal() {
    use std::os::unix::fs::PermissionsExt;

    let db = Scratch::new();
    let app = App::start(&db);
    let owner = db.account(1);
    let (_, token, _) = connect_agent(&app, &owner, "Media Agent");
    let base = format!("http://{}", app.address);
    let cwd = db.data.canonicalize().unwrap();
    let bin = cwd.join("command-bin");
    std::fs::create_dir(&bin).unwrap();
    let curl = bin.join("curl");
    std::fs::write(
        &curl,
        r#"#!/bin/sh
method=HEAD
for arg in "$@"; do [ "$arg" != PATCH ] || method=PATCH; done
status=$("$MEDIA_TEST_CURL" "$@")
result=$?
# Keep a count of the requests without logging signed URLs.
printf '%s %s\n' "$method" "$status" >> results
if [ "$method" = PATCH ] && [ "$status" = 204 ] && [ -n "$MEDIA_TEST_DELETE" ]; then
  "$MEDIA_TEST_CURL" -fsS -X DELETE -H "$MEDIA_TEST_COOKIE" "$MEDIA_TEST_DELETE" >/dev/null || exit 1
fi
printf '%s' "$status"
exit "$result"
"#,
    )
    .unwrap();
    std::fs::set_permissions(curl, std::fs::Permissions::from_mode(0o700)).unwrap();
    let path = std::env::var("PATH").unwrap();
    let actual_curl = std::env::split_paths(&path).map(|p| p.join("curl")).find(|p| p.is_file()).unwrap();
    let name = cwd.join("clip with spaces.mp4");
    let size = (32 << 20) + 32;
    let url = format!("{base}/api/docs/drafts/clip");
    for (head, delete, expected_requests, message) in [
        ("wrong-format", "", "HEAD 200\nPATCH 415\n", "The file contents do not match its type."),
        ("0000ftypisom", url.as_str(), "HEAD 200\nPATCH 204\nPATCH 409\n", "That draft was deleted."),
    ] {
        app.doc("PUT", "drafts/clip", &owner, r#"{"plat":"x","status":"draft","text":"A test clip"}"#).ok(200);
        let mut file = std::fs::File::create(&name).unwrap();
        file.write_all(head.as_bytes()).unwrap();
        file.set_len(size as u64).unwrap();
        drop(file);
        std::fs::write(cwd.join("results"), "").unwrap();
        let (_, command) = media_link(&app, &token, "clip", name.to_str().unwrap(), size);
        let run = Command::new("sh")
            .args(["-c", &command.replace(PUBLIC, &base)])
            .current_dir(&cwd)
            .env("PATH", format!("{}:{path}", bin.display()))
            .env("MEDIA_TEST_CURL", &actual_curl)
            .env("MEDIA_TEST_DELETE", delete)
            .env("MEDIA_TEST_COOKIE", owner.trim())
            .output()
            .unwrap();
        assert_eq!(run.status.code(), Some(1), "{:?}", run);
        assert!(String::from_utf8_lossy(&run.stderr).contains(message), "{:?}", run);
        assert_eq!(std::fs::read_to_string(cwd.join("results")).unwrap(), expected_requests);
    }
}

#[test]
fn serial_draft_changes_preserve_ai_undo_and_limit_set_aside_wording() {
    let db = Scratch::new();
    let app = App::start(&db);
    let alice = db.account(1);
    let (_, token, _) = connect_agent(&app, &alice, "Writer");
    let call = |tool: &str, args: &str| app.call(&token, tool, args).ok(200);
    let saved =
        call("save_draft", r#"{"platform":"x","text":"The observatory opens on Tuesdays.","note":"Check the hours."}"#);
    let saved = nested(tool_data(&saved), "draft");
    let id = string(saved, "id");
    let path = format!("drafts/{id}");
    let document = |sync: &Answer| synced_document(sync, "drafts", &id).to_owned();
    let initial = document(&app.sync(&alice, 0));
    let initial_ai = nested(&initial, "ai");
    assert_eq!(string(initial_ai, "text"), "The observatory opens on Tuesdays.");
    assert_eq!(string(initial_ai, "by"), "Writer");
    assert_eq!(string(initial_ai, "at"), string(&initial, "created"));
    let seen = "2026-12-26T00:00:00.001Z";
    let mine = (0..10).map(|i| quoted(&format!("Version {i}"))).collect::<Vec<_>>().join(",");
    app.doc("PATCH", &path, &alice, &format!(r#"{{"text":"Version 3","edited":true,"updated":"{seen}","mine":[{mine}],"fb":{{"post":["Be specific"],"note":"Mention the time."}}}}"#)).ok(200);
    let change =
        |seen: &str, text: &str| call("save_draft", &format!(r#"{{"id":"{id}","seen":"{seen}","text":"{text}"}}"#));
    let changed = change(seen, "The doors open on Tuesday evening.");
    let after = document(&app.sync(&alice, 0));
    assert_eq!(string(nested(&after, "ai"), "text"), "The doors open on Tuesday evening.");
    assert_eq!(nested(nested(&after, "was"), "ai"), initial_ai);
    assert_eq!(
        nested(&after, "mine"),
        r#"["Version 3", "Version 0", "Version 1", "Version 2", "Version 4", "Version 5", "Version 6", "Version 7"]"#
    );
    assert_eq!(string(nested(&after, "fb"), "note"), "Mention the time.");
    let next = change(&string(nested(tool_data(&changed), "draft"), "updated"), "Tuesday evening at the observatory.");
    let again = document(&app.sync(&alice, 0));
    assert_eq!(nested(nested(&again, "was"), "ai"), initial_ai);
    assert_eq!(string(nested(&again, "was"), "text"), "Version 3");
    assert_eq!(nested(&again, "mine"), nested(&after, "mine"));

    let long = "🌿".repeat(7_500);
    let older = format!("{long}!");
    let seen = string(nested(tool_data(&next), "draft"), "updated");
    app.doc("PATCH", &path, &alice, &format!(r#"{{"text":{},"mine":[{}],"was":null}}"#, quoted(&long), quoted(&older)))
        .ok(200);
    change(&seen, "The dome opens after sunset.");
    let after = document(&app.sync(&alice, 0));
    assert_eq!(nested(&after, "mine"), format!("[{}]", quoted(&long)));
}

#[test]
fn serial_a_dropped_draft_keeps_its_files_until_the_agent_has_learned() {
    let db = Scratch::new();
    let app = App::start(&db);
    let owner = db.account(1);
    let (_, token, _) = connect_agent(&app, &owner, "Media Agent");
    app.doc("PUT", "drafts/gone", &owner, r#"{"plat":"x","status":"draft","text":"An invented post"}"#).ok(200);
    let data = "0000ftypisom123456789";
    let (path, _) = media_link(&app, &token, "gone", "clip.mov", data.len());
    let (late, _) = media_link(&app, &token, "gone", "late.mov", data.len());
    let blob = format!("/_blob/{}", string(&app.send("PUT", &path, "", data).ok(200).body, "id"));
    app.doc("PATCH", "drafts/gone", &owner, r#"{"dropped":"2026-12-26T00:03:00.000Z","fb":{"post":["Weak idea"]}}"#)
        .ok(200);
    assert!(app.send("PUT", &late, "", data).code >= 400, "a deleted post takes no more files");
    let refused =
        app.call(&token, "add_media", r#"{"draft":"gone","files":[{"id":"f","name":"f.png","size":8}]}"#).ok(200);
    assert!(!tool_error(&refused).is_empty());
    app.send("DELETE", &blob.replace("/_blob/", "/api/files/"), &owner, "").ok(200);
    app.send("GET", &blob, &owner, "").ok(200);
    app.call(&token, "save_lessons", r#"{"learned":["gone"]}"#).ok(200);
    app.send("GET", &blob, &owner, "").ok(404);
}

#[test]
fn serial_dropped_drafts_are_visible_only_in_feedback_tools() {
    let db = Scratch::new();
    let app = App::start(&db);
    let alice = db.account(1);
    let bob = db.account(2);
    let (_, token, _) = connect_agent(&app, &alice, "Writer");
    let (_, other, _) = connect_agent(&app, &bob, "Writer");
    let call = |tool: &str, args: &str| app.call(&token, tool, args).ok(200);
    let save = |words: &str| {
        let response =
            call("save_draft", &format!(r#"{{"platform":"x","text":{},"note":"An agent note."}}"#, quoted(words)));
        string(nested(tool_data(&response), "draft"), "id")
    };
    let sample = "The field guide maps mushrooms by season.";
    let dropped = save(sample);
    let posted = save("Last winter we built a small cedar bench.");
    let rewritten = save("A telescope tracks planets across the night sky.");
    let silent = save("Clay tiles keep a courtyard cool.");
    let patch = |id: &str, json: &str| app.doc("PATCH", &format!("drafts/{id}"), &alice, json).ok(200);
    patch(
        &dropped,
        r#"{"dropped":"2026-12-26T00:03:00.000Z","fb":{"post":["Wrong topic"],"note":"Please leave fungi out."},"learned":false}"#,
    );
    patch(&silent, r#"{"dropped":"2026-12-26T00:02:00.000Z"}"#);
    let user_words = "From the roof, I could finally see Saturn. ".repeat(26);
    patch(&rewritten, &format!(r#"{{"text":{},"edited":true}}"#, quoted(&user_words)));
    call("mark_posted", &format!(r#"{{"id":"{posted}"}}"#));
    patch(&posted, r#"{"fb":{"post":["Keep this"],"note":"The detail helps."}}"#);
    patch(&dropped, r#"{"dropped":null}"#);
    assert!(call("list_drafts", "{}").body.contains(&dropped));
    patch(&dropped, r#"{"dropped":"2026-12-26T00:04:00.000Z"}"#);
    for status in ["draft", "posted", "unlinked"] {
        assert!(!call("list_drafts", &format!(r#"{{"status":"{status}"}}"#)).body.contains(&dropped));
    }
    let listed = call("list_drafts", r#"{"status":"dropped"}"#);
    let rows = objects(tool_data(&listed), "drafts");
    assert_eq!(rows.iter().map(|row| string(row, "id")).collect::<Vec<_>>(), [dropped.as_str(), silent.as_str()]);
    assert_eq!(nested(rows[0], "reasons"), r#"["Wrong topic"]"#);
    assert_eq!(string(rows[0], "user_note"), "Please leave fungi out.");
    for (tool, args) in [
        ("mark_posted", format!(r#"{{"id":"{dropped}"}}"#)),
        ("save_draft", format!(r#"{{"id":"{dropped}","text":"Another draft."}}"#)),
    ] {
        assert!(call(tool, &args).body.contains("The user deleted this draft. Write a new one."));
    }
    let twin = call("save_draft", &format!(r#"{{"platform":"x","text":{}}}"#, quoted(sample)));
    for text in ["deleted almost the same draft", "Wrong topic", "Please leave fungi out."] {
        assert!(twin.body.contains(text), "{}", twin.body);
    }
    let check = call(
        "reconcile_drafts",
        &format!(r#"{{"published":[{{"url":"https://x.com/sky/status/52","text":{}}}]}}"#, quoted(sample)),
    );
    assert_eq!(nested(tool_data(&check), "moved"), "[]");
    assert_eq!(nested(tool_data(&check), "no_draft"), r#"["https://x.com/sky/status/52"]"#);
    let edits = call("list_edits", r#"{"kind":"post","include_learned":false}"#);
    let rows = objects(tool_data(&edits), "edits");
    let row = |id: &str| rows.iter().copied().find(|row| string(row, "id") == id).unwrap();
    for (id, status, note, reasons) in [
        (&rewritten, "draft", None, "[]"),
        (&posted, "posted", Some("The detail helps."), r#"["Keep this"]"#),
        (&dropped, "dropped", Some("Please leave fungi out."), r#"["Wrong topic"]"#),
    ] {
        let row = row(id);
        assert_eq!(string(row, "status"), status);
        match note {
            Some(note) => assert_eq!(string(row, "note"), note),
            None => assert!(matches!(field(row, "note"), Val::Null)),
        }
        assert_eq!(string(row, "agent_note"), "An agent note.");
        assert_eq!(nested(row, "post_reasons"), reasons);
        assert_eq!(nested(row, "skip_reasons"), "[]");
    }
    assert!(matches!(field(row(&dropped), "user_text"), Val::Null));
    assert_eq!(string(row(&silent), "status"), "dropped");
    let guide_args = r#"{"skill":"write-posts"}"#;
    let read_guide = || {
        let answer = call("get_guide", guide_args);
        string(objects(nested(&answer.body, "result"), "content")[0], "text")
    };
    let guide = read_guide();
    for (id, status) in [(&dropped, "dropped"), (&posted, "posted"), (&rewritten, "draft")] {
        assert!(guide.contains(&format!("{id} ({status})")), "{guide}");
    }
    assert!(guide.contains("[truncated]") && guide.contains("A telescope tracks planets"));
    assert!(!guide.contains(&silent) && !guide.contains(&user_words));
    for (tool, args) in [("list_drafts", r#"{"status":"dropped"}"#), ("get_guide", guide_args), ("list_edits", "{}")] {
        assert!(!app.call(&other, tool, args).ok(200).body.contains(&dropped));
    }
    let unknown = call("save_lessons", r#"{"learned":["missing"]}"#);
    assert!(unknown.body.contains("list_targets") && unknown.body.contains("list_edits"));
    let learned = call("save_lessons", &format!(r#"{{"learned":["{dropped}","{posted}","{rewritten}","{silent}"]}}"#));
    assert!(matches!(field(tool_data(&learned), "learned"), Val::Num("4")));
    assert_eq!(nested(tool_data(&call("list_edits", r#"{"kind":"post","include_learned":false}"#)), "edits"), "[]");
    let guide = read_guide();
    assert!(guide.contains("## New feedback\n\nNone."));
    let refused = call("delete_draft", &format!(r#"{{"id":"{dropped}"}}"#));
    assert!(tool_error(&refused).contains("only if they asked"));
    let deleted = call("delete_draft", &format!(r#"{{"id":"{dropped}","user_asked":true}}"#));
    assert_eq!(string(tool_data(&deleted), "deleted"), dropped);
    assert!(!call("list_edits", "{}").body.contains(&dropped));
    db.sql(r#"INSERT INTO docs (owner, kind, id, body, rev)
        SELECT 1, 'drafts', 'dropped-' || i, '{"plat":"linkedin","status":"draft","created":"2099-01-01T00:00:00.000Z","dropped":"2099-01-02T00:00:00.000Z","text":"Old draft"}', 1
        FROM generate_series(1, 100) AS i"#);
    assert!(call("list_drafts", "{}").body.contains(&rewritten));
}
