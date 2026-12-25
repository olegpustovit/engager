use super::{host, platform};
use crate::web;

/// A link to a post in one spelling, and the key that every spelling of it shares.
pub struct Link {
    pub platform: &'static str,
    pub url: String,
    pub key: String,
}

pub fn parse(raw: &str) -> Option<Link> {
    let raw = raw.trim();
    let platform = platform(raw)?;
    let host = canonical(&host(raw)?);
    let tail = raw.split_once("://")?.1;
    let path = tail.split(['?', '#']).next()?;
    let path = path.find('/').map_or("", |at| &path[at..]).trim_end_matches('/');
    if host == "x.com"
        && let Some((handle, id)) = status(path)
    {
        return Some(Link { platform, url: format!("https://x.com/{handle}/status/{id}"), key: format!("x:{id}") });
    }
    let url = format!("https://{host}{path}");
    let key = if platform == "linkedin" { activity(path) } else { None }.unwrap_or_else(|| url.clone());
    Some(Link { platform, url, key })
}

fn canonical(host: &str) -> String {
    let (sub, site) = ["x.com", "twitter.com", "linkedin.com", "lnkd.in"]
        .into_iter()
        .find_map(|site| Some((host.strip_suffix(site)?.trim_end_matches('.'), site)))
        .unwrap_or((host, ""));
    // LinkedIn serves the same posts on country hosts such as uk.linkedin.com.
    let same = matches!(sub, "" | "www" | "m" | "mobile") || (site == "linkedin.com" && sub.len() == 2);
    match site {
        "x.com" | "twitter.com" if same => "x.com".into(),
        "linkedin.com" if same => "www.linkedin.com".into(),
        "lnkd.in" if same => "lnkd.in".into(),
        _ => host.to_owned(),
    }
}

fn digits(s: &str) -> &str {
    &s[..s.len() - s.trim_start_matches(|c: char| c.is_ascii_digit()).len()]
}

fn status(path: &str) -> Option<(String, &str)> {
    let parts = path.split('/').filter(|s| !s.is_empty()).collect::<Vec<_>>();
    let at = parts.iter().position(|s| matches!(*s, "status" | "statuses"))?;
    let id = digits(parts.get(at + 1)?);
    // Links under /i/ name no author.
    let handle = if at == 1 { parts[0].to_ascii_lowercase() } else { "i".into() };
    (!id.is_empty()).then_some((handle, id))
}

/// The post's number in urn:li:activity:123 or in a slug such as name_words-activity-123-abcd.
fn activity(path: &str) -> Option<String> {
    let path = web::decode(path, false)?.to_ascii_lowercase();
    ["activity", "ugcpost", "share"].into_iter().find_map(|kind| {
        path.match_indices(kind).find_map(|(at, _)| {
            let id = digits(path[at + kind.len()..].strip_prefix([':', '-'])?);
            (id.len() >= 15).then(|| format!("linkedin:{kind}:{id}"))
        })
    })
}

#[cfg(test)]
mod tests {
    use super::parse;

    fn same(links: &[&str], url: &str) {
        let key = parse(url).unwrap().key;
        for link in links {
            let link = parse(link).unwrap();
            assert_eq!((link.url.as_str(), &link.key), (url, &key));
        }
    }

    #[test]
    fn spellings_of_one_post_share_a_link() {
        same(
            &[
                "https://x.com/Some_One/status/123/",
                "http://twitter.com/some_one/status/123",
                "https://mobile.twitter.com/some_one/status/123?s=20",
                "https://mobile.x.com/some_one/status/123/photo/1#top",
                "https://WWW.X.com/some_one/status/123",
            ],
            "https://x.com/some_one/status/123",
        );
        assert_eq!(parse("https://x.com/i/web/status/123").unwrap().key, "x:123");
        same(&["https://lnkd.in/p/aBc/", "https://LNKD.in/p/aBc?trk=x"], "https://lnkd.in/p/aBc");
        assert_ne!(parse("https://lnkd.in/p/abc").unwrap().key, parse("https://lnkd.in/p/aBc").unwrap().key);
    }

    #[test]
    fn linkedin_posts_are_known_by_their_number() {
        let key = "linkedin:activity:7123456789012345678";
        for link in [
            "https://www.linkedin.com/feed/update/urn:li:activity:7123456789012345678/",
            "https://linkedin.com/feed/update/urn%3Ali%3Aactivity%3A7123456789012345678?utm_source=share",
            "https://uk.linkedin.com/posts/a-person_share-this-activity-7123456789012345678-AbCd",
        ] {
            assert_eq!(parse(link).unwrap().key, key);
        }
        let share = parse("https://www.linkedin.com/feed/update/urn:li:ugcPost:7123456789012345678").unwrap();
        assert_eq!(share.key, "linkedin:ugcpost:7123456789012345678");
        assert_eq!(share.url, "https://www.linkedin.com/feed/update/urn:li:ugcPost:7123456789012345678");
        assert!(parse("https://example.com/status/1").is_none());
        assert_eq!(parse("https://help.x.com/en/").unwrap().url, "https://help.x.com/en");
    }
}
