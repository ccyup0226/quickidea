use crate::models::{DbColumnInfo, DbQueryResult, DbTableInfo};
use crate::workspace::{list_workspace_files, resolve_safe_path, to_rel_path};
use anyhow::{anyhow, Result};
use rusqlite::{types::ValueRef, Connection};
use std::path::Path;
use std::time::Instant;

/// Auto-discover SQLite database files inside the workspace (zero manual driver plugins!).
pub fn discover_sqlite_databases(root: &Path) -> Vec<String> {
    list_workspace_files(root)
        .into_iter()
        .filter(|p| {
            matches!(
                p.extension().and_then(|e| e.to_str()).map(|s| s.to_lowercase()).as_deref(),
                Some("db" | "sqlite" | "sqlite3")
            )
        })
        .map(|p| to_rel_path(root, &p))
        .collect()
}

/// Fast depth-capped SQLite discovery used before background workspace indexing finishes.
pub fn discover_sqlite_databases_shallow(root: &Path) -> Vec<String> {
    let mut out = Vec::new();
    let walker = ignore::WalkBuilder::new(root)
        .max_depth(Some(3))
        .hidden(false)
        .git_ignore(true)
        .filter_entry(|e| {
            if let Some(name) = e.file_name().to_str() {
                if e.file_type().map(|t| t.is_dir()).unwrap_or(false)
                    && crate::workspace::should_skip_dir(name)
                {
                    return false;
                }
            }
            true
        })
        .build();
    for entry in walker.flatten() {
        if entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
            let p = entry.path();
            if matches!(
                p.extension().and_then(|e| e.to_str()).map(|s| s.to_lowercase()).as_deref(),
                Some("db" | "sqlite" | "sqlite3")
            ) {
                out.push(to_rel_path(root, p));
            }
        }
    }
    out
}

pub fn inspect_sqlite_schema(root: &Path, db_rel_path: &str) -> Result<Vec<DbTableInfo>> {
    let full = resolve_safe_path(root, db_rel_path)?;
    if !full.exists() {
        return Err(anyhow!("Database file not found: {}", db_rel_path));
    }
    let conn = Connection::open(&full)?;
    let mut stmt = conn.prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )?;
    let table_names: Vec<String> = stmt
        .query_map([], |row| row.get::<_, String>(0))?
        .filter_map(|r| r.ok())
        .collect();

    let mut tables = Vec::new();
    for tname in table_names {
        let safe_ident = tname.replace('"', "\"\"");
        let count_sql = format!("SELECT COUNT(*) FROM \"{}\"", safe_ident);
        let row_count: i64 = conn
            .query_row(&count_sql, [], |r| r.get(0))
            .unwrap_or(0);

        let pragma_sql = format!("PRAGMA table_info(\"{}\")", safe_ident);
        let mut p_stmt = conn.prepare(&pragma_sql)?;
        let columns: Vec<DbColumnInfo> = p_stmt
            .query_map([], |row| {
                Ok(DbColumnInfo {
                    name: row.get::<_, String>(1)?,
                    col_type: row.get::<_, String>(2)?,
                    not_null: row.get::<_, i32>(3)? != 0,
                    primary_key: row.get::<_, i32>(5)? != 0,
                })
            })?
            .filter_map(|r| r.ok())
            .collect();

        tables.push(DbTableInfo {
            name: tname,
            row_count,
            columns,
        });
    }
    Ok(tables)
}

pub fn execute_sqlite_query(root: &Path, db_rel_path: &str, sql: &str) -> Result<DbQueryResult> {
    let full = resolve_safe_path(root, db_rel_path)?;
    let conn = Connection::open(&full)?;
    let started = Instant::now();
    let trimmed = sql.trim();
    if trimmed.is_empty() {
        return Err(anyhow!("SQL query is empty"));
    }

    let upper = trimmed.to_uppercase();
    let is_select = upper.starts_with("SELECT")
        || upper.starts_with("PRAGMA")
        || upper.starts_with("WITH")
        || upper.starts_with("EXPLAIN");

    if is_select {
        let mut stmt = conn.prepare(trimmed)?;
        let columns: Vec<String> = stmt
            .column_names()
            .into_iter()
            .map(|s| s.to_string())
            .collect();
        let col_count = columns.len();
        let mut rows_out = Vec::new();
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let mut vals = Vec::with_capacity(col_count);
            for i in 0..col_count {
                let v = match row.get_ref(i)? {
                    ValueRef::Null => serde_json::Value::Null,
                    ValueRef::Integer(n) => serde_json::json!(n),
                    ValueRef::Real(f) => serde_json::json!(f),
                    ValueRef::Text(bytes) => {
                        serde_json::json!(String::from_utf8_lossy(bytes).to_string())
                    }
                    ValueRef::Blob(b) => serde_json::json!(format!("<blob {} bytes>", b.len())),
                };
                vals.push(v);
            }
            rows_out.push(vals);
            if rows_out.len() >= 500 {
                break;
            }
        }
        Ok(DbQueryResult {
            columns,
            rows_affected: rows_out.len(),
            rows: rows_out,
            duration_ms: started.elapsed().as_millis() as u64,
        })
    } else {
        let affected = conn.execute(trimmed, [])?;
        Ok(DbQueryResult {
            columns: vec!["result".to_string()],
            rows: vec![vec![serde_json::json!(format!("OK ({} rows affected)", affected))]],
            rows_affected: affected,
            duration_ms: started.elapsed().as_millis() as u64,
        })
    }
}
