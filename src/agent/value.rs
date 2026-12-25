use mote::json::{self as j, Val};

#[derive(Clone, Debug, Default)]
pub enum Value {
    #[default]
    Null,
    Bool(bool),
    Num(String),
    Str(String),
    Array(Vec<Value>),
    Object(Vec<(String, Value)>),
}

impl Value {
    pub fn object<const N: usize>(fields: [(&str, Self); N]) -> Self {
        Self::Object(fields.into_iter().map(|(key, value)| (key.to_owned(), value)).collect())
    }

    pub fn parse(raw: &str) -> Option<Self> {
        let input = raw.trim().as_bytes();
        match input.first()? {
            b'{' => {
                let mut fields = Vec::new();
                j::object(input, |name, val| {
                    let Some(val) = Self::from_val(val) else { return false };
                    fields.push((name.to_owned(), val));
                    true
                })?;
                Some(Self::Object(fields))
            }
            b'[' => {
                let mut values = Vec::new();
                j::array(input, |val| {
                    let Some(val) = Self::from_val(val) else { return false };
                    values.push(val);
                    true
                })?;
                Some(Self::Array(values))
            }
            _ => None,
        }
    }

    fn from_val(value: Val<'_>) -> Option<Self> {
        Some(match value {
            Val::Null => Self::Null,
            Val::Bool(b) => Self::Bool(b),
            Val::Num(n) => Self::Num(n.to_owned()),
            Val::Str(s) => Self::Str(s.into_owned()),
            Val::Raw(s) => Self::parse(s)?,
        })
    }

    pub fn get(&self, key: &str) -> &Self {
        self.field(key).unwrap_or(&Self::Null)
    }

    pub fn field(&self, key: &str) -> Option<&Self> {
        self.fields()?.iter().rev().find_map(|(name, val)| (name == key).then_some(val))
    }

    pub fn fields(&self) -> Option<&[(String, Self)]> {
        match self {
            Self::Object(fields) => Some(fields),
            _ => None,
        }
    }

    pub fn set(&mut self, key: &str, value: impl Into<Self>) {
        let Self::Object(fields) = self else { return };
        let value = value.into();
        if let Some((_, current)) = fields.iter_mut().find(|(k, _)| k == key) {
            *current = value;
        } else {
            fields.push((key.to_owned(), value));
        }
    }

    pub fn overlay(&mut self, other: Self) {
        if let Self::Object(fields) = other {
            for (key, value) in fields {
                self.set(&key, value);
            }
        }
    }

    pub fn project(&self, keys: &[&str]) -> Self {
        Self::Object(keys.iter().filter_map(|&key| self.field(key).map(|val| (key.to_owned(), val.clone()))).collect())
    }

    pub fn string(&self) -> Option<&str> {
        match self {
            Self::Str(s) => Some(s),
            _ => None,
        }
    }

    pub fn s(&self, key: &str) -> &str {
        self.get(key).string().unwrap_or_default()
    }

    pub fn array(&self) -> Option<&[Self]> {
        match self {
            Self::Array(vals) => Some(vals),
            _ => None,
        }
    }

    pub fn a(&self, key: &str) -> &[Self] {
        self.get(key).array().unwrap_or_default()
    }

    pub fn int(&self) -> Option<i64> {
        if let Self::Num(n) = self {
            if let Ok(i) = n.parse() {
                return Some(i);
            }
            let f = n.parse::<f64>().ok()?;
            if f.fract() == 0.0 && f >= i64::MIN as f64 && f < i64::MAX as f64 {
                return Some(f as i64);
            }
        }
        None
    }

    pub fn truthy(&self) -> bool {
        match self {
            Self::Null => false,
            Self::Bool(b) => *b,
            Self::Str(s) => !s.is_empty(),
            Self::Num(n) => n.parse::<f64>().is_ok_and(|n| n != 0.0),
            _ => true,
        }
    }

    pub fn as_json(&self) -> String {
        let mut out = Vec::new();
        self.write(&mut out);
        String::from_utf8(out).expect("JSON writer emits UTF-8")
    }

    pub fn write(&self, out: &mut Vec<u8>) {
        match self {
            Self::Null => out.extend_from_slice(b"null"),
            Self::Bool(b) => out.extend_from_slice(if *b { b"true" } else { b"false" }),
            Self::Num(n) => out.extend_from_slice(n.as_bytes()),
            Self::Str(s) => j::str(out, s.as_bytes()),
            Self::Array(vals) => {
                out.push(b'[');
                for (i, val) in vals.iter().enumerate() {
                    if i != 0 {
                        out.push(b',');
                    }
                    val.write(out);
                }
                out.push(b']');
            }
            Self::Object(fields) => {
                out.push(b'{');
                for (i, (key, val)) in fields.iter().enumerate() {
                    if i != 0 {
                        out.push(b',');
                    }
                    j::str(out, key.as_bytes());
                    out.push(b':');
                    val.write(out);
                }
                out.push(b'}');
            }
        }
    }
}

impl From<&str> for Value {
    fn from(s: &str) -> Self {
        Self::Str(s.to_owned())
    }
}
impl From<String> for Value {
    fn from(s: String) -> Self {
        Self::Str(s)
    }
}
impl From<bool> for Value {
    fn from(b: bool) -> Self {
        Self::Bool(b)
    }
}
impl From<usize> for Value {
    fn from(n: usize) -> Self {
        Self::Num(n.to_string())
    }
}
impl From<i64> for Value {
    fn from(n: i64) -> Self {
        Self::Num(n.to_string())
    }
}
impl From<Vec<Value>> for Value {
    fn from(v: Vec<Value>) -> Self {
        Self::Array(v)
    }
}
