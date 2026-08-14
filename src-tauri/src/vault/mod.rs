use std::{
    collections::{HashMap, HashSet},
    env, fs,
    io::Write,
    path::{Component, Path, PathBuf},
    sync::{mpsc, RwLock},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use chrono::Local;
use notify::{RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager, State};
use unicode_normalization::UnicodeNormalization;

use crate::error::AppError;

pub const INITIAL_NOTE_PATH: &str = "Inbox/260808_test.md";
const SETTINGS_DIRECTORY: &str = ".oresidian";
const SETTINGS_FILE: &str = "settings.json";
const DEFAULT_NEW_NOTE_FOLDER: &str = "Inbox";
const DEFAULT_MEDIA_FOLDER: &str = "Extra";

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct VaultSettings {
    #[serde(default)]
    vault_path: Option<PathBuf>,
    #[serde(default = "default_new_note_folder")]
    new_note_folder: String,
    #[serde(default = "default_media_folder")]
    media_folder: String,
    #[serde(default = "default_theme")]
    theme: Theme,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Theme {
    Light,
    Dark,
}

fn default_new_note_folder() -> String {
    DEFAULT_NEW_NOTE_FOLDER.to_owned()
}

fn default_media_folder() -> String {
    DEFAULT_MEDIA_FOLDER.to_owned()
}

fn default_theme() -> Theme {
    Theme::Dark
}

impl Default for VaultSettings {
    fn default() -> Self {
        Self {
            vault_path: None,
            new_note_folder: default_new_note_folder(),
            media_folder: default_media_folder(),
            theme: default_theme(),
        }
    }
}

#[derive(Debug)]
pub struct VaultState {
    root: RwLock<PathBuf>,
    settings_path: PathBuf,
    catalog: RwLock<VaultCatalog>,
}

/// A rebuildable, in-memory projection of Markdown notes.  It is deliberately
/// not a source of truth: Markdown remains authoritative and this can later be
/// replaced by a persistent SQLite implementation behind the same commands.
#[derive(Debug, Default)]
struct VaultCatalog {
    notes_by_path: HashMap<String, IndexedNote>,
}

#[derive(Debug, Clone)]
struct IndexedNote {
    path: String,
    name: String,
    body: String,
    frontmatter: String,
    properties: HashMap<String, String>,
    tags: Vec<String>,
    modified_at_ms: u128,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub path: String,
    pub name: String,
    pub excerpt: String,
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TableQueryResult {
    pub headers: Vec<String>,
    pub rows: Vec<Vec<String>>,
    pub row_paths: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultInfo {
    pub name: String,
    pub root_path: String,
    pub initial_note_path: &'static str,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteDto {
    pub path: String,
    pub content: String,
    pub revision: String,
    pub modified_at_ms: u128,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct VaultNoteChange {
    path: String,
    kind: &'static str,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct RenameLinkUpdate {
    old_path: String,
    new_path: String,
    status: &'static str,
    message: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultTreeEntry {
    pub name: String,
    pub path: String,
    pub kind: String,
    pub children: Vec<VaultTreeEntry>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedMedia {
    pub absolute_path: String,
    pub vault_path: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedMedia {
    pub path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultAppearance {
    pub theme: Theme,
}

impl VaultState {
    pub fn from_configuration(settings_path: PathBuf) -> std::io::Result<Self> {
        let configured = env::var_os("ORESIDIAN_VAULT_PATH")
            .or_else(|| env::var_os("VIMSIDIAN_VAULT_PATH"))
            .map(PathBuf::from)
            .or_else(|| {
                load_vault_settings(&settings_path)
                    .ok()
                    .and_then(|settings| settings.vault_path)
            })
            .ok_or_else(|| {
                std::io::Error::new(
                    std::io::ErrorKind::NotFound,
                    "No Vault is configured. Choose a Vault folder to continue.",
                )
            })?;
        let root = configured.canonicalize()?;
        if !root.is_dir() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "Configured Vault path is not a directory.",
            ));
        }
        Ok(Self {
            catalog: RwLock::new(VaultCatalog::from_vault(&root)),
            root: RwLock::new(root),
            settings_path,
        })
    }

    pub(crate) fn root(&self) -> PathBuf {
        self.root
            .read()
            .expect("Vault root lock is available")
            .clone()
    }

    fn settings_path(&self) -> &Path {
        &self.settings_path
    }

    fn switch_to(&self, root: PathBuf) {
        let catalog = VaultCatalog::from_vault(&root);
        *self.root.write().expect("Vault root lock is available") = root;
        *self
            .catalog
            .write()
            .expect("Vault catalog lock is available") = catalog;
    }
}

/// Watches the vault in a dedicated thread and broadcasts settled Markdown
/// and settings changes to every open webview. Editors commonly save via a
/// temporary file followed by a rename, so events are coalesced before reading
/// the file.
pub fn start_vault_watcher(app: AppHandle, root: PathBuf) -> notify::Result<()> {
    let (sender, receiver) = mpsc::channel();
    let mut watcher = notify::recommended_watcher(move |event| {
        let _ = sender.send(event);
    })?;
    watcher.watch(&root, RecursiveMode::Recursive)?;

    std::thread::spawn(move || {
        let _watcher = watcher;
        while let Ok(first) = receiver.recv() {
            let mut paths = HashSet::new();
            if let Ok(event) = first {
                paths.extend(event.paths);
            }
            while let Ok(event) = receiver.recv_timeout(Duration::from_millis(180)) {
                if let Ok(event) = event {
                    paths.extend(event.paths);
                }
            }
            for path in paths {
                notify_vault_change(&app, &root, &path);
            }
        }
    });
    Ok(())
}

fn notify_vault_change(app: &AppHandle, root: &Path, path: &Path) {
    if path.extension().and_then(|extension| extension.to_str()) != Some("md") {
        return;
    }
    let Ok(relative) = relative_vault_path(root, path) else {
        return;
    };
    let state = app.state::<VaultState>();
    // Watchers from a previously selected Vault may still be winding down.
    // Ignore their events after a switch.
    if state.root() != root {
        return;
    }
    let kind = if path.is_file() {
        if let Ok(note) = read_note_from_root(root, &relative) {
            index_note(&state, &note).ok();
        }
        "changed"
    } else {
        if let Ok(mut catalog) = state.catalog.write() {
            catalog.remove(&relative);
        }
        "removed"
    };
    let _ = app.emit(
        "vault://note-changed",
        VaultNoteChange {
            path: relative,
            kind,
        },
    );
}

impl VaultCatalog {
    fn from_vault(root: &Path) -> Self {
        let mut catalog = Self::default();
        catalog.index_directory(root, root);
        catalog
    }

    /// This is intentionally served from the in-memory index. A full Vault
    /// walk here used to make title edits wait for every Markdown file before
    /// the rename could be reflected in the editor.
    fn filename_is_unique(&self, filename: &std::ffi::OsStr) -> bool {
        self.notes_by_path
            .keys()
            .filter(|path| {
                Path::new(path)
                    .file_name()
                    .map(|candidate| candidate == filename)
                    .unwrap_or(false)
            })
            .take(2)
            .count()
            == 1
    }

    fn index_directory(&mut self, root: &Path, directory: &Path) {
        let Ok(entries) = fs::read_dir(directory) else {
            return;
        };
        for entry in entries.flatten() {
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            if file_type.is_symlink() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            // Obsidian's configuration and app-private directories are not note
            // content, and hidden files should not leak into default searches.
            if name.starts_with('.') {
                continue;
            }
            let path = entry.path();
            if file_type.is_dir() {
                self.index_directory(root, &path);
            } else if file_type.is_file()
                && path.extension().and_then(|extension| extension.to_str()) == Some("md")
            {
                if let Ok(content) = fs::read_to_string(&path) {
                    if let Ok(relative) = relative_vault_path(root, &path) {
                        let modified_at_ms = fs::metadata(&path)
                            .and_then(|metadata| metadata.modified())
                            .ok()
                            .and_then(|modified| modified.duration_since(UNIX_EPOCH).ok())
                            .map(|duration| duration.as_millis())
                            .unwrap_or_default();
                        self.upsert(IndexedNote::from_markdown_with_modified(
                            relative,
                            content,
                            modified_at_ms,
                        ));
                    }
                }
            }
        }
    }

    fn upsert(&mut self, note: IndexedNote) {
        self.notes_by_path.insert(note.path.clone(), note);
    }

    fn remove(&mut self, path: &str) {
        self.notes_by_path.remove(path);
    }

    fn search(&self, query: &str, limit: usize) -> Vec<SearchHit> {
        let terms: Vec<String> = query
            .split_whitespace()
            .map(normalize_search_text)
            .collect();
        if terms.is_empty() {
            return Vec::new();
        }

        let mut matches: Vec<(i32, SearchHit)> = self
            .notes_by_path
            .values()
            .filter_map(|note| note.search_match(&terms))
            .collect();
        matches.sort_by(|left, right| {
            right
                .0
                .cmp(&left.0)
                .then_with(|| left.1.path.cmp(&right.1.path))
        });
        matches
            .into_iter()
            .take(limit)
            .map(|(_, hit)| hit)
            .collect()
    }

    fn query_table(&self, source: &str, current_path: &str) -> Result<TableQueryResult, AppError> {
        let query = TableQuery::parse(source)?;
        let mut notes = self
            .notes_by_path
            .values()
            .filter(|note| query.matches_source(note))
            .filter(|note| query.matches_where(note, current_path))
            .collect::<Vec<_>>();
        if let Some(sort) = &query.sort {
            notes.sort_by(|left, right| {
                let comparison = query
                    .value_for(left, &sort.field)
                    .cmp(&query.value_for(right, &sort.field));
                if sort.descending {
                    comparison.reverse()
                } else {
                    comparison
                }
            });
        }
        let mut headers = query
            .columns
            .iter()
            .map(|column| column.label())
            .collect::<Vec<_>>();
        if !query.without_id {
            headers.insert(0, "File".to_owned());
        }
        Ok(TableQueryResult {
            headers,
            row_paths: notes.iter().map(|note| note.path.clone()).collect(),
            rows: notes
                .into_iter()
                .map(|note| {
                    let mut row = query
                        .columns
                        .iter()
                        .map(|column| query.value_for(note, &column.field))
                        .collect::<Vec<_>>();
                    if !query.without_id {
                        row.insert(0, file_link(&note.path));
                    }
                    row
                })
                .collect(),
        })
    }
}

impl IndexedNote {
    #[cfg(test)]
    fn from_markdown(path: String, content: String) -> Self {
        Self::from_markdown_with_modified(path, content, 0)
    }

    fn from_markdown_with_modified(path: String, content: String, modified_at_ms: u128) -> Self {
        let (frontmatter, body) = split_frontmatter(&content);
        let name = Path::new(&path)
            .file_stem()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        Self {
            path,
            name,
            tags: extract_tags(frontmatter),
            properties: extract_properties(frontmatter),
            frontmatter: frontmatter.to_owned(),
            body: body.to_owned(),
            modified_at_ms,
        }
    }

    fn search_match(&self, terms: &[String]) -> Option<(i32, SearchHit)> {
        let path = normalize_search_text(&self.path);
        let name = normalize_search_text(&self.name);
        let body = normalize_search_text(&self.body);
        let frontmatter = normalize_search_text(&self.frontmatter);
        let tags = self
            .tags
            .iter()
            .map(normalize_search_text)
            .collect::<Vec<_>>();
        if !terms.iter().all(|term| {
            path.contains(term)
                || body.contains(term)
                || frontmatter.contains(term)
                || tags.iter().any(|tag| tag.contains(term))
        }) {
            return None;
        }
        let score = terms
            .iter()
            .map(|term| {
                if name.contains(term) {
                    100
                } else if path.contains(term) {
                    60
                } else if tags.iter().any(|tag| tag.contains(term)) {
                    40
                } else if frontmatter.contains(term) {
                    20
                } else {
                    10
                }
            })
            .sum();
        Some((
            score,
            SearchHit {
                path: self.path.clone(),
                name: self.name.clone(),
                excerpt: excerpt_for(&self.body, &terms[0]),
                tags: self.tags.clone(),
            },
        ))
    }
}

#[derive(Debug)]
struct TableQuery {
    columns: Vec<TableColumn>,
    without_id: bool,
    source: Option<QuerySource>,
    condition: Option<QueryCondition>,
    sort: Option<QuerySort>,
}

#[derive(Debug)]
struct TableColumn {
    field: String,
    alias: Option<String>,
}
#[derive(Debug)]
enum QuerySource {
    Tag(String),
    Folder(String),
}
#[derive(Debug)]
struct QueryCondition {
    field: String,
    value: String,
}
#[derive(Debug)]
struct QuerySort {
    field: String,
    descending: bool,
}

impl TableColumn {
    fn label(&self) -> String {
        self.alias.clone().unwrap_or_else(|| self.field.clone())
    }
}

impl TableQuery {
    fn parse(source: &str) -> Result<Self, AppError> {
        let lines = source
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty())
            .collect::<Vec<_>>();
        let Some(table) = lines
            .first()
            .and_then(|line| strip_dql_keyword(line, "TABLE"))
        else {
            return Err(AppError::new(
                "unsupported_dql",
                "Only TABLE Dataview queries are currently supported.",
                false,
            ));
        };
        let table = table.trim();
        let without_id = strip_dql_keyword(table, "WITHOUT ID");
        let columns = without_id
            .unwrap_or(table)
            .trim()
            .split(',')
            .map(str::trim)
            .filter(|field| !field.is_empty())
            .map(|column| {
                let (field, alias) = split_dql_as(column);
                TableColumn {
                    field: field.to_owned(),
                    alias,
                }
            })
            .collect::<Vec<_>>();
        let mut query = Self {
            columns,
            without_id: without_id.is_some(),
            source: None,
            condition: None,
            sort: None,
        };
        for line in lines.iter().skip(1) {
            if let Some(value) = strip_dql_keyword(line, "FROM") {
                let value = value.trim();
                query.source = if let Some(tag) = value.strip_prefix('#') {
                    Some(QuerySource::Tag(tag.to_owned()))
                } else if value.starts_with('"') && value.ends_with('"') {
                    Some(QuerySource::Folder(
                        value.trim_matches('"').trim_end_matches('/').to_owned(),
                    ))
                } else {
                    return Err(AppError::new(
                        "unsupported_dql",
                        "FROM supports a tag (#tag) or quoted folder (\"folder\") for now.",
                        false,
                    ));
                };
            } else if let Some(value) = strip_dql_keyword(line, "WHERE") {
                let Some((field, expected)) = value.split_once('=') else {
                    return Err(AppError::new(
                        "invalid_dql",
                        "WHERE currently requires an equality comparison (=).",
                        false,
                    ));
                };
                query.condition = Some(QueryCondition {
                    field: field.trim().to_owned(),
                    value: expected.trim().to_owned(),
                });
            } else if let Some(value) = strip_dql_keyword(line, "SORT") {
                let mut parts = value.split_whitespace();
                let field = parts
                    .next()
                    .ok_or_else(|| AppError::new("invalid_dql", "SORT needs a field.", false))?;
                let descending = matches!(parts.next(), Some(direction) if direction.eq_ignore_ascii_case("DESC"));
                query.sort = Some(QuerySort {
                    field: field.to_owned(),
                    descending,
                });
            } else {
                return Err(AppError::new(
                    "unsupported_dql",
                    format!("Unsupported DQL clause: {line}"),
                    false,
                ));
            }
        }
        Ok(query)
    }

    fn matches_source(&self, note: &IndexedNote) -> bool {
        match &self.source {
            None => true,
            Some(QuerySource::Tag(tag)) => note
                .tags
                .iter()
                .any(|candidate| candidate.eq_ignore_ascii_case(tag)),
            Some(QuerySource::Folder(folder)) => note.path.starts_with(&format!("{folder}/")),
        }
    }

    fn matches_where(&self, note: &IndexedNote, current_path: &str) -> bool {
        let Some(condition) = &self.condition else {
            return true;
        };
        let expected = if condition.value == "this.file.link" {
            file_link(current_path)
        } else {
            condition
                .value
                .trim_matches('"')
                .trim_matches('\'')
                .to_owned()
        };
        comparable_link(&self.value_for(note, &condition.field)) == comparable_link(&expected)
    }

    fn value_for(&self, note: &IndexedNote, field: &str) -> String {
        match field {
            "file.name" => note.name.clone(),
            "file.path" => note.path.clone(),
            "file.link" => file_link(&note.path),
            "file.folder" => Path::new(&note.path)
                .parent()
                .unwrap_or_else(|| Path::new(""))
                .to_string_lossy()
                .into_owned(),
            "file.tags" | "tags" => note
                .tags
                .iter()
                .map(|tag| format!("#{tag}"))
                .collect::<Vec<_>>()
                .join(", "),
            "file.mtime" | "file.cday" => format_timestamp(note.modified_at_ms),
            field => note.properties.get(field).cloned().unwrap_or_default(),
        }
    }
}

fn strip_dql_keyword<'a>(line: &'a str, keyword: &str) -> Option<&'a str> {
    let prefix = line.get(..keyword.len())?;
    let remainder = line.get(keyword.len()..)?;
    (prefix.eq_ignore_ascii_case(keyword)
        && (remainder.is_empty() || remainder.starts_with(char::is_whitespace)))
    .then_some(remainder.trim_start())
}

fn split_dql_as(column: &str) -> (&str, Option<String>) {
    let upper = column.to_ascii_uppercase();
    let Some(index) = upper.find(" AS ") else {
        return (column, None);
    };
    let (field, alias) = column.split_at(index);
    (
        field.trim(),
        Some(alias[4..].trim().trim_matches('"').to_owned()),
    )
}

fn file_link(path: &str) -> String {
    let title = Path::new(path)
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy();
    format!("[[{title}]]")
}

fn comparable_link(value: &str) -> String {
    value
        .trim()
        .trim_matches('"')
        .trim_matches('\'')
        .trim_start_matches("[[")
        .trim_end_matches("]]")
        .nfc()
        .collect::<String>()
        .to_lowercase()
}

fn format_timestamp(timestamp_ms: u128) -> String {
    if timestamp_ms == 0 {
        return String::new();
    }
    chrono::DateTime::<Local>::from(
        UNIX_EPOCH + std::time::Duration::from_millis(timestamp_ms as u64),
    )
    .format("%Y-%m-%d %H:%M")
    .to_string()
}

fn normalize_search_text(value: impl AsRef<str>) -> String {
    value.as_ref().to_lowercase()
}

fn split_frontmatter(content: &str) -> (&str, &str) {
    let content = content.strip_prefix('\u{feff}').unwrap_or(content);
    if !content.starts_with("---\n") && !content.starts_with("---\r\n") {
        return ("", content);
    }
    let newline = if content.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    let after_start = &content[3 + newline.len()..];
    if let Some(end) = after_start.find(&format!("{newline}---")) {
        let frontmatter = &after_start[..end];
        let body_start = end + newline.len() + 3;
        let body = after_start[body_start..]
            .strip_prefix(newline)
            .unwrap_or(&after_start[body_start..]);
        return (frontmatter, body);
    }
    ("", content)
}

fn extract_tags(frontmatter: &str) -> Vec<String> {
    let lines: Vec<&str> = frontmatter.lines().collect();
    let mut tags = Vec::new();
    for (index, line) in lines.iter().enumerate() {
        let Some(value) = line.trim_start().strip_prefix("tags:") else {
            continue;
        };
        let value = value.trim();
        if value.starts_with('[') && value.ends_with(']') {
            tags.extend(
                value[1..value.len() - 1]
                    .split(',')
                    .map(|tag| tag.trim().trim_matches(['\'', '"']))
                    .filter(|tag| !tag.is_empty())
                    .map(str::to_owned),
            );
        } else if !value.is_empty() {
            tags.push(value.trim_matches(['\'', '"']).to_owned());
        } else {
            for child in lines.iter().skip(index + 1) {
                let trimmed = child.trim();
                if !child.starts_with(' ') && !child.starts_with('\t') || !trimmed.starts_with('-')
                {
                    break;
                }
                let tag = trimmed
                    .trim_start_matches('-')
                    .trim()
                    .trim_matches(['\'', '"']);
                if !tag.is_empty() {
                    tags.push(tag.to_owned());
                }
            }
        }
    }
    tags
}

fn extract_properties(frontmatter: &str) -> HashMap<String, String> {
    frontmatter
        .lines()
        .filter_map(|line| {
            if line.starts_with(' ') || line.starts_with('\t') {
                return None;
            }
            let (key, value) = line.split_once(':')?;
            let key = key.trim();
            let value = value.trim();
            if key.is_empty() || value.is_empty() {
                return None;
            }
            Some((key.to_owned(), value.to_owned()))
        })
        .collect()
}

fn excerpt_for(body: &str, normalized_term: &str) -> String {
    let lower = normalize_search_text(body);
    let start = lower.find(normalized_term).unwrap_or(0);
    let prefix_start = body[..start]
        .char_indices()
        .rev()
        .nth(60)
        .map(|(index, _)| index)
        .unwrap_or(0);
    let suffix_end = body[start..]
        .char_indices()
        .nth(140)
        .map(|(index, _)| start + index)
        .unwrap_or(body.len());
    let excerpt = body[prefix_start..suffix_end].replace(['\n', '\r'], " ");
    if prefix_start > 0 {
        format!("…{excerpt}")
    } else {
        excerpt
    }
}

fn index_note(state: &VaultState, note: &NoteDto) -> Result<(), AppError> {
    let mut catalog = state.catalog.write().map_err(|_| {
        AppError::new(
            "catalog_unavailable",
            "The Vault search catalog is unavailable.",
            true,
        )
    })?;
    catalog.upsert(IndexedNote::from_markdown_with_modified(
        note.path.clone(),
        note.content.clone(),
        note.modified_at_ms,
    ));
    Ok(())
}

fn reject_unsafe_relative_path(path: &Path) -> Result<(), AppError> {
    if path.as_os_str().is_empty() || path.is_absolute() {
        return Err(AppError::new(
            "invalid_path",
            "Vault path must be a non-empty relative path.",
            false,
        ));
    }

    if path.components().any(|component| {
        matches!(
            component,
            Component::ParentDir | Component::RootDir | Component::Prefix(_)
        )
    }) {
        return Err(AppError::new(
            "invalid_path",
            "Parent traversal is not allowed in Vault-relative paths.",
            false,
        ));
    }

    Ok(())
}

fn resolve_existing(root: &Path, relative: &Path) -> Result<PathBuf, AppError> {
    reject_unsafe_relative_path(relative)?;
    let canonical_root = root
        .canonicalize()
        .map_err(|error| AppError::io("Failed to resolve Vault root", error))?;
    let canonical = canonical_root
        .join(relative)
        .canonicalize()
        .map_err(|error| AppError::io("Failed to resolve Vault path", error))?;

    if !canonical.starts_with(&canonical_root) {
        return Err(AppError::new(
            "path_outside_vault",
            "Resolved path is outside the selected Vault.",
            false,
        ));
    }
    Ok(canonical)
}

fn relative_vault_path(root: &Path, path: &Path) -> Result<String, AppError> {
    let relative = path.strip_prefix(root).map_err(|_| {
        AppError::new(
            "path_outside_vault",
            "Resolved path is outside the selected Vault.",
            false,
        )
    })?;
    Ok(relative.to_string_lossy().replace('\\', "/"))
}

fn revision_for(content: &str) -> String {
    format!("{:x}", Sha256::digest(content.as_bytes()))
}

fn note_dto(root: &Path, canonical: &Path, content: String) -> Result<NoteDto, AppError> {
    let canonical_root = root
        .canonicalize()
        .map_err(|error| AppError::io("Failed to resolve Vault root", error))?;
    let metadata = fs::metadata(canonical)
        .map_err(|error| AppError::io("Failed to read note metadata", error))?;
    let modified_at_ms = metadata
        .modified()
        .map_err(|error| AppError::io("Failed to read modification time", error))?
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();

    Ok(NoteDto {
        path: relative_vault_path(&canonical_root, canonical)?,
        revision: revision_for(&content),
        content,
        modified_at_ms,
    })
}

fn has_timestamp_suffix(stem: &str) -> bool {
    let chars: Vec<char> = stem.chars().collect();
    if chars.len() < 16 {
        return false;
    }
    let suffix = &chars[chars.len() - 16..];
    for (index, character) in suffix.iter().enumerate() {
        if matches!(index, 4 | 7 | 10 | 13) {
            let expected = if index == 10 { ' ' } else { '-' };
            if *character != expected {
                return false;
            }
        } else if !character.is_ascii_digit() {
            return false;
        }
    }
    true
}

fn timestamped_stem(stem: &str) -> String {
    if has_timestamp_suffix(stem) {
        stem.to_owned()
    } else {
        format!("{} {}", stem, Local::now().format("%Y-%m-%d %H-%M"))
    }
}

fn read_note_from_root(root: &Path, linkpath: &str) -> Result<NoteDto, AppError> {
    let canonical = resolve_note_link(root, linkpath)?;
    let content = fs::read_to_string(&canonical)
        .map_err(|error| AppError::io("Failed to read Markdown note", error))?;
    note_dto(root, &canonical, content)
}

fn markdown_link_targets(source: &str) -> HashSet<String> {
    let mut targets = HashSet::new();
    let bytes = source.as_bytes();
    let mut index = 0;
    while index < bytes.len() {
        let rest = &source[index..];
        let Some(open) = rest.find("[[") else { break };
        let start = index + open + 2;
        let Some(close) = source[start..].find("]]") else {
            break;
        };
        let target = source[start..start + close]
            .split('|')
            .next()
            .unwrap_or_default()
            .split('#')
            .next()
            .unwrap_or_default()
            .trim();
        if !target.is_empty() {
            targets.insert(target.to_owned());
        }
        index = start + close + 2;
    }

    let mut index = 0;
    while index < bytes.len() {
        let rest = &source[index..];
        let Some(open) = rest.find("](") else { break };
        let start = index + open + 2;
        let Some(close) = source[start..].find(')') else {
            break;
        };
        let target = source[start..start + close]
            .trim()
            .trim_matches(|character| character == '<' || character == '>')
            .split_whitespace()
            .next()
            .unwrap_or_default();
        if !target.is_empty() && !target.contains("://") {
            targets.insert(target.to_owned());
        }
        index = start + close + 1;
    }
    targets
}

fn target_resolves_to_media(root: &Path, note: &Path, target: &str, media: &Path) -> bool {
    let target = target.trim_start_matches("./");
    if !target.contains('/') && !target.contains('\\') {
        return media.file_name().and_then(|name| name.to_str()) == Some(target);
    }
    let relative = if target.starts_with("../") {
        note.parent().unwrap_or_else(|| Path::new("")).join(target)
    } else {
        PathBuf::from(target)
    };
    let candidate = root.join(relative).canonicalize();
    candidate.as_ref().is_ok_and(|candidate| candidate == media)
}

fn media_is_referenced(root: &Path, media: &Path) -> bool {
    let Ok(root) = root.canonicalize() else {
        return false;
    };
    let Ok(media) = media.canonicalize() else {
        return false;
    };
    let mut notes = Vec::new();
    collect_markdown_files(&root, &mut notes);
    notes.into_iter().any(|note| {
        let Ok(note) = note.canonicalize() else {
            return false;
        };
        let Ok(content) = fs::read_to_string(&note) else {
            return false;
        };
        let Ok(relative_note) = relative_vault_path(&root, &note) else {
            return false;
        };
        markdown_link_targets(&content).into_iter().any(|target| {
            target_resolves_to_media(&root, Path::new(&relative_note), &target, &media)
        })
    })
}

fn removed_media_candidates(
    root: &Path,
    media_folder: &Path,
    previous: &str,
    next: &str,
) -> Vec<PathBuf> {
    let Ok(media_folder) = resolve_existing(root, media_folder) else {
        return Vec::new();
    };
    let next_targets = markdown_link_targets(next);
    markdown_link_targets(previous)
        .into_iter()
        .filter_map(|target| {
            if next_targets.contains(&target) || !target.contains('/') {
                return None;
            }
            let candidate = root
                .join(target.trim_start_matches("./"))
                .canonicalize()
                .ok()?;
            (candidate.starts_with(&media_folder) && candidate.is_file()).then_some(candidate)
        })
        .collect()
}

fn move_media_to_trash(root: &Path, media: &Path) -> Result<(), AppError> {
    if !media.starts_with(root) || !media.is_file() {
        return Err(AppError::new(
            "path_outside_vault",
            "Media is outside the selected Vault.",
            false,
        ));
    }
    #[cfg(target_os = "macos")]
    {
        let home = env::var_os("HOME").ok_or_else(|| {
            AppError::new(
                "trash_unavailable",
                "Could not determine the macOS Trash location.",
                true,
            )
        })?;
        move_file_to_trash_dir(media, &PathBuf::from(home).join(".Trash"))
    }
    #[cfg(all(not(target_os = "macos"), target_os = "windows"))]
    {
        Err(AppError::new(
            "trash_unsupported",
            "Moving media to Trash is currently supported on macOS only.",
            false,
        ))
    }
    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    {
        let status = std::process::Command::new("gio")
            .arg("trash")
            .arg(media)
            .status()
            .map_err(|error| AppError::io("Failed to move media to Trash", error))?;
        if status.success() {
            Ok(())
        } else {
            Err(AppError::new(
                "trash_failed",
                "The system could not move the media to Trash.",
                true,
            ))
        }
    }
}

fn schedule_orphaned_media_cleanup(
    root: PathBuf,
    media_folder: PathBuf,
    previous: String,
    next: String,
) {
    let candidates = removed_media_candidates(&root, &media_folder, &previous, &next);
    if candidates.is_empty() {
        return;
    }
    std::thread::spawn(move || {
        // Let consecutive edits (including Undo) settle before deciding that a
        // file is orphaned. This work never delays the completed note save.
        std::thread::sleep(Duration::from_millis(750));
        for media in candidates {
            if !media_is_referenced(&root, &media) {
                let _ = move_media_to_trash(&root, &media);
            }
        }
    });
}

/// Resolves Obsidian-style note links: an optional `.md` extension, an optional
/// `#heading` / `#^block` suffix, and bare unique filenames are supported.
fn resolve_note_link(root: &Path, linkpath: &str) -> Result<PathBuf, AppError> {
    let note_path = linkpath.split('#').next().unwrap_or_default();
    if note_path.is_empty() {
        return Err(AppError::new(
            "invalid_note_link",
            "A note link must include a note name before its heading or block reference.",
            false,
        ));
    }
    let requested = Path::new(note_path);
    reject_unsafe_relative_path(requested)?;
    let has_extension = requested.extension().and_then(|value| value.to_str()) == Some("md");
    let filename = if has_extension {
        requested
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned()
    } else {
        format!("{note_path}.md")
    };

    if note_path.contains('/') || note_path.contains('\\') {
        let relative = if has_extension {
            requested.to_path_buf()
        } else {
            PathBuf::from(format!("{note_path}.md"))
        };
        return resolve_existing(root, &relative).and_then(|canonical| {
            if canonical.extension().and_then(|value| value.to_str()) == Some("md") {
                Ok(canonical)
            } else {
                Err(AppError::new(
                    "unsupported_file_type",
                    "Only Markdown files can be read as notes.",
                    false,
                ))
            }
        });
    }

    let mut matches = Vec::new();
    find_vault_files_named(root, &filename, &mut matches);
    match matches.len() {
        0 => Err(AppError::new(
            "note_not_found",
            format!("No Markdown note named '{filename}' was found."),
            false,
        )),
        1 => matches
            .pop()
            .unwrap()
            .canonicalize()
            .map_err(|error| AppError::io("Failed to resolve note link", error)),
        _ => Err(AppError::new(
            "ambiguous_note",
            format!(
                "Multiple Markdown notes are named '{filename}'. Specify the Vault-relative path."
            ),
            false,
        )),
    }
}

fn write_note_to_root(
    root: &Path,
    relative: &Path,
    content: &str,
    expected_revision: &str,
) -> Result<NoteDto, AppError> {
    if relative.extension().and_then(|value| value.to_str()) != Some("md") {
        return Err(AppError::new(
            "unsupported_file_type",
            "Only Markdown files can be written as notes.",
            false,
        ));
    }

    let canonical = resolve_existing(root, relative)?;
    let current = fs::read_to_string(&canonical)
        .map_err(|error| AppError::io("Failed to read Markdown note before saving", error))?;
    if revision_for(&current) != expected_revision {
        return Err(AppError::new(
            "revision_conflict",
            "The note changed on disk after it was opened. Reload it before saving.",
            true,
        ));
    }

    let parent = canonical
        .parent()
        .ok_or_else(|| AppError::new("invalid_path", "The note has no parent directory.", false))?;
    let file_name = canonical
        .file_name()
        .and_then(|value| value.to_str())
        .ok_or_else(|| AppError::new("invalid_path", "The note name is invalid.", false))?;
    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let temporary = parent.join(format!(
        ".{file_name}.vimsidian-{}-{nonce}.tmp",
        std::process::id()
    ));
    let permissions = fs::metadata(&canonical)
        .map_err(|error| AppError::io("Failed to read note permissions", error))?
        .permissions();

    let save_result = (|| -> Result<(), AppError> {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary)
            .map_err(|error| AppError::io("Failed to create temporary note", error))?;
        file.write_all(content.as_bytes())
            .map_err(|error| AppError::io("Failed to write temporary note", error))?;
        file.sync_all()
            .map_err(|error| AppError::io("Failed to flush temporary note", error))?;
        fs::set_permissions(&temporary, permissions)
            .map_err(|error| AppError::io("Failed to preserve note permissions", error))?;
        fs::rename(&temporary, &canonical)
            .map_err(|error| AppError::io("Failed to replace Markdown note", error))?;
        Ok(())
    })();

    if save_result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    save_result?;

    note_dto(root, &canonical, content.to_owned())
}

fn rename_note_from_root(
    root: &Path,
    relative: &Path,
    requested_name: &str,
    expected_revision: &str,
) -> Result<(NoteDto, String, String), AppError> {
    if relative.extension().and_then(|value| value.to_str()) != Some("md") {
        return Err(AppError::new(
            "unsupported_file_type",
            "Only Markdown files can be renamed.",
            false,
        ));
    }
    let name = requested_name.trim();
    let stem = name.strip_suffix(".md").unwrap_or(name).trim();
    if stem.is_empty() || stem == "." || stem == ".." || stem.contains(['/', '\\', '\0']) {
        return Err(AppError::new(
            "invalid_note_name",
            "Use a non-empty note name without path separators.",
            false,
        ));
    }

    let canonical = resolve_existing(root, relative)?;
    let canonical_root = root
        .canonicalize()
        .map_err(|error| AppError::io("Failed to resolve Vault root", error))?;
    let old_vault_path = relative_vault_path(&canonical_root, &canonical)?;
    let content = fs::read_to_string(&canonical)
        .map_err(|error| AppError::io("Failed to read Markdown note before renaming", error))?;
    if revision_for(&content) != expected_revision {
        return Err(AppError::new(
            "revision_conflict",
            "The note changed on disk after it was opened. Reload it before renaming.",
            true,
        ));
    }
    let parent = canonical
        .parent()
        .ok_or_else(|| AppError::new("invalid_path", "The note has no parent directory.", false))?;
    let direct = parent.join(format!("{stem}.md"));
    let target = if !direct.exists() {
        direct
    } else if direct.canonicalize().ok().as_ref() == Some(&canonical) {
        return Ok((
            note_dto(root, &canonical, content)?,
            old_vault_path.clone(),
            old_vault_path,
        ));
    } else {
        let timestamped = timestamped_stem(stem);
        let mut candidate_stem = timestamped.clone();
        let mut suffix = 2;
        loop {
            let candidate = parent.join(format!("{candidate_stem}.md"));
            // macOS normalizes Unicode filenames on disk. Compare canonical
            // paths so a visually identical current name remains a no-op.
            if candidate.exists() && candidate.canonicalize().ok().as_ref() == Some(&canonical) {
                return Ok((
                    note_dto(root, &canonical, content)?,
                    old_vault_path.clone(),
                    old_vault_path,
                ));
            }
            if !candidate.exists() {
                break candidate;
            }
            candidate_stem = format!("{timestamped} ({suffix})");
            suffix += 1;
        }
    };

    fs::rename(&canonical, &target)
        .map_err(|error| AppError::io("Failed to rename Markdown note", error))?;
    let target_canonical = target
        .canonicalize()
        .map_err(|error| AppError::io("Failed to resolve renamed Markdown note", error))?;
    let new_vault_path = relative_vault_path(&canonical_root, &target_canonical)?;
    let renamed_content = fs::read_to_string(&target_canonical)
        .map_err(|error| AppError::io("Failed to read renamed Markdown note", error))?;
    Ok((
        note_dto(root, &target_canonical, renamed_content)?,
        old_vault_path,
        new_vault_path,
    ))
}

fn rewrite_wiki_links_for_rename(
    root: &Path,
    old_path: &str,
    new_path: &str,
    old_filename_is_unique: bool,
) -> Result<(), AppError> {
    let mut files = Vec::new();
    collect_markdown_files(root, &mut files);
    for path in files {
        let content = fs::read_to_string(&path)
            .map_err(|error| AppError::io("Failed to read Markdown while updating links", error))?;
        let updated =
            rewrite_wiki_link_targets(&content, old_path, new_path, old_filename_is_unique);
        if updated != content {
            fs::write(&path, updated).map_err(|error| {
                AppError::io("Failed to update Markdown links after rename", error)
            })?;
        }
    }
    Ok(())
}

fn schedule_link_update_after_rename(
    app: AppHandle,
    root: PathBuf,
    old: String,
    new: String,
    unique: bool,
) {
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(500));
        let result = rewrite_wiki_links_for_rename(&root, &old, &new, unique);
        let (status, message) = if let Err(error) = result {
            let rollback = resolve_existing(&root, Path::new(&new)).and_then(|target| {
                let original = root.join(&old);
                if original.exists() {
                    return Err(AppError::new(
                        "rename_rollback_failed",
                        "The original filename is no longer available.",
                        true,
                    ));
                }
                fs::rename(target, original)
                    .map_err(|cause| AppError::io("Failed to roll back renamed note", cause))
            });
            (
                "rolledBack",
                Some(match rollback {
                    Ok(()) => error.message,
                    Err(cause) => format!("{} Rollback failed: {}", error.message, cause.message),
                }),
            )
        } else {
            ("completed", None)
        };
        // Rebuilding can read every note in a Vault. Complete that work before
        // taking the catalog lock so searches and the UI never wait for it.
        let rebuilt_catalog = VaultCatalog::from_vault(&root);
        if let Ok(mut catalog) = app.state::<VaultState>().catalog.write() {
            *catalog = rebuilt_catalog;
        }
        let _ = app.emit(
            "vault://rename-links-finished",
            RenameLinkUpdate {
                old_path: old,
                new_path: new,
                status,
                message,
            },
        );
    });
}

fn rewrite_wiki_link_targets(
    content: &str,
    old_path: &str,
    new_path: &str,
    old_filename_is_unique: bool,
) -> String {
    let old_stem = old_path.strip_suffix(".md").unwrap_or(old_path);
    let new_stem = new_path.strip_suffix(".md").unwrap_or(new_path);
    let old_filename = Path::new(old_path)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(old_path);
    let new_filename = Path::new(new_path)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(new_path);
    let old_filename_stem = old_filename.strip_suffix(".md").unwrap_or(old_filename);
    let new_filename_stem = new_filename.strip_suffix(".md").unwrap_or(new_filename);
    let mut updated = String::with_capacity(content.len());
    let mut remaining = content;
    let mut changed = false;

    while let Some(start) = remaining.find("[[") {
        let (before, after_start) = remaining.split_at(start);
        updated.push_str(before);
        let after_open = &after_start[2..];
        let Some(end) = after_open.find("]]") else {
            updated.push_str(after_start);
            remaining = "";
            break;
        };
        let inner = &after_open[..end];
        let destination_end = inner.find(['#', '|']).unwrap_or(inner.len());
        let destination = &inner[..destination_end];
        let replacement = if destination == old_path {
            Some(new_path)
        } else if destination == old_stem {
            Some(new_stem)
        } else if old_filename_is_unique && destination == old_filename {
            Some(new_filename)
        } else if old_filename_is_unique && destination == old_filename_stem {
            Some(new_filename_stem)
        } else {
            None
        };
        updated.push_str("[[");
        if let Some(replacement) = replacement {
            changed = true;
            updated.push_str(replacement);
            updated.push_str(&inner[destination_end..]);
        } else {
            updated.push_str(inner);
        }
        updated.push_str("]]");
        remaining = &after_open[end + 2..];
    }
    updated.push_str(remaining);
    if changed {
        updated
    } else {
        content.to_owned()
    }
}

fn collect_markdown_files(directory: &Path, files: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(directory) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_symlink() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        let path = entry.path();
        if file_type.is_dir() {
            collect_markdown_files(&path, files);
        } else if file_type.is_file()
            && path.extension().and_then(|extension| extension.to_str()) == Some("md")
        {
            files.push(path);
        }
    }
}

fn vault_tree_entries(root: &Path, directory: &Path) -> Result<Vec<VaultTreeEntry>, AppError> {
    let mut entries = Vec::new();
    let directory_entries = fs::read_dir(directory)
        .map_err(|error| AppError::io("Failed to list Vault directory", error))?;

    for entry in directory_entries {
        let entry = entry.map_err(|error| AppError::io("Failed to read Vault entry", error))?;
        let file_type = entry
            .file_type()
            .map_err(|error| AppError::io("Failed to inspect Vault entry", error))?;
        // Symlinks are deliberately omitted. Traversing them would make a tree
        // view capable of exposing paths outside the selected Vault.
        if file_type.is_symlink() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        let path = entry.path();
        if file_type.is_dir() {
            entries.push(VaultTreeEntry {
                name,
                path: relative_vault_path(root, &path)?,
                kind: "folder".to_owned(),
                children: vault_tree_entries(root, &path)?,
            });
        } else if file_type.is_file() {
            entries.push(VaultTreeEntry {
                name,
                path: relative_vault_path(root, &path)?,
                kind: "file".to_owned(),
                children: Vec::new(),
            });
        }
    }

    entries.sort_by(|left, right| {
        let left_folder = left.kind == "folder";
        let right_folder = right.kind == "folder";
        right_folder
            .cmp(&left_folder)
            .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
    });
    Ok(entries)
}

pub fn global_settings_path(app: &AppHandle) -> std::io::Result<PathBuf> {
    app.path()
        .app_config_dir()
        .map(|directory| directory.join(SETTINGS_DIRECTORY).join(SETTINGS_FILE))
        .map_err(|error| {
            std::io::Error::other(format!(
                "Failed to locate application settings directory: {error}"
            ))
        })
}

pub fn load_or_choose_vault(app: &AppHandle) -> std::io::Result<VaultState> {
    let settings_path = global_settings_path(app)?;
    if let Ok(vault) = VaultState::from_configuration(settings_path.clone()) {
        return Ok(vault);
    }

    let selected = choose_vault_folder().ok_or_else(|| {
        std::io::Error::new(
            std::io::ErrorKind::NotFound,
            "A Vault folder must be selected to start Oresidian.",
        )
    })?;
    save_configured_vault(&settings_path, selected)
        .map_err(|error| std::io::Error::other(error.message))?;
    // The initial picker runs before the first window, security scope, or
    // watcher exists. Build them from the selected Vault directly; restarting
    // during Tauri setup can relaunch without a ready webview and produce an
    // empty window.
    VaultState::from_configuration(settings_path)
}

fn choose_vault_folder() -> Option<PathBuf> {
    rfd::FileDialog::new()
        .set_title("Choose an Oresidian Vault")
        .pick_folder()
}

fn save_configured_vault(settings_path: &Path, selected: PathBuf) -> Result<(), AppError> {
    let path = ensure_vault_settings_file(settings_path)?;
    let mut settings = load_vault_settings(&path)?;
    settings.vault_path = Some(selected);
    let contents = serde_json::to_string_pretty(&settings)
        .map(|contents| format!("{contents}\n"))
        .map_err(|error| {
            AppError::new(
                "invalid_settings",
                format!("Failed to serialize Oresidian settings: {error}"),
                false,
            )
        })?;
    fs::write(&path, contents)
        .map_err(|error| AppError::io("Failed to save Oresidian settings", error))
}

fn ensure_vault_settings_file(path: &Path) -> Result<PathBuf, AppError> {
    if !path.exists() {
        fs::create_dir_all(path.parent().expect("settings file has a parent")).map_err(
            |error| AppError::io("Failed to create Oresidian settings directory", error),
        )?;
        let settings = VaultSettings::default();
        let contents = serde_json::to_string_pretty(&settings)
            .map(|contents| format!("{contents}\n"))
            .expect("VaultSettings always serializes");
        fs::write(path, contents)
            .map_err(|error| AppError::io("Failed to create Oresidian settings file", error))?;
    }
    Ok(path.to_path_buf())
}

/// Reads global Oresidian settings. They are created lazily so an edited file
/// can always be recovered by removing it.
fn load_vault_settings(path: &Path) -> Result<VaultSettings, AppError> {
    let path = ensure_vault_settings_file(path)?;
    let contents = fs::read_to_string(&path)
        .map_err(|error| AppError::io("Failed to read Oresidian settings file", error))?;
    serde_json::from_str(&contents).map_err(|error| {
        AppError::new(
            "invalid_settings",
            format!("Invalid Oresidian settings: {error}"),
            false,
        )
    })
}

#[tauri::command]
pub fn get_vault_appearance(state: State<'_, VaultState>) -> Result<VaultAppearance, AppError> {
    Ok(VaultAppearance {
        theme: load_vault_settings(state.settings_path())?.theme,
    })
}

fn create_note_in_folder_from_root(
    root: &Path,
    requested_name: &str,
    folder: &Path,
) -> Result<NoteDto, AppError> {
    let name = requested_name.trim();
    let stem = name.strip_suffix(".md").unwrap_or(name).trim();
    if stem.is_empty() || stem == "." || stem == ".." || stem.contains(['/', '\\', '\0']) {
        return Err(AppError::new(
            "invalid_note_name",
            "Use a non-empty note name without path separators.",
            false,
        ));
    }

    let destination = resolve_existing(root, folder)?;
    if !destination.is_dir() {
        return Err(AppError::new(
            "invalid_note_folder",
            "The new-note folder must be a directory inside the Vault.",
            false,
        ));
    }
    // Prefer the requested name. Only a real collision receives a timestamp,
    // followed by a numeric suffix if that timestamped name also exists.
    let direct = destination.join(format!("{stem}.md"));
    let (target, mut file) = match fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&direct)
    {
        Ok(file) => (direct, file),
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            let timestamped = timestamped_stem(stem);
            let mut candidate_stem = timestamped.clone();
            let mut suffix = 2;
            loop {
                let target = destination.join(format!("{candidate_stem}.md"));
                match fs::OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&target)
                {
                    Ok(file) => break (target, file),
                    Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                        candidate_stem = format!("{timestamped} ({suffix})");
                        suffix += 1;
                    }
                    Err(error) => {
                        return Err(AppError::io("Failed to create note", error));
                    }
                }
            }
        }
        Err(error) => return Err(AppError::io("Failed to create note", error)),
    };
    let content = String::new();
    let create_result = (|| -> Result<(), AppError> {
        file.write_all(content.as_bytes())
            .map_err(|error| AppError::io("Failed to write note", error))?;
        file.sync_all()
            .map_err(|error| AppError::io("Failed to flush note", error))?;
        Ok(())
    })();
    if create_result.is_err() {
        let _ = fs::remove_file(&target);
    }
    create_result?;

    let canonical = target
        .canonicalize()
        .map_err(|error| AppError::io("Failed to resolve new note", error))?;
    note_dto(root, &canonical, content)
}

fn resolve_or_create_vault_folder(root: &Path, folder: &Path) -> Result<PathBuf, AppError> {
    reject_unsafe_relative_path(folder)?;
    let canonical_root = root
        .canonicalize()
        .map_err(|error| AppError::io("Failed to resolve Vault root", error))?;
    let target = canonical_root.join(folder);
    fs::create_dir_all(&target)
        .map_err(|error| AppError::io("Failed to create media folder", error))?;
    let canonical = target
        .canonicalize()
        .map_err(|error| AppError::io("Failed to resolve media folder", error))?;
    if !canonical.starts_with(&canonical_root) || !canonical.is_dir() {
        return Err(AppError::new(
            "invalid_media_folder",
            "The media folder must be a directory inside the Vault.",
            false,
        ));
    }
    Ok(canonical)
}

fn supported_media_extension(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|extension| extension.to_str())
            .map(str::to_ascii_lowercase)
            .as_deref(),
        Some(
            "apng"
                | "avif"
                | "bmp"
                | "gif"
                | "heic"
                | "jpeg"
                | "jpg"
                | "png"
                | "svg"
                | "webp"
                | "m4v"
                | "mkv"
                | "mov"
                | "mp4"
                | "ogv"
                | "webm"
                | "aac"
                | "flac"
                | "m4a"
                | "mp3"
                | "oga"
                | "ogg"
                | "opus"
                | "wav"
        )
    )
}

fn import_media_from_path(
    root: &Path,
    source: &Path,
    folder: &Path,
) -> Result<ImportedMedia, AppError> {
    let source = source
        .canonicalize()
        .map_err(|error| AppError::io("Failed to resolve dropped media file", error))?;
    if !source.is_file() || !supported_media_extension(&source) {
        return Err(AppError::new(
            "unsupported_media_type",
            "Drop an image, GIF, video, or audio file.",
            false,
        ));
    }
    let stem = source
        .file_stem()
        .and_then(|name| name.to_str())
        .ok_or_else(|| {
            AppError::new(
                "invalid_media_name",
                "The dropped media file needs a valid filename.",
                false,
            )
        })?;
    let extension = source
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default();
    let destination = resolve_or_create_vault_folder(root, folder)?;
    let timestamped = timestamped_stem(stem);
    let mut collision = 0;
    let (target, mut output) = loop {
        let candidate_stem = match collision {
            0 => stem.to_owned(),
            1 => timestamped.clone(),
            suffix => format!("{timestamped} ({suffix})"),
        };
        let candidate = format!("{candidate_stem}.{extension}");
        let target = destination.join(candidate);
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&target)
        {
            Ok(output) => break (target, output),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                collision += 1;
            }
            Err(error) => return Err(AppError::io("Failed to create imported media", error)),
        }
    };
    let copy_result = (|| -> Result<(), AppError> {
        let mut input = fs::File::open(&source)
            .map_err(|error| AppError::io("Failed to read dropped media file", error))?;
        std::io::copy(&mut input, &mut output)
            .map_err(|error| AppError::io("Failed to copy dropped media file", error))?;
        output
            .sync_all()
            .map_err(|error| AppError::io("Failed to flush imported media", error))?;
        Ok(())
    })();
    if copy_result.is_err() {
        let _ = fs::remove_file(&target);
    }
    copy_result?;
    let canonical = target
        .canonicalize()
        .map_err(|error| AppError::io("Failed to resolve imported media", error))?;
    let canonical_root = root
        .canonicalize()
        .map_err(|error| AppError::io("Failed to resolve Vault root", error))?;
    Ok(ImportedMedia {
        path: relative_vault_path(&canonical_root, &canonical)?,
    })
}

fn duplicate_note_from_root(root: &Path, relative: &Path) -> Result<NoteDto, AppError> {
    if relative.extension().and_then(|value| value.to_str()) != Some("md") {
        return Err(AppError::new(
            "unsupported_file_type",
            "Only Markdown files can be duplicated.",
            false,
        ));
    }
    let source = resolve_existing(root, relative)?;
    let parent = source
        .parent()
        .ok_or_else(|| AppError::new("invalid_path", "The note has no parent directory.", false))?;
    let stem = source
        .file_stem()
        .and_then(|value| value.to_str())
        .ok_or_else(|| AppError::new("invalid_path", "The note name is invalid.", false))?;
    let mut suffix = 1;
    let target = loop {
        let label = if suffix == 1 {
            format!("{stem} copy")
        } else {
            format!("{stem} copy {suffix}")
        };
        let candidate = parent.join(format!("{label}.md"));
        if !candidate.exists() {
            break candidate;
        }
        suffix += 1;
    };
    fs::copy(&source, &target)
        .map_err(|error| AppError::io("Failed to duplicate Markdown note", error))?;
    let canonical = target
        .canonicalize()
        .map_err(|error| AppError::io("Failed to resolve duplicated Markdown note", error))?;
    let content = fs::read_to_string(&canonical)
        .map_err(|error| AppError::io("Failed to read duplicated Markdown note", error))?;
    note_dto(root, &canonical, content)
}

fn move_note_to_trash_from_root(root: &Path, relative: &Path) -> Result<(), AppError> {
    if relative.extension().and_then(|value| value.to_str()) != Some("md") {
        return Err(AppError::new(
            "unsupported_file_type",
            "Only Markdown files can be moved to Trash.",
            false,
        ));
    }
    let canonical = resolve_existing(root, relative)?;
    #[cfg(target_os = "macos")]
    {
        let home = env::var_os("HOME").ok_or_else(|| {
            AppError::new(
                "trash_unavailable",
                "Could not determine the macOS Trash location.",
                true,
            )
        })?;
        move_file_to_trash_dir(&canonical, &PathBuf::from(home).join(".Trash"))
    }
    #[cfg(all(not(target_os = "macos"), target_os = "windows"))]
    {
        return Err(AppError::new(
            "trash_unsupported",
            "Moving notes to Trash is currently supported on macOS only.",
            false,
        ));
    }
    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    {
        let status = std::process::Command::new("gio")
            .arg("trash")
            .arg(&canonical)
            .status()
            .map_err(|error| AppError::io("Failed to move note to Trash", error))?;
        if status.success() {
            return Ok(());
        }
        Err(AppError::new(
            "trash_failed",
            "The system could not move the note to Trash.",
            true,
        ))
    }
}

fn move_file_to_trash_dir(source: &Path, trash: &Path) -> Result<(), AppError> {
    fs::create_dir_all(trash).map_err(|error| AppError::io("Failed to access Trash", error))?;
    let filename = source
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| AppError::new("invalid_path", "The note name is invalid.", false))?;
    let stem = source
        .file_stem()
        .and_then(|name| name.to_str())
        .unwrap_or(filename);
    let extension = source.extension().and_then(|extension| extension.to_str());
    let mut suffix = 1;
    let target = loop {
        let name = if suffix == 1 {
            filename.to_owned()
        } else if let Some(extension) = extension {
            format!("{stem} ({suffix}).{extension}")
        } else {
            format!("{stem} ({suffix})")
        };
        let candidate = trash.join(name);
        if !candidate.exists() {
            break candidate;
        }
        suffix += 1;
    };
    match fs::rename(source, &target) {
        Ok(()) => Ok(()),
        Err(error) if error.raw_os_error() == Some(18) => {
            fs::copy(source, &target)
                .map_err(|copy_error| AppError::io("Failed to copy note to Trash", copy_error))?;
            fs::remove_file(source).map_err(|remove_error| {
                AppError::io(
                    "Failed to remove original note after copying to Trash",
                    remove_error,
                )
            })
        }
        Err(error) => Err(AppError::io("Failed to move note to Trash", error)),
    }
}

#[tauri::command]
pub fn get_vault_info(state: State<'_, VaultState>) -> VaultInfo {
    VaultInfo {
        name: state
            .root()
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned(),
        root_path: state.root().to_string_lossy().into_owned(),
        initial_note_path: INITIAL_NOTE_PATH,
    }
}

#[tauri::command]
pub fn read_note(path: String, state: State<'_, VaultState>) -> Result<NoteDto, AppError> {
    read_note_from_root(&state.root(), &path)
}

#[tauri::command]
pub fn write_note(
    path: String,
    content: String,
    expected_revision: String,
    state: State<'_, VaultState>,
) -> Result<NoteDto, AppError> {
    let previous = fs::read_to_string(resolve_existing(&state.root(), Path::new(&path))?)
        .map_err(|error| AppError::io("Failed to read Markdown note before cleanup", error))?;
    let note = write_note_to_root(
        &state.root(),
        Path::new(&path),
        &content,
        &expected_revision,
    )?;
    index_note(&state, &note)?;
    let media_folder = load_vault_settings(state.settings_path())?.media_folder;
    schedule_orphaned_media_cleanup(
        state.root().to_path_buf(),
        PathBuf::from(media_folder),
        previous,
        content,
    );
    Ok(note)
}

#[tauri::command]
pub fn rename_note(
    path: String,
    name: String,
    expected_revision: String,
    state: State<'_, VaultState>,
    app: AppHandle,
) -> Result<NoteDto, AppError> {
    // The index is kept current by the Vault watcher. Reading this small
    // snapshot avoids a recursive filesystem scan on the title-edit path.
    let old_filename_is_unique = state
        .catalog
        .read()
        .ok()
        .map(|catalog| catalog.filename_is_unique(Path::new(&path).file_name().unwrap_or_default()))
        .unwrap_or(false);
    let (note, old, new) =
        rename_note_from_root(&state.root(), Path::new(&path), &name, &expected_revision)?;
    // Keep search results usable immediately. The background link rewrite
    // replaces this with a complete rebuilt catalog when it finishes.
    if let Ok(mut catalog) = state.catalog.write() {
        catalog.remove(&old);
        catalog.upsert(IndexedNote::from_markdown_with_modified(
            note.path.clone(),
            note.content.clone(),
            note.modified_at_ms,
        ));
    }
    schedule_link_update_after_rename(
        app,
        state.root().to_path_buf(),
        old,
        new,
        old_filename_is_unique,
    );
    Ok(note)
}

#[tauri::command]
pub fn list_vault_tree(state: State<'_, VaultState>) -> Result<Vec<VaultTreeEntry>, AppError> {
    let root = state.root();
    vault_tree_entries(&root, &root)
}

#[tauri::command]
pub fn create_note(
    name: String,
    folder: Option<String>,
    state: State<'_, VaultState>,
) -> Result<NoteDto, AppError> {
    let folder = match folder {
        Some(folder) => folder,
        None => load_vault_settings(state.settings_path())?.new_note_folder,
    };
    let note = create_note_in_folder_from_root(&state.root(), &name, Path::new(&folder))?;
    index_note(&state, &note)?;
    Ok(note)
}

#[tauri::command]
pub fn import_media(
    paths: Vec<String>,
    state: State<'_, VaultState>,
) -> Result<Vec<ImportedMedia>, AppError> {
    if paths.is_empty() {
        return Err(AppError::new(
            "missing_media",
            "Drop at least one media file.",
            false,
        ));
    }
    let folder = load_vault_settings(state.settings_path())?.media_folder;
    paths
        .into_iter()
        .map(|path| import_media_from_path(&state.root(), Path::new(&path), Path::new(&folder)))
        .collect()
}

#[tauri::command]
pub fn duplicate_note(path: String, state: State<'_, VaultState>) -> Result<NoteDto, AppError> {
    let note = duplicate_note_from_root(&state.root(), Path::new(&path))?;
    index_note(&state, &note)?;
    Ok(note)
}

#[tauri::command]
pub fn move_note_to_trash(path: String, state: State<'_, VaultState>) -> Result<(), AppError> {
    move_note_to_trash_from_root(&state.root(), Path::new(&path))?;
    let mut catalog = state.catalog.write().map_err(|_| {
        AppError::new(
            "catalog_unavailable",
            "The Vault search catalog is unavailable.",
            true,
        )
    })?;
    *catalog = VaultCatalog::from_vault(&state.root());
    Ok(())
}

#[tauri::command]
pub fn search_vault(
    query: String,
    limit: Option<usize>,
    state: State<'_, VaultState>,
) -> Result<Vec<SearchHit>, AppError> {
    let catalog = state.catalog.read().map_err(|_| {
        AppError::new(
            "catalog_unavailable",
            "The Vault search catalog is unavailable.",
            true,
        )
    })?;
    Ok(catalog.search(&query, limit.unwrap_or(50).clamp(1, 100)))
}

#[tauri::command]
pub fn query_dataview(
    source: String,
    current_path: String,
    state: State<'_, VaultState>,
) -> Result<TableQueryResult, AppError> {
    reject_unsafe_relative_path(Path::new(&current_path))?;
    let catalog = state.catalog.read().map_err(|_| {
        AppError::new(
            "catalog_unavailable",
            "The Vault search catalog is unavailable.",
            true,
        )
    })?;
    catalog.query_table(&source, &current_path)
}

#[tauri::command]
pub fn resolve_media(
    note_path: String,
    media_path: String,
    state: State<'_, VaultState>,
) -> Result<ResolvedMedia, AppError> {
    if media_path.contains("://") || media_path.starts_with("data:") {
        return Err(AppError::new(
            "remote_media_blocked",
            "Remote media is not enabled.",
            false,
        ));
    }

    let note_relative = Path::new(&note_path);
    reject_unsafe_relative_path(note_relative)?;
    let note_parent = note_relative.parent().unwrap_or_else(|| Path::new(""));
    let media_relative = Path::new(&media_path);

    let canonical = if media_path.starts_with("./") || media_path.starts_with("../") {
        state
            .root()
            .join(note_parent)
            .join(media_relative)
            .canonicalize()
            .map_err(|error| AppError::io("Failed to resolve media", error))?
    } else if media_path.contains('/') || media_path.contains('\\') {
        state
            .root()
            .join(media_relative)
            .canonicalize()
            .map_err(|error| AppError::io("Failed to resolve media", error))?
    } else {
        resolve_unique_vault_filename(&state.root(), &media_path)?
    };

    if !canonical.starts_with(state.root()) || !canonical.is_file() {
        return Err(AppError::new(
            "path_outside_vault",
            "Media path is outside the selected Vault or is not a file.",
            false,
        ));
    }

    Ok(ResolvedMedia {
        vault_path: relative_vault_path(&state.root(), &canonical)?,
        absolute_path: canonical.to_string_lossy().into_owned(),
    })
}

/// Resolves an Obsidian-style bare attachment name across the Vault. A bare
/// name must identify exactly one file; callers must provide a Vault path when
/// duplicates exist rather than relying on an arbitrary traversal order.
fn resolve_unique_vault_filename(root: &Path, filename: &str) -> Result<PathBuf, AppError> {
    let mut matches = Vec::new();
    find_vault_files_named(root, filename, &mut matches);
    match matches.len() {
        0 => Err(AppError::new(
            "media_not_found",
            format!("No Vault file named '{filename}' was found."),
            false,
        )),
        1 => matches.pop().unwrap().canonicalize()
            .map_err(|error| AppError::io("Failed to resolve media", error)),
        _ => Err(AppError::new(
            "ambiguous_media",
            format!(
                "Multiple Vault files are named '{filename}'. Specify the Vault-relative path, for example 'Extra/{filename}'."
            ),
            false,
        )),
    }
}

fn find_vault_files_named(directory: &Path, filename: &str, matches: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(directory) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_symlink() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        if file_type.is_dir() {
            find_vault_files_named(&entry.path(), filename, matches);
        } else if file_type.is_file() && name == filename {
            matches.push(entry.path());
        }
    }
}

fn open_with_default_application(target: &Path) -> Result<(), AppError> {
    #[cfg(target_os = "macos")]
    let mut command = std::process::Command::new("open");
    #[cfg(target_os = "windows")]
    let mut command = {
        let mut command = std::process::Command::new("cmd");
        command.args(["/C", "start", ""]);
        command
    };
    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    let mut command = std::process::Command::new("xdg-open");

    command.arg(target);
    command
        .spawn()
        .map_err(|error| AppError::io("Failed to open link target", error))?;
    Ok(())
}

#[tauri::command]
pub fn open_external_url(url: String) -> Result<(), AppError> {
    if !(url.starts_with("https://") || url.starts_with("http://"))
        || url
            .chars()
            .any(|character| character.is_control() || character.is_whitespace())
    {
        return Err(AppError::new(
            "invalid_external_url",
            "Only valid HTTP(S) URLs can be opened externally.",
            false,
        ));
    }
    open_with_default_application(Path::new(&url))
}

#[tauri::command]
pub fn open_media(
    note_path: String,
    media_path: String,
    state: State<'_, VaultState>,
) -> Result<(), AppError> {
    let media = resolve_media(note_path, media_path, state)?;
    open_with_default_application(Path::new(&media.absolute_path))
}

#[tauri::command]
pub fn open_vault_settings(state: State<'_, VaultState>) -> Result<(), AppError> {
    // Do not parse here: an invalid JSON file must still be openable so the
    // user can fix it in their editor.
    let path = ensure_vault_settings_file(state.settings_path())?;
    open_with_default_application(&path)
}

#[tauri::command]
pub fn choose_vault(app: AppHandle, state: State<'_, VaultState>) -> Result<bool, AppError> {
    let Some(selected) = choose_vault_folder() else {
        return Ok(false);
    };
    save_configured_vault(state.settings_path(), selected)?;
    let root = VaultState::from_configuration(state.settings_path().to_path_buf())
        .map_err(|error| AppError::io("Failed to open the selected Vault", error))?
        .root();
    app.asset_protocol_scope()
        .allow_directory(&root, true)
        .map_err(|error| {
            AppError::new(
                "vault_scope_failed",
                format!("Failed to allow the selected Vault: {error}"),
                true,
            )
        })?;
    state.switch_to(root.clone());
    start_vault_watcher(app.clone(), root).map_err(|error| {
        AppError::new(
            "vault_watch_failed",
            format!("Failed to watch the selected Vault: {error}"),
            true,
        )
    })?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_a_note_inside_the_vault() {
        let temp = tempfile::tempdir().unwrap();
        let inbox = temp.path().join("Inbox");
        fs::create_dir(&inbox).unwrap();
        fs::write(inbox.join("note.md"), "# test").unwrap();

        let resolved = resolve_existing(temp.path(), Path::new("Inbox/note.md")).unwrap();
        assert_eq!(resolved, inbox.join("note.md").canonicalize().unwrap());
    }

    #[test]
    fn resolves_bare_note_links_with_optional_extension_and_heading() {
        let temp = tempfile::tempdir().unwrap();
        let inbox = temp.path().join("Inbox");
        fs::create_dir(&inbox).unwrap();
        let note = inbox.join("260808_test.md");
        fs::write(&note, "# test").unwrap();

        for link in [
            "260808_test",
            "260808_test.md",
            "260808_test#チェックボックス",
        ] {
            assert_eq!(
                resolve_note_link(temp.path(), link).unwrap(),
                note.canonicalize().unwrap(),
            );
        }
    }

    #[test]
    fn rejects_an_ambiguous_bare_note_link() {
        let temp = tempfile::tempdir().unwrap();
        let first = temp.path().join("Inbox");
        let second = temp.path().join("Projects");
        fs::create_dir(&first).unwrap();
        fs::create_dir(&second).unwrap();
        fs::write(first.join("test.md"), "first").unwrap();
        fs::write(second.join("test.md"), "second").unwrap();

        let error = resolve_note_link(temp.path(), "test").unwrap_err();
        assert_eq!(error.code, "ambiguous_note");
    }

    #[test]
    fn resolves_a_unique_bare_attachment_name_anywhere_in_the_vault() {
        let temp = tempfile::tempdir().unwrap();
        let extra = temp.path().join("Extra");
        fs::create_dir(&extra).unwrap();
        let image = extra.join("screenshot.png");
        fs::write(&image, "image").unwrap();

        let resolved = resolve_unique_vault_filename(temp.path(), "screenshot.png").unwrap();
        assert_eq!(resolved, image.canonicalize().unwrap());
    }

    #[test]
    fn rejects_an_ambiguous_bare_attachment_name() {
        let temp = tempfile::tempdir().unwrap();
        let first = temp.path().join("Extra");
        let second = temp.path().join("Archive");
        fs::create_dir(&first).unwrap();
        fs::create_dir(&second).unwrap();
        fs::write(first.join("screenshot.png"), "first").unwrap();
        fs::write(second.join("screenshot.png"), "second").unwrap();

        let error = resolve_unique_vault_filename(temp.path(), "screenshot.png").unwrap_err();
        assert_eq!(error.code, "ambiguous_media");
    }

    #[test]
    fn rejects_parent_traversal() {
        let temp = tempfile::tempdir().unwrap();
        let result = resolve_existing(temp.path(), Path::new("../secret.md"));
        assert_eq!(result.unwrap_err().code, "invalid_path");
    }

    #[cfg(unix)]
    #[test]
    fn rejects_a_symlink_that_leaves_the_vault() {
        use std::os::unix::fs::symlink;

        let vault = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("secret.md"), "secret").unwrap();
        symlink(outside.path(), vault.path().join("escape")).unwrap();

        let result = resolve_existing(vault.path(), Path::new("escape/secret.md"));
        assert_eq!(result.unwrap_err().code, "path_outside_vault");
    }

    #[test]
    fn writes_a_note_when_the_revision_matches() {
        let temp = tempfile::tempdir().unwrap();
        let inbox = temp.path().join("Inbox");
        fs::create_dir(&inbox).unwrap();
        fs::write(inbox.join("note.md"), "before\n").unwrap();
        let revision = revision_for("before\n");

        let note = write_note_to_root(
            temp.path(),
            Path::new("Inbox/note.md"),
            "after\n",
            &revision,
        )
        .unwrap();

        assert_eq!(
            fs::read_to_string(inbox.join("note.md")).unwrap(),
            "after\n"
        );
        assert_eq!(note.content, "after\n");
        assert_eq!(note.revision, revision_for("after\n"));
    }

    #[test]
    fn rejects_a_stale_revision_without_overwriting_the_note() {
        let temp = tempfile::tempdir().unwrap();
        let inbox = temp.path().join("Inbox");
        fs::create_dir(&inbox).unwrap();
        fs::write(inbox.join("note.md"), "changed elsewhere\n").unwrap();

        let error = write_note_to_root(
            temp.path(),
            Path::new("Inbox/note.md"),
            "my edit\n",
            &revision_for("older content\n"),
        )
        .unwrap_err();

        assert_eq!(error.code, "revision_conflict");
        assert_eq!(
            fs::read_to_string(inbox.join("note.md")).unwrap(),
            "changed elsewhere\n"
        );
    }

    #[test]
    fn lists_all_files_without_hidden_entries() {
        let temp = tempfile::tempdir().unwrap();
        fs::create_dir(temp.path().join("Inbox")).unwrap();
        fs::create_dir(temp.path().join(".obsidian")).unwrap();
        fs::write(temp.path().join("Inbox/note.md"), "# note").unwrap();
        fs::write(temp.path().join("readme.txt"), "ignore").unwrap();

        let entries = vault_tree_entries(temp.path(), temp.path()).unwrap();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].name, "Inbox");
        assert_eq!(entries[0].children[0].path, "Inbox/note.md");
        assert_eq!(entries[1].name, "readme.txt");
        assert_eq!(entries[1].kind, "file");
    }

    #[test]
    fn searches_name_body_frontmatter_and_tags_from_the_memory_catalog() {
        let mut catalog = VaultCatalog::default();
        catalog.upsert(IndexedNote::from_markdown(
            "Inbox/Launch notes.md".to_owned(),
            "---\ntags: [notes, launch]\nProject: '[[Cannes]]'\n---\nThe presentation schedule is ready.".to_owned(),
        ));
        catalog.upsert(IndexedNote::from_markdown(
            "Inbox/Unrelated.md".to_owned(),
            "---\ntags:\n  - archive\n---\nNothing to see here.".to_owned(),
        ));

        assert_eq!(
            catalog.search("launch", 10)[0].path,
            "Inbox/Launch notes.md"
        );
        assert_eq!(
            catalog.search("Cannes", 10)[0].path,
            "Inbox/Launch notes.md"
        );
        assert_eq!(
            catalog.search("presentation", 10)[0].path,
            "Inbox/Launch notes.md"
        );
        assert_eq!(catalog.search("archive", 10)[0].path, "Inbox/Unrelated.md");
    }

    #[test]
    fn evaluates_a_minimal_dataview_table_query() {
        let mut catalog = VaultCatalog::default();
        catalog.upsert(IndexedNote::from_markdown(
            "Projects/Cannes.md".to_owned(),
            "---\ntags: [project]\ndate: 2026-08-01\n---\nProject root".to_owned(),
        ));
        catalog.upsert(IndexedNote::from_markdown(
            "Inbox/Later.md".to_owned(),
            "---\ntags: [notes]\nProject: \"[[Cannes]]\"\ndate: 2026-08-12\n---\nLater note"
                .to_owned(),
        ));
        catalog.upsert(IndexedNote::from_markdown(
            "Inbox/Earlier.md".to_owned(),
            "---\ntags: [notes]\nProject: \"[[Cannes]]\"\ndate: 2026-08-10\n---\nEarlier note"
                .to_owned(),
        ));

        let result = catalog.query_table(
            "table without id file.link as \"Note\", date\nfrom #notes\nwhere Project = this.file.link\nsort date desc",
            "Projects/Cannes.md",
        ).unwrap();

        assert_eq!(result.headers, vec!["Note", "date"]);
        assert_eq!(
            result.rows,
            vec![
                vec!["[[Later]]".to_owned(), "2026-08-12".to_owned()],
                vec!["[[Earlier]]".to_owned(), "2026-08-10".to_owned()],
            ]
        );
    }

    #[test]
    fn defaults_a_bare_dataview_table_to_the_file_link() {
        let mut catalog = VaultCatalog::default();
        catalog.upsert(IndexedNote::from_markdown(
            "Inbox/Note.md".to_owned(),
            "---\ntags: [notes]\n---\nBody".to_owned(),
        ));

        let result = catalog
            .query_table("table\nfrom #notes\nsort file.name", "Inbox/Note.md")
            .unwrap();

        assert_eq!(result.headers, vec!["File"]);
        assert_eq!(result.rows, vec![vec!["[[Note]]"]]);
    }

    #[test]
    fn matches_wiki_links_across_unicode_normalization_forms() {
        let mut catalog = VaultCatalog::default();
        catalog.upsert(IndexedNote::from_markdown(
            "Projects/Obsidian練習プロジェクト.md".to_owned(),
            "---\ntags: [project]\n---".to_owned(),
        ));
        catalog.upsert(IndexedNote::from_markdown_with_modified(
            "Inbox/Practice.md".to_owned(),
            "---\ntags: [notes]\nProject: \"[[Obsidian練習プロジェクト]]\"\n---".to_owned(),
            1_740_000_000_000,
        ));

        let result = catalog.query_table(
            "table file.mtime\nfrom #notes\nwhere Project = this.file.link\nsort file.mtime desc",
            "Projects/Obsidian練習プロジェクト.md",
        ).unwrap();

        assert_eq!(result.rows.len(), 1);
        assert_eq!(result.headers, vec!["File", "file.mtime"]);
        assert_eq!(result.rows[0][0], "[[Practice]]");
        assert!(!result.rows[0][1].is_empty());
    }

    #[test]
    fn creates_new_notes_directly_inside_inbox() {
        let temp = tempfile::tempdir().unwrap();
        fs::create_dir(temp.path().join("Inbox")).unwrap();

        let note = create_note_in_folder_from_root(
            temp.path(),
            "New note",
            Path::new(DEFAULT_NEW_NOTE_FOLDER),
        )
        .unwrap();
        assert_eq!(note.path, "Inbox/New note.md");
        assert_eq!(note.content, "");
        assert!(temp.path().join("Inbox/New note.md").is_file());
    }

    #[test]
    fn creates_new_notes_in_the_folder_from_global_settings() {
        let temp = tempfile::tempdir().unwrap();
        fs::create_dir(temp.path().join("Projects")).unwrap();
        let settings_path = temp.path().join(SETTINGS_FILE);
        fs::write(&settings_path, "{\"newNoteFolder\": \"Projects\"}").unwrap();

        let settings = load_vault_settings(&settings_path).unwrap();
        let note = create_note_in_folder_from_root(
            temp.path(),
            "Roadmap",
            Path::new(&settings.new_note_folder),
        )
        .unwrap();

        assert_eq!(note.path, "Projects/Roadmap.md");
        assert!(temp.path().join("Projects/Roadmap.md").is_file());
    }

    #[test]
    fn creates_a_default_settings_file_when_one_does_not_exist() {
        let temp = tempfile::tempdir().unwrap();

        let path = ensure_vault_settings_file(&temp.path().join(SETTINGS_FILE)).unwrap();

        assert_eq!(path, temp.path().join(SETTINGS_FILE));
        assert_eq!(
            fs::read_to_string(path).unwrap(),
            "{\n  \"vaultPath\": null,\n  \"newNoteFolder\": \"Inbox\",\n  \"mediaFolder\": \"Extra\",\n  \"theme\": \"dark\"\n}\n",
        );
    }

    #[test]
    fn loads_the_light_theme_from_global_settings() {
        let temp = tempfile::tempdir().unwrap();
        let settings_path = temp.path().join(SETTINGS_FILE);
        fs::write(&settings_path, "{\"theme\": \"light\"}").unwrap();

        assert!(matches!(
            load_vault_settings(&settings_path).unwrap().theme,
            Theme::Light
        ));
    }

    #[test]
    fn imports_media_into_the_configured_folder_with_note_style_collision_names() {
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("outside.png");
        fs::write(&source, "first").unwrap();
        let media_folder = temp.path().join("Assets");
        fs::create_dir(&media_folder).unwrap();
        fs::write(media_folder.join("outside.png"), "existing").unwrap();
        let timestamped = timestamped_stem("outside");
        fs::write(
            media_folder.join(format!("{timestamped}.png")),
            "existing timestamp",
        )
        .unwrap();

        let imported = import_media_from_path(temp.path(), &source, Path::new("Assets")).unwrap();

        assert_eq!(imported.path, format!("Assets/{timestamped} (2).png"));
        assert_eq!(
            fs::read_to_string(temp.path().join(imported.path)).unwrap(),
            "first"
        );
    }

    #[test]
    fn keeps_a_removed_embed_when_another_markdown_file_still_references_media() {
        let temp = tempfile::tempdir().unwrap();
        let extra = temp.path().join("Extra");
        fs::create_dir(&extra).unwrap();
        let media = extra.join("diagram.png");
        fs::write(&media, "image").unwrap();
        fs::write(temp.path().join("first.md"), "removed here").unwrap();
        fs::write(temp.path().join("second.md"), "[[Extra/diagram.png]]").unwrap();

        assert!(media_is_referenced(temp.path(), &media));
        assert!(removed_media_candidates(
            temp.path(),
            Path::new("Extra"),
            "![[Extra/diagram.png]]",
            "removed here",
        )
        .contains(&media.canonicalize().unwrap()));
    }

    #[test]
    fn recognizes_when_no_markdown_file_references_removed_media() {
        let temp = tempfile::tempdir().unwrap();
        let extra = temp.path().join("Extra");
        fs::create_dir(&extra).unwrap();
        let media = extra.join("voice.mp3");
        fs::write(&media, "audio").unwrap();
        fs::write(temp.path().join("note.md"), "no media").unwrap();

        assert!(!media_is_referenced(temp.path(), &media));
    }

    #[test]
    fn duplicates_a_note_next_to_its_source_with_a_unique_name() {
        let temp = tempfile::tempdir().unwrap();
        let inbox = temp.path().join("Inbox");
        fs::create_dir(&inbox).unwrap();
        fs::write(inbox.join("note.md"), "content\n").unwrap();
        fs::write(inbox.join("note copy.md"), "existing\n").unwrap();

        let duplicate = duplicate_note_from_root(temp.path(), Path::new("Inbox/note.md")).unwrap();
        assert_eq!(duplicate.path, "Inbox/note copy 2.md");
        assert_eq!(duplicate.content, "content\n");
    }

    #[test]
    fn moves_a_note_to_the_trash_directory_without_deleting_it() {
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("note.md");
        let trash = temp.path().join("Trash");
        fs::write(&source, "content\n").unwrap();

        move_file_to_trash_dir(&source, &trash).unwrap();

        assert!(!source.exists());
        assert_eq!(
            fs::read_to_string(trash.join("note.md")).unwrap(),
            "content\n"
        );
    }

    #[test]
    fn suffixes_colliding_inbox_note_names() {
        let temp = tempfile::tempdir().unwrap();
        let inbox = temp.path().join("Inbox");
        fs::create_dir(&inbox).unwrap();
        let timestamped = timestamped_stem("議事録");
        fs::write(inbox.join("議事録.md"), "").unwrap();
        fs::write(inbox.join(format!("{timestamped}.md")), "").unwrap();

        let note = create_note_in_folder_from_root(
            temp.path(),
            "議事録",
            Path::new(DEFAULT_NEW_NOTE_FOLDER),
        )
        .unwrap();
        assert_eq!(note.path, format!("Inbox/{timestamped} (2).md"));
        assert_eq!(note.content, "");
        assert!(inbox.join(format!("{timestamped} (2).md")).is_file());
    }

    #[test]
    fn suffixes_colliding_renamed_note_names() {
        let temp = tempfile::tempdir().unwrap();
        let inbox = temp.path().join("Inbox");
        fs::create_dir(&inbox).unwrap();
        fs::write(inbox.join("source.md"), "body\n").unwrap();
        let timestamped = timestamped_stem("議事録");
        fs::write(inbox.join("議事録.md"), "other\n").unwrap();
        fs::write(
            inbox.join(format!("{timestamped}.md")),
            "other timestamped\n",
        )
        .unwrap();

        let (note, ..) = rename_note_from_root(
            temp.path(),
            Path::new("Inbox/source.md"),
            "議事録",
            &revision_for("body\n"),
        )
        .unwrap();
        assert_eq!(note.path, format!("Inbox/{timestamped} (2).md"));
        assert!(!inbox.join("source.md").exists());
        assert_eq!(
            fs::read_to_string(inbox.join(format!("{timestamped} (2).md"))).unwrap(),
            "body\n"
        );
    }

    #[test]
    fn renaming_a_note_updates_wiki_links_and_heading_links_across_the_vault() {
        let temp = tempfile::tempdir().unwrap();
        let inbox = temp.path().join("Inbox");
        let projects = temp.path().join("Projects");
        fs::create_dir(&inbox).unwrap();
        fs::create_dir(&projects).unwrap();
        fs::write(inbox.join("Target.md"), "# Target\n").unwrap();
        fs::write(
            projects.join("References.md"),
            "[[Target]]\n![[Target#Details]]\n[[Inbox/Target|custom]]\n[[Inbox/Target.md#Details]]\n[[Unrelated]]\n",
        ).unwrap();

        rename_note_from_root(
            temp.path(),
            Path::new("Inbox/Target.md"),
            "Renamed",
            &revision_for("# Target\n"),
        )
        .unwrap();
        rewrite_wiki_links_for_rename(temp.path(), "Inbox/Target.md", "Inbox/Renamed.md", true)
            .unwrap();

        assert_eq!(
            fs::read_to_string(projects.join("References.md")).unwrap(),
            "[[Renamed]]\n![[Renamed#Details]]\n[[Inbox/Renamed|custom]]\n[[Inbox/Renamed.md#Details]]\n[[Unrelated]]\n",
        );
    }
}
