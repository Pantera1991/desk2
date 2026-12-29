//! One MCP server in the settings of one agent. What Desk wrote there it may change and take away; an entry of
//! the person keeps its settings, and Desk only turns it on or off where the agent has a switch for that.
use super::*;

const WRITTEN: &str = "hub-mcp.json";

/// settings file -> server -> mark of the entry as Desk left it.
type Written = BTreeMap<String, BTreeMap<String, String>>;

fn read_written(support: &Path) -> Result<Written, String> {
    let text = read_optional_text(&support.join(WRITTEN))?;
    if text.is_empty() { return Ok(Written::default()); }
    serde_json::from_str(&text).map_err(|_| "Nie można odczytać listy serwerów MCP dodanych przez Desk.".into())
}

/// The same for an entry that is only turned off. It holds none of the values.
fn mark(entry: &Value) -> String {
    let mut entry = entry.clone();
    if let Some(fields) = entry.as_object_mut() { fields.remove("enabled"); fields.remove("disabled"); }
    format!("{:016x}", claude_import::fnv1a_64(entry.to_string().as_bytes()))
}

fn is_on(entry: &Value) -> bool {
    entry["enabled"].as_bool() != Some(false) && entry["disabled"].as_bool() != Some(true)
}

fn section(agent: &str) -> &'static str {
    match agent { "codex" => "mcp_servers", "opencode" => "mcp", _ => "mcpServers" }
}

fn key(spec: &McpSpec, agent: &str) -> String {
    if agent == "codex" { claude_import::codex_server_keys(std::slice::from_ref(spec)).remove(0) } else { spec.name.clone() }
}

fn codex_root(text: &str) -> Result<Value, String> {
    let root: toml::Value = toml::from_str(text).map_err(|_| "Niepoprawny plik konfiguracji Codex.".to_string())?;
    serde_json::to_value(root).map_err(|_| "Niepoprawny plik konfiguracji Codex.".into())
}

fn current(path: &Path, agent: &str, key: &str) -> Result<Option<Value>, String> {
    let root = if agent == "codex" { codex_root(&read_optional_text(path)?)? } else { Value::Object(read_json_object(path)?) };
    Ok(root.get(section(agent)).and_then(|servers| servers.get(key)).cloned())
}

/// The entry as Desk writes it for this agent.
fn converted(spec: &McpSpec, agent: &str, key: &str) -> Result<Value, String> {
    let one = std::slice::from_ref(spec);
    let servers = match agent {
        "codex" => codex_root(&claude_import::try_to_codex_toml(one)?)?[section(agent)].clone(),
        "opencode" => claude_import::try_to_opencode_json(one)?,
        _ => claude_import::try_to_gemini_json(one)?,
    };
    servers.get(key).cloned().ok_or_else(|| "Brak serwera MCP.".into())
}

/// A value that stands in the settings of Claude itself: Desk does not hand it over, so the server would not work.
fn left_out(spec: &McpSpec) -> Option<&str> {
    claude_import::literal_value(&spec.config, |name| std::env::var_os(name).is_some())
}

pub(super) fn has(path: &Path, agent: &str, spec: &McpSpec) -> Result<bool, String> {
    let key = key(spec, agent);
    let Some(entry) = current(path, agent, &key)? else { return Ok(false) };
    if !is_on(&entry) { return Ok(false); }
    // An earlier Desk wrote such entries without the key. They are there, but they do not work.
    let without_key = left_out(spec).is_some() && converted(spec, agent, &key).is_ok_and(|own| mark(&own) == mark(&entry));
    Ok(!without_key)
}

pub(super) fn set(support: &Path, paths: &[PathBuf], spec: &McpSpec, agent: &str, enabled: bool) -> Result<(), String> {
    let key = key(spec, agent);
    let mut written = read_written(support)?;
    let mut edits = McpEdits::default();
    let mut changed = Vec::new();
    for path in paths {
        let entry = current(path, agent, &key)?;
        let file = normalize_key(path);
        let foreign = match &entry {
            None => false,
            Some(entry) => written.get(&file).and_then(|servers| servers.get(&key)) != Some(&mark(entry))
                && !converted(spec, agent, &key).is_ok_and(|own| mark(&own) == mark(entry)),
        };
        if foreign {
            if entry.as_ref().is_some_and(|entry| is_on(entry) == enabled) { continue; }
            match agent {
                "codex" => {
                    let mut root: toml_edit::DocumentMut = read_optional_text(path)?.parse().map_err(|_| "Niepoprawny plik konfiguracji Codex.".to_string())?;
                    root[section(agent)][key.as_str()]["enabled"] = toml_edit::value(enabled);
                    edits.toml.push((path.clone(), root.to_string()));
                }
                "opencode" => {
                    let mut root = read_json_object(path)?;
                    let fields = root.get_mut(section(agent)).and_then(|servers| servers.get_mut(&key)).and_then(Value::as_object_mut)
                        .ok_or("Niepoprawna sekcja MCP w konfiguracji agenta.")?;
                    fields.remove("disabled");
                    fields.insert("enabled".into(), enabled.into());
                    edits.json.push((path.clone(), Value::Object(root), BTreeSet::new()));
                }
                _ => return Err(format!("Serwer {} dodano w tym agencie poza Deskiem. Desk go nie zmienił. Przełącz go w ustawieniach agenta.", spec.name)),
            }
            changed.push(path);
            continue;
        }
        if !enabled && entry.is_none() { continue; }
        if enabled && left_out(spec).is_some() {
            return Err(format!("Serwer {} ma w ustawieniach Claude wpisany klucz albo inną wartość, której Desk nie umie jeszcze przekazać. Bez niej by nie działał, więc niczego nie zapisano.", spec.name));
        }
        if agent == "codex" {
            let mut next = without_codex_table(&read_optional_text(path)?, &key)?;
            if enabled {
                next.push('\n');
                next.push_str(&claude_import::try_to_codex_toml(std::slice::from_ref(spec))?);
            }
            codex_root(&next)?;
            edits.toml.push((path.clone(), next));
        } else {
            let mut root = read_json_object(path)?;
            let servers = root.entry(section(agent)).or_insert_with(|| serde_json::json!({})).as_object_mut().ok_or("Niepoprawna sekcja MCP w konfiguracji agenta.")?;
            if enabled { servers.insert(key.clone(), converted(spec, agent, &key)?); } else { servers.remove(&key); }
            edits.json.push((path.clone(), Value::Object(root), BTreeSet::new()));
        }
        let servers = written.entry(file).or_default();
        if enabled { servers.insert(key.clone(), mark(&converted(spec, agent, &key)?)); } else { servers.remove(&key); }
        changed.push(path);
    }
    if changed.is_empty() { return Ok(()); }
    for path in changed { backup(path)?; }
    edits.commit(None)?;
    write_atomic(&support.join(WRITTEN), &serde_json::to_vec_pretty(&written).map_err(|e| e.to_string())?)
}
