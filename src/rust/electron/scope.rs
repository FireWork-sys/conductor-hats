//! Select the native data source without crossing application databases.

use std::path::PathBuf;

use super::identity;

/// The native server identifies the data source for CLI calls and agents.
/// A terminal mobile listener also carries the exact database it adopted.
pub fn native_identifier() -> Option<&'static str> {
    match std::env::var("CONDUCTOR_APP_IDENTIFIER").as_deref() {
        Ok(identity::COPY_ID) => Some(identity::COPY_ID),
        Ok("com.conductor.app") => Some("com.conductor.app"),
        _ => None,
    }
}

/// The Electron native runner exports CONDUCTOR_DB_PATH, while Hats has
/// historically supported CONDUCTOR_DB. Contradictory sources are not safe.
pub(crate) fn configured_database() -> Result<Option<PathBuf>, ()> {
    let explicit = std::env::var_os("CONDUCTOR_DB").map(PathBuf::from);
    let vendor = std::env::var_os("CONDUCTOR_DB_PATH").map(PathBuf::from);
    if matches!((&explicit, &vendor), (Some(a), Some(b)) if a != b) {
        return Err(());
    }
    Ok(explicit.or(vendor))
}

pub fn scoped_identifier() -> Option<&'static str> {
    native_identifier().or_else(|| {
        let db = configured_database().ok()?;
        let dir = std::env::var_os("CONDUCTOR_APP_DATA_DIR").map(PathBuf::from);
        [identity::COPY_ID, "com.conductor.app"]
            .into_iter()
            .find(|id| {
                if let Some(db) = &db {
                    *db == data_dir(id).join("conductor.db")
                } else {
                    dir.as_ref() == Some(&data_dir(id))
                }
            })
    })
}

fn data_dir(id: &str) -> PathBuf {
    crate::paths::home()
        .join("Library/Application Support")
        .join(id)
}

pub fn copy_database() -> Option<PathBuf> {
    scoped_identifier().map(|id| data_dir(id).join("conductor.db"))
}

pub fn isolated_scope() -> bool {
    scoped_identifier() == Some(identity::COPY_ID)
}
