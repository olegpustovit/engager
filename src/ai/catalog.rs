use super::{GROQ_20B, GROQ_120B, Provider, field, raw, string};
use mote::json::{self as j, Val};

#[derive(Ord, PartialOrd, Eq, PartialEq)]
enum Created {
    Timestamp(i64),
    Date(String),
}

pub(super) struct Model {
    pub id: String,
    created: Created,
    priority: u8,
}

pub(super) fn parse(provider: Provider, response: &[u8]) -> Option<Vec<Model>> {
    let mut models = Vec::new();
    j::array(raw(response, "data")?, |entry| {
        let Val::Raw(entry) = entry else { return false };
        let entry = entry.as_bytes();
        let Some(id) = string(entry, "id") else { return false };
        if let Some(model) = listed(provider, entry, id.into_owned()) {
            models.push(model);
        }
        true
    })?;
    models.sort_unstable_by(|a, b| (&b.created, &b.id).cmp(&(&a.created, &a.id)));
    Some(models)
}

pub(super) fn select<'a>(models: &'a [Model], requested: Option<&str>) -> Option<&'a str> {
    let model = if let Some(id) = requested {
        models.iter().find(|m| m.id == id)
    } else {
        models.iter().min_by_key(|m| m.priority)
    }?;
    Some(&model.id)
}

fn created(entry: &[u8]) -> Created {
    let time = match field(entry, "created") {
        Some(Val::Num(n)) => n.parse().unwrap_or_default(),
        _ => 0,
    };
    Created::Timestamp(time)
}

fn listed(provider: Provider, entry: &[u8], id: String) -> Option<Model> {
    let (created, priority) = match provider {
        Provider::Anthropic => {
            if string(entry, "lifecycle").as_deref() == Some("retired") {
                return None;
            }
            let date = string(entry, "created_at").unwrap_or_default().into_owned();
            (Created::Date(date), if string(entry, "line").as_deref() == Some("sonnet") { 0 } else { 2 })
        }
        Provider::OpenAi => {
            if !openai_chat(&id) {
                return None;
            }
            // OpenAI recommends its Sol line for everyday API work. Prefer a rolling Sol ID.
            (created(entry), if id.starts_with("gpt-") && id.ends_with("-sol") { 0 } else { 2 })
        }
        Provider::OpenRouter => {
            if !openrouter_chat(entry, &id) {
                return None;
            }
            // Auto is OpenRouter's general chat router and keeps its eligible pool current.
            (created(entry), if id == "openrouter/auto" { 0 } else { 2 })
        }
        Provider::Groq => {
            if matches!(field(entry, "active"), Some(Val::Bool(false))) {
                return None;
            }
            // Groq's catalog has no endpoint or modality field. Only offer known text chat models.
            let priority = match id.as_str() {
                GROQ_20B => 0,
                GROQ_120B => 1,
                "llama-3.1-8b-instant"
                | "llama-3.3-70b-versatile"
                | "meta-models/muse-spark-open"
                | "minimaxai/minimax-m2.7"
                | "qwen/qwen3.8-27b" => 2,
                _ => return None,
            };
            (created(entry), priority)
        }
    };
    Some(Model { id, created, priority })
}

fn openai_chat(id: &str) -> bool {
    // List Models has no capability field. Recognize text-chat families and exclude specialist variants.
    let base = id.strip_prefix("ft:").and_then(|tail| tail.split_once(':')).map_or(id, |(base, _)| base);
    let family = |prefix| base.strip_prefix(prefix).and_then(|s| s.as_bytes().first()).is_some_and(u8::is_ascii_digit);
    let chat = family("gpt-") || family("chatgpt-") || family("o") || matches!(base, "chat-latest" | "gpt-chat-latest");
    chat && !base.split(['-', '_']).any(|part| {
        matches!(
            part,
            "embedding"
                | "embeddings"
                | "image"
                | "audio"
                | "realtime"
                | "live"
                | "tts"
                | "speech"
                | "transcribe"
                | "moderation"
                | "search"
                | "codex"
                | "research"
                | "pro"
                | "instruct"
        )
    })
}

fn openrouter_chat(entry: &[u8], id: &str) -> bool {
    if id.ends_with(":batch")
        || id.split(['/', '-', '_']).any(|part| matches!(part, "moderation" | "embedding" | "embeddings"))
    {
        return false;
    }
    if let Some(endpoints) = raw(entry, "endpoints")
        && !has_string(endpoints, "/api/v1/chat/completions")
    {
        return false;
    }
    let architecture = raw(entry, "architecture").unwrap_or(entry);
    if let Some(outputs) = raw(architecture, "output_modalities") {
        let mut text_only = true;
        if j::array(outputs, |v| {
            text_only &= matches!(v, Val::Str(s) if s == "text");
            true
        })
        .is_none()
            || !text_only
            || !has_string(outputs, "text")
        {
            return false;
        }
        return raw(architecture, "input_modalities").is_none_or(|inputs| has_string(inputs, "text"));
    }
    if let Some(modality) = string(architecture, "modality") {
        return modality
            .split_once("->")
            .is_some_and(|(input, output)| output == "text" && input.split('+').any(|m| m == "text"));
    }
    id == "openrouter/auto"
}

fn has_string(array: &[u8], value: &str) -> bool {
    let mut found = false;
    j::array(array, |v| {
        found |= matches!(v, Val::Str(s) if s == value);
        true
    })
    .is_some()
        && found
}

#[cfg(test)]
#[test]
fn defaults_follow_capabilities_and_the_model_catalog() {
    let anthropic = br#"{"data":[
        {"id":"claude-sonnet-in-name-only","created_at":"2026-12-24T00:00:00Z","line":"opus"},
        {"id":"old","created_at":"2026-10-12T00:00:00Z","line":"sonnet"},
        {"id":"new","created_at":"2026-11-03T00:00:00Z","line":"sonnet"},
        {"id":"retired","created_at":"2026-12-25T00:00:00Z","line":"sonnet","lifecycle":"retired"}
    ]}"#;
    let models = parse(Provider::Anthropic, anthropic).unwrap();
    assert_eq!(select(&models, None), Some("new"));
    assert_eq!(select(&models, Some("old")), Some("old"));
    assert_eq!(select(&models, Some("retired")), None);

    let openai = br#"{"data":[
        {"id":"text-embedding-3-small","created":8}, {"id":"omni-moderation-latest","created":9},
        {"id":"gpt-4o-audio-preview","created":7}, {"id":"gpt-image-2.6-flare","created":6},
        {"id":"gpt-6.3-astra","created":5}, {"id":"gpt-6.2-sol","created":4}, {"id":"gpt-5.6-sol","created":1}
    ]}"#;
    let models = parse(Provider::OpenAi, openai).unwrap();
    assert_eq!(
        models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
        ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-5.6-sol"]
    );
    assert_eq!(select(&models, None), Some("gpt-6.2-sol"));
    assert_eq!(select(&models[..1], None), Some("gpt-6.3-astra"));

    let openrouter = br#"{"data":[
        {"id":"example/model","created":5,"architecture":{"input_modalities":["text","image"],"output_modalities":["text"]}},
        {"id":"example/voice","created":6,"architecture":{"input_modalities":["text"],"output_modalities":["audio","text"]}},
        {"id":"example/rerank","created":7,"architecture":{"input_modalities":["text"],"output_modalities":["text"]},"endpoints":["/api/v1/rerank"]},
        {"id":"openrouter/auto","created":0,"architecture":{"input_modalities":["text"],"output_modalities":["text"]}}
    ]}"#;
    let models = parse(Provider::OpenRouter, openrouter).unwrap();
    assert_eq!(models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["example/model", "openrouter/auto"]);
    assert_eq!(select(&models, None), Some("openrouter/auto"));
    assert_eq!(select(&models[..1], None), Some("example/model"));
}

#[cfg(test)]
#[test]
fn groq_catalog_keeps_active_text_chat_and_prefers_oss_in_order() {
    let catalog = br#"{"data":[
        {"id":"openai/gpt-oss-20b","created":1},
        {"id":"openai/gpt-oss-120b","created":3},
        {"id":"llama-3.3-70b-versatile","created":5,"active":true},
        {"id":"llama-3.1-8b-instant","created":6,"active":false},
        {"id":"whisper-large-v3-turbo","created":7},
        {"id":"canopylabs/orpheus-v1-english","created":8},
        {"id":"meta-llama/llama-prompt-guard-2-22m","created":9},
        {"id":"openai/gpt-oss-safeguard-20b","created":10}
    ]}"#;
    let mut models = parse(Provider::Groq, catalog).unwrap();
    assert_eq!(
        models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
        ["llama-3.3-70b-versatile", GROQ_120B, GROQ_20B]
    );
    assert_eq!(select(&models, None), Some(GROQ_20B));
    assert_eq!(select(&models, Some(GROQ_120B)), Some(GROQ_120B));
    assert_eq!(select(&models, Some("whisper-large-v3-turbo")), None);
    models.pop();
    assert_eq!(select(&models, None), Some(GROQ_120B));
    models.pop();
    assert_eq!(select(&models, None), Some("llama-3.3-70b-versatile"));
}
