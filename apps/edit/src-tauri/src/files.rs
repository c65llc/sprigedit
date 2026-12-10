//! File grants are created by native dialogs, never from renderer-supplied paths.
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use std::{
    collections::HashMap,
    fs,
    io::Write,
    path::{Component, Path, PathBuf},
    sync::Mutex,
};

const LIMIT: u64 = 8 * 1024 * 1024;
#[derive(Clone)]
struct Grant {
    path: PathBuf,
    root: PathBuf,
}
#[derive(Default)]
pub struct Files {
    grants: Mutex<HashMap<String, Grant>>,
}
#[derive(Clone, Serialize)]
pub struct Entry {
    id: String,
    name: String,
    path: String,
}
#[derive(Serialize)]
pub struct Opened {
    entry: Entry,
    text: String,
}
fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn name(path: &Path) -> String {
    path.file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned()
}

impl Files {
    fn grant(&self, path: PathBuf, root: PathBuf, display: String) -> Result<Entry, String> {
        let mut grants = self.grants.lock().map_err(error)?;
        let id = grants
            .iter()
            .find(|(_, g)| g.path == path)
            .map(|(id, _)| id.clone())
            .unwrap_or_else(|| format!("file-{}", grants.len() + 1));
        let entry = Entry {
            id: id.clone(),
            name: name(&path),
            path: display,
        };
        grants.insert(id, Grant { path, root });
        Ok(entry)
    }
    fn get(&self, id: &str) -> Result<Grant, String> {
        let grant = self
            .grants
            .lock()
            .map_err(error)?
            .get(id)
            .cloned()
            .ok_or("Reopen this document to reconnect it. Your recovered text is retained.")?;
        let canonical = fs::canonicalize(&grant.path).map_err(error)?;
        if canonical != grant.path || !canonical.starts_with(&grant.root) {
            return Err("The file location changed. Reopen it before saving.".into());
        }
        Ok(grant)
    }
    pub fn read(&self, id: &str) -> Result<String, String> {
        read_text(&self.get(id)?.path)
    }
    pub fn open(&self, path: PathBuf) -> Result<Opened, String> {
        let path = fs::canonicalize(path).map_err(error)?;
        let text = read_text(&path)?;
        let root = path.parent().ok_or("No containing directory")?.to_owned();
        let entry = self.grant(path.clone(), root, name(&path))?;
        Ok(Opened { entry, text })
    }
    pub fn folder(&self, root: PathBuf) -> Result<Vec<Entry>, String> {
        let root = fs::canonicalize(root).map_err(error)?;
        let mut paths = vec![];
        collect(&root, &mut paths, 0)?;
        paths.sort();
        paths
            .into_iter()
            .map(|path| {
                let display = path
                    .strip_prefix(&root)
                    .map_err(error)?
                    .to_string_lossy()
                    .into_owned();
                self.grant(path, root.clone(), display)
            })
            .collect()
    }
    pub fn write(&self, id: &str, text: &str, expected: &str) -> Result<Entry, String> {
        let grant = self.get(id)?;
        atomic_write(&grant.path, text, Some(expected))?;
        self.grant(grant.path.clone(), grant.root, name(&grant.path))
    }
    pub fn save_as(&self, path: PathBuf, text: &str) -> Result<Entry, String> {
        let parent =
            fs::canonicalize(path.parent().ok_or("No containing directory")?).map_err(error)?;
        let path = parent.join(path.file_name().ok_or("No file name")?);
        if fs::symlink_metadata(&path).is_ok_and(|m| m.file_type().is_symlink()) {
            return Err("Choose a regular file, not a symbolic link.".into());
        }
        let expected = if path.exists() {
            Some(read_text(&path)?)
        } else {
            None
        };
        atomic_write(&path, text, expected.as_deref())?;
        self.grant(path.clone(), parent, name(&path))
    }
    pub fn asset(&self, id: &str, relative: &str) -> Result<String, String> {
        let grant = self.get(id)?;
        let decoded = percent_encoding::percent_decode_str(relative)
            .decode_utf8()
            .map_err(error)?;
        let relative = Path::new(decoded.as_ref());
        if relative
            .components()
            .any(|c| !matches!(c, Component::Normal(_) | Component::CurDir))
        {
            return Err("Images must use a relative path inside the document folder.".into());
        }
        let path = fs::canonicalize(
            grant
                .path
                .parent()
                .ok_or("No containing directory")?
                .join(relative),
        )
        .map_err(error)?;
        if !path.starts_with(&grant.root) {
            return Err("Image is outside the approved folder.".into());
        }
        let mime = match path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase()
            .as_str()
        {
            "png" => "image/png",
            "jpg" | "jpeg" => "image/jpeg",
            "gif" => "image/gif",
            "webp" => "image/webp",
            "avif" => "image/avif",
            _ => return Err("Unsupported image type".into()),
        };
        if fs::metadata(&path).map_err(error)?.len() > LIMIT {
            return Err("Image is larger than 8 MB".into());
        }
        Ok(format!(
            "data:{mime};base64,{}",
            STANDARD.encode(fs::read(path).map_err(error)?)
        ))
    }
}
fn read_text(path: &Path) -> Result<String, String> {
    if fs::metadata(path).map_err(error)?.len() > LIMIT {
        return Err("Document is larger than 8 MB".into());
    }
    let text = fs::read_to_string(path).map_err(error)?;
    if text.contains('\0') {
        return Err("Choose a Markdown or text file, not a binary file.".into());
    }
    Ok(text)
}
fn collect(dir: &Path, paths: &mut Vec<PathBuf>, depth: usize) -> Result<(), String> {
    if depth > 20 {
        return Ok(());
    }
    for item in fs::read_dir(dir).map_err(error)? {
        let item = item.map_err(error)?;
        if item.file_name().to_string_lossy().starts_with('.') {
            continue;
        }
        let kind = item.file_type().map_err(error)?;
        if kind.is_symlink() {
            continue;
        }
        if kind.is_dir() {
            collect(&item.path(), paths, depth + 1)?;
        } else if kind.is_file()
            && matches!(
                item.path()
                    .extension()
                    .and_then(|s| s.to_str())
                    .unwrap_or("")
                    .to_ascii_lowercase()
                    .as_str(),
                "md" | "markdown" | "mdown" | "txt"
            )
        {
            if paths.len() >= 2000 {
                return Err("Choose a smaller folder (maximum 2,000 documents).".into());
            }
            paths.push(fs::canonicalize(item.path()).map_err(error)?);
        }
    }
    Ok(())
}
fn atomic_write(path: &Path, text: &str, expected: Option<&str>) -> Result<(), String> {
    if text.len() as u64 > LIMIT {
        return Err("Document is larger than 8 MB".into());
    }
    let check = || -> Result<(), String> {
        match expected {
            Some(expected) if read_text(path)? != expected => Err("This file changed outside Sprig Edit. Use Save as to preserve your edits, or reopen it.".into()),
            None if path.exists() => Err("The destination was created meanwhile. Choose Save as again.".into()),
            _ => Ok(()),
        }
    };
    check()?;
    let mut temp = tempfile::NamedTempFile::new_in(path.parent().ok_or("No containing directory")?)
        .map_err(error)?;
    if let Ok(metadata) = fs::metadata(path) {
        temp.as_file()
            .set_permissions(metadata.permissions())
            .map_err(error)?;
    }
    temp.write_all(text.as_bytes()).map_err(error)?;
    temp.as_file().sync_all().map_err(error)?;
    check()?;
    temp.persist(path).map_err(error)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn refuses_ungranted_access_and_external_changes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("note.md");
        fs::write(&path, "first").unwrap();
        let files = Files::default();
        assert!(files.read("invented").is_err());
        let doc = files.open(path.clone()).unwrap();
        fs::write(&path, "external").unwrap();
        assert!(files.write(&doc.entry.id, "mine", "first").is_err());
        assert_eq!(fs::read_to_string(path).unwrap(), "external");
    }
    #[test]
    fn replaces_acknowledged_file_and_preserves_unicode() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("café.md");
        let files = Files::default();
        let entry = files.save_as(path, "hello").unwrap();
        files.write(&entry.id, "👋 world", "hello").unwrap();
        assert_eq!(files.read(&entry.id).unwrap(), "👋 world");
        assert!(files.asset(&entry.id, "../secret.png").is_err());
        assert!(files.asset(&entry.id, "%2e%2e/secret.png").is_err());
    }
    #[cfg(unix)]
    #[test]
    fn refuses_replaced_symlink() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("note.md");
        let other = dir.path().join("other.md");
        fs::write(&path, "first").unwrap();
        fs::write(&other, "private").unwrap();
        let files = Files::default();
        let doc = files.open(path.clone()).unwrap();
        fs::remove_file(&path).unwrap();
        symlink(&other, &path).unwrap();
        assert!(files.write(&doc.entry.id, "overwrite", "first").is_err());
        assert_eq!(fs::read_to_string(other).unwrap(), "private");
    }
}
