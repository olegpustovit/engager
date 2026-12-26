use crate::{agent::value::Value as V, app, docs, files};
use mote::hash::hmac_sha256;
use std::{hint::black_box, time::SystemTime};

const LIFETIME: i64 = 24 * 60 * 60;
const KEY_LABEL: &[u8] = b"engager/media-upload/v1";
const BASE64URL: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

pub struct Link {
    pub id: String,
    pub owner: i64,
    pub draft: String,
    pub size: i64,
    pub expires: i64,
    pub ctype: String,
    pub name: String,
    pub by: String,
}

impl Link {
    pub fn new(id: String, owner: i64, draft: &str, size: i64, ctype: &str, name: String, by: &str) -> Self {
        Self {
            id,
            owner,
            draft: draft.into(),
            size,
            expires: now() + LIFETIME,
            ctype: ctype.into(),
            name,
            by: by.into(),
        }
    }

    pub fn url(&self) -> String {
        let payload = V::object([
            ("v", 1i64.into()),
            ("id", self.id.as_str().into()),
            ("owner", self.owner.into()),
            ("draft", self.draft.as_str().into()),
            ("size", self.size.into()),
            ("expires", self.expires.into()),
            ("type", self.ctype.as_str().into()),
            ("name", self.name.as_str().into()),
            ("by", self.by.as_str().into()),
        ]);
        let encoded = encode(payload.as_json().as_bytes());
        let mac = encode(&sign(encoded.as_bytes()));
        format!("{}/upload?t={encoded}.{mac}", app().public)
    }

    pub fn verify(token: &str) -> Option<Self> {
        if token.len() > 8192 {
            return None;
        }
        let (encoded, mac) = token.split_once('.')?;
        if mac.len() != 43 {
            return None;
        }
        let received: [u8; 32] = decode(mac, false)?.try_into().ok()?;
        let expected = sign(encoded.as_bytes());
        let mismatch = expected.iter().zip(received).fold(0, |diff, (a, b)| diff | black_box(a ^ b));
        if mismatch != 0 {
            return None;
        }
        let bytes = decode(encoded, false)?;
        let payload = V::parse(std::str::from_utf8(&bytes).ok()?)?;
        let link = Self {
            id: payload.s("id").into(),
            owner: payload.get("owner").int()?,
            draft: payload.s("draft").into(),
            size: payload.get("size").int()?,
            expires: payload.get("expires").int()?,
            ctype: payload.s("type").into(),
            name: payload.s("name").into(),
            by: payload.s("by").into(),
        };
        (payload.get("v").int() == Some(1)
            && files::file_id(&link.id)
            && (link.draft.is_empty() || docs::valid_id(&link.draft))
            && (1..=files::FILE_BYTES as i64).contains(&link.size)
            && !link.expired()
            && files::mime(&link.ctype).as_deref() == Some(link.ctype.as_str()))
        .then_some(link)
    }

    pub fn expired(&self) -> bool {
        self.expires <= now()
    }

    pub fn partial_key(&self) -> String {
        format!("partial:{}:{}:{}", self.owner, self.id, self.size)
    }

    pub fn receipt_prefix(&self) -> String {
        format!("upload:{}:{}", self.owner, self.id)
    }
}

fn now() -> i64 {
    SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap_or_default().as_secs() as i64
}

fn sign(encoded: &[u8]) -> [u8; 32] {
    let key = hmac_sha256(&app().kek, KEY_LABEL);
    hmac_sha256(&key, encoded)
}

// mote-auth's base64 codec is private in mote 0.2.0.
fn encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity((bytes.len() * 4).div_ceil(3));
    let (mut value, mut bits) = (0u16, 0);
    for &byte in bytes {
        value = (value << 8) | u16::from(byte);
        bits += 8;
        while bits >= 6 {
            bits -= 6;
            out.push(BASE64URL[(value >> bits & 63) as usize] as char);
        }
    }
    if bits > 0 {
        out.push(BASE64URL[(value << (6 - bits) & 63) as usize] as char);
    }
    out
}

pub fn decode(encoded: &str, standard: bool) -> Option<Vec<u8>> {
    let input = if standard { encoded.trim_end_matches('=') } else { encoded };
    if standard && (!encoded.len().is_multiple_of(4) || encoded.len() - input.len() > 2) {
        return None;
    }
    let encoded = input;

    let mut out = Vec::with_capacity(encoded.len() * 3 / 4);
    let (mut value, mut bits) = (0u16, 0);
    for byte in encoded.bytes() {
        let digit = match byte {
            b'A'..=b'Z' => byte - b'A',
            b'a'..=b'z' => byte - b'a' + 26,
            b'0'..=b'9' => byte - b'0' + 52,
            b'+' if standard => 62,
            b'/' if standard => 63,
            b'-' if !standard => 62,
            b'_' if !standard => 63,
            _ => return None,
        };
        value = (value << 6) | u16::from(digit);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((value >> bits) as u8);
        }
    }
    (bits < 6 && value & ((1 << bits) - 1) == 0).then_some(out)
}

impl Link {
    pub async fn descriptor(&self, db: &mut mote_pg::Pg, original_name: Option<&str>) -> Result<V, mote_pg::Error> {
        let url = self.url();
        let mut expires = String::new();
        crate::db::files::expiry(db, self.expires, |row| expires = row.at.to_owned()).await?;
        let mut entry = V::object([
            ("fileId", self.id.as_str().into()),
            ("name", self.name.as_str().into()),
            ("url", url.as_str().into()),
            ("method", "PATCH".into()),
            (
                "headers",
                V::object([
                    ("Tus-Resumable", "1.0.0".into()),
                    ("Content-Type", "application/offset+octet-stream".into()),
                ]),
            ),
            ("credentials", "omit".into()),
            ("expiresAt", expires.into()),
            ("partBytes", (files::PART_BYTES as i64).into()),
        ]);
        if let Some(name) = original_name {
            entry.set("command", command(name, &url, self.size));
        }
        Ok(entry)
    }
}

fn command(name: &str, url: &str, size: i64) -> String {
    let quote = |s: &str| format!("'{}'", s.replace('\'', "'\\''"));
    let mut script = format!("(set -eu\nf={} u={} size={size}\n", quote(name), quote(url));
    script.push_str(&format!(r#"[ "$(wc -c < "$f" | tr -d '[:space:]')" = "$size" ] || {{ echo 'File size changed. Call add_media again.' >&2; exit 1; }}
tmp=$(mktemp -d "${{TMPDIR:-/tmp}}/engager-upload.XXXXXXXX")
trap 'rm -f "$tmp/part" "$tmp/body" "$tmp/headers"; rmdir "$tmp"' 0
trap 'exit 1' 1 2 15
request_upload() {{
  : > "$tmp/body"
  : > "$tmp/headers"
  if status=$(curl -sS --connect-timeout 10 -H 'Tus-Resumable: 1.0.0' \
      -o "$tmp/body" -D "$tmp/headers" -w '%{{http_code}}' "$@" "$u"); then return; else result=$?; fi
  case "$status" in [345][0-9][0-9]) return 0;; esac
  case "$result" in
    5|6|7|16|18|28|35|52|55|56|92|95|96|97) status=000;;
    *) exit 1;;
  esac
}}
refuse_upload() {{
  message=$(sed -n 's/^.*"message"[[:space:]]*:[[:space:]]*"\([^"]*\)".*$/\1/p' "$tmp/body")
  if [ -z "$message" ]; then
    message=$(tr -d '\r' < "$tmp/headers" | awk 'tolower($1)=="upload-message:" {{sub(/^[^:]*:[ \t]*/,""); print}}')
  fi
  printf '%s\n' "${{message:-Upload refused (HTTP $status).}}" >&2
  exit 1
}}
paused_upload() {{ echo 'Upload paused. Run this command again to resume.' >&2; exit 1; }}
retry_upload() {{
  case "$status" in
    000|408|423|429|5[0-9][0-9]) ;;
    409) grep -Eq '"error"[[:space:]]*:[[:space:]]*"upload_offset"' "$tmp/body" || refuse_upload;;
    *) refuse_upload;;
  esac
  now=$(date +%s)
  if [ "$deadline" -eq 0 ]; then deadline=$((now+120)); delay=1; fi
  remaining=$((deadline-now))
  [ "$remaining" -gt 0 ] || paused_upload
  if [ "$delay" -gt "$remaining" ]; then sleep "$remaining"; else sleep "$delay"; fi
  case "$delay" in 8) delay=15;; 15|30) delay=30;; *) delay=$((delay*2));; esac
  resume=1
}}
read_upload_offset() {{
  o=$(tr -d '\r' < "$tmp/headers" | awk 'tolower($1)=="upload-offset:" {{print $2}}')
  case "$o" in ''|*[!0-9]*|0[0-9]*) echo 'Invalid upload offset.' >&2; exit 1;; esac
  [ "$o" -le "$size" ] || {{ echo 'Invalid upload offset.' >&2; exit 1; }}
  if [ "$o" -gt "$best" ]; then best=$o; deadline=0; fi
}}
o=0 best=0 deadline=0 resume=1
while [ "$o" -lt "$size" ]; do
  [ "$deadline" -eq 0 ] || [ "$(date +%s)" -lt "$deadline" ] || paused_upload
  if [ "$resume" -eq 1 ]; then
    request_upload --head
    if [ "$status" != 200 ]; then retry_upload; continue; fi
    read_upload_offset
    resume=0
    [ "$o" -lt "$size" ] || break
  fi
  n=$((size-o)); [ "$n" -le {part} ] || n={part}
  dd if="$f" bs=32768 skip=$((o/32768)) count=$(((o%32768+n+32767)/32768)) 2>/dev/null |
    (dd bs=1 count=$((o%32768)) of=/dev/null 2>/dev/null; head -c "$n") > "$tmp/part"
  [ "$(wc -c < "$tmp/part" | tr -d '[:space:]')" = "$n" ] || exit 1
  next=$((o+n))
  request_upload -X PATCH -H 'Content-Type: application/offset+octet-stream' \
      -H "Upload-Offset: $o" --upload-file "$tmp/part"
  if [ "$status" != 204 ]; then retry_upload; continue; fi
  read_upload_offset
  [ "$o" -eq "$next" ] || {{ echo 'The upload did not advance as expected.' >&2; exit 1; }}
done
echo 'Upload complete.')"#, part = files::PART_BYTES));
    script
}
