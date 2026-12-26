//! External or project-local description file for network mocks and variant storage hooks.
//!
//! Can be supplied from outside the project directory (e.g. Desk's own app-data folder)
//! so Desk never writes anything into the user's project directory, and the engine contains
//! zero hardcoded project-specific localStorage keys anywhere in Rust.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::Path;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontConfig {
    /// Synthetic HTTP responses intercepted via CDP Fetch.
    #[serde(default)]
    pub rules: Vec<MockRule>,
    /// Base `localStorage` key/value pairs seeded before every page navigation.
    #[serde(default)]
    pub local_storage: BTreeMap<String, String>,
    /// Per-theme `localStorage` overrides (e.g. `"dark": { "theme": "dark" }`).
    #[serde(default)]
    pub theme_storage: BTreeMap<String, BTreeMap<String, String>>,
    /// Per-language `localStorage` overrides (e.g. `"pl": { "lang": "pl" }`).
    #[serde(default)]
    pub language_storage: BTreeMap<String, BTreeMap<String, String>>,
    /// Optional JSON-object `localStorage` key patcher (e.g. merge theme/language fields
    /// into one JSON prefs key like `{ key: "app.prefs", themeField: "theme", languageField: "lang" }`).
    #[serde(default)]
    pub json_prefs: Option<JsonPrefsHook>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JsonPrefsHook {
    pub key: String,
    #[serde(default)]
    pub theme_field: Option<String>,
    #[serde(default)]
    pub theme_values: BTreeMap<String, String>,
    #[serde(default)]
    pub language_field: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MockRule {
    pub match_url: String,
    #[serde(default)]
    pub method: Option<String>,
    #[serde(default = "default_status")]
    pub status: u16,
    #[serde(default = "default_content_type")]
    pub content_type: String,
    #[serde(default)]
    pub body: Value,
}

fn default_status() -> u16 {
    200
}

fn default_content_type() -> String {
    "application/json; charset=utf-8".into()
}

impl FrontConfig {
    /// Load configuration from an explicit external file path (if provided), otherwise
    /// fall back to `front-check.mocks.json` / `.front-check.mocks.json` in `project_root`.
    pub fn load(project_root: &Path, explicit_path: Option<&Path>) -> Result<Self, String> {
        if let Some(p) = explicit_path {
            let text = std::fs::read_to_string(p)
                .map_err(|e| format!("Cannot read front-check config {}: {e}", p.display()))?;
            return serde_json::from_str::<Self>(&text)
                .map_err(|e| format!("Invalid front-check config {}: {e}", p.display()));
        }
        for name in ["front-check.mocks.json", ".front-check.mocks.json"] {
            let p = project_root.join(name);
            if let Ok(text) = std::fs::read_to_string(&p)
                && let Ok(cfg) = serde_json::from_str::<Self>(&text)
            {
                return Ok(cfg);
            }
        }
        Ok(Self::default())
    }

    pub fn find_match(&self, url: &str, method: &str) -> Option<&MockRule> {
        self.rules.iter().find(|r| {
            let method_ok = r
                .method
                .as_deref()
                .is_none_or(|m| m.eq_ignore_ascii_case(method));
            method_ok && url.contains(&r.match_url)
        })
    }

    /// Resolve the exact `localStorage` entries to apply for a given `(theme, language)`.
    pub fn resolve_storage(&self, theme: &str, language: &str) -> BTreeMap<String, String> {
        let mut out = self.local_storage.clone();
        if let Some(map) = self.theme_storage.get(theme) {
            for (k, v) in map {
                out.insert(k.clone(), v.clone());
            }
        }
        if let Some(map) = self.language_storage.get(language) {
            for (k, v) in map {
                out.insert(k.clone(), v.clone());
            }
        }
        if let Some(ref hook) = self.json_prefs {
            let mut obj = out
                .get(&hook.key)
                .and_then(|raw| serde_json::from_str::<serde_json::Map<String, Value>>(raw).ok())
                .unwrap_or_default();
            if let Some(ref field) = hook.theme_field {
                let mapped = hook
                    .theme_values
                    .get(theme)
                    .map(String::as_str)
                    .unwrap_or(theme);
                obj.insert(field.clone(), Value::String(mapped.to_string()));
            }
            if let Some(ref field) = hook.language_field {
                obj.insert(field.clone(), Value::String(language.to_string()));
            }
            out.insert(hook.key.clone(), Value::Object(obj).to_string());
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sandbox::create_temp_dir;

    #[test]
    fn loads_external_config_outside_project_and_resolves_variant_storage() {
        let project_dir = create_temp_dir("cfg-proj-").unwrap();
        let external_dir = create_temp_dir("cfg-ext-").unwrap();
        let ext_file = external_dir.path().join("my-app.front.json");
        std::fs::write(
            &ext_file,
            r#"{
  "rules": [{ "matchUrl": "/api/ping", "body": { "ok": true } }],
  "localStorage": { "onboardingDone": "1" },
  "jsonPrefs": {
    "key": "app.prefs",
    "themeField": "colorTheme",
    "themeValues": { "dark": "midnight", "light": "day" },
    "languageField": "locale"
  }
}"#,
        )
        .unwrap();

        let cfg = FrontConfig::load(project_dir.path(), Some(&ext_file)).unwrap();
        assert!(cfg.find_match("http://127.0.0.1:5173/api/ping", "GET").is_some());

        let storage = cfg.resolve_storage("dark", "pl");
        assert_eq!(storage.get("onboardingDone").map(String::as_str), Some("1"));
        let prefs: Value = serde_json::from_str(storage.get("app.prefs").unwrap()).unwrap();
        assert_eq!(prefs["colorTheme"], "midnight");
        assert_eq!(prefs["locale"], "pl");
    }
}
