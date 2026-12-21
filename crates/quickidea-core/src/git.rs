use crate::models::{
    GitBlameInfo, GitCommitInfo, GitFileChange, GitLineDiff, GitStatusResponse,
};
use anyhow::{anyhow, Result};
use regex::Regex;
use std::collections::HashMap;
use std::path::Path;

pub fn has_git_repo(root: &Path) -> bool {
    let mut cur = Some(root);
    while let Some(dir) = cur {
        if dir.join(".git").exists() {
            return true;
        }
        cur = dir.parent();
    }
    false
}

fn run_git(root: &Path, args: &[&str]) -> Result<String> {
    if !has_git_repo(root) {
        return Err(anyhow!("not a git repository"));
    }
    let out = crate::project::std_command_no_window("git")
        .current_dir(root)
        .args(args)
        .output()?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).to_string())
    } else {
        Err(anyhow!(
            "{}",
            String::from_utf8_lossy(&out.stderr).trim()
        ))
    }
}

pub fn git_file_status_map(root: &Path) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let Ok(out) = run_git(root, &["status", "--porcelain=v1"]) else {
        return map;
    };
    for line in out.lines() {
        if line.len() < 4 {
            continue;
        }
        let x = line.chars().next().unwrap_or(' ');
        let y = line.chars().nth(1).unwrap_or(' ');
        let path = line[3..].trim().trim_matches('"').to_string();
        let status = if x == '?' || y == '?' {
            "?"
        } else if x == 'A' || y == 'A' {
            "A"
        } else if x == 'D' || y == 'D' {
            "D"
        } else {
            "M"
        };
        map.insert(path, status.to_string());
    }
    map
}

pub fn git_status(root: &Path) -> GitStatusResponse {
    let is_repo = run_git(root, &["rev-parse", "--is-inside-work-tree"])
        .map(|s| s.trim() == "true")
        .unwrap_or(false);

    if !is_repo {
        return GitStatusResponse {
            is_repo: false,
            branch: "no-git".to_string(),
            branches: vec![],
            changes: vec![],
            recent_commits: vec![],
        };
    }

    let branch = run_git(root, &["rev-parse", "--abbrev-ref", "HEAD"])
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|_| "main".to_string());

    let branches = run_git(root, &["branch", "--format=%(refname:short)"])
        .map(|s| s.lines().map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect())
        .unwrap_or_default();

    let mut changes = Vec::new();
    if let Ok(porcelain) = run_git(root, &["status", "--porcelain=v1"]) {
        for line in porcelain.lines() {
            if line.len() < 4 {
                continue;
            }
            let x = line.chars().next().unwrap_or(' ');
            let y = line.chars().nth(1).unwrap_or(' ');
            let path = line[3..].trim().trim_matches('"').to_string();
            if x != ' ' && x != '?' {
                changes.push(GitFileChange {
                    path: path.clone(),
                    status: x.to_string(),
                    staged: true,
                });
            }
            if y != ' ' {
                changes.push(GitFileChange {
                    path,
                    status: if y == '?' { "?".to_string() } else { y.to_string() },
                    staged: false,
                });
            }
        }
    }

    let mut recent_commits = Vec::new();
    if let Ok(log) = run_git(
        root,
        &["log", "-n", "25", "--pretty=format:%H|%h|%an|%ar|%s"],
    ) {
        for line in log.lines() {
            let parts: Vec<&str> = line.splitn(5, '|').collect();
            if parts.len() == 5 {
                recent_commits.push(GitCommitInfo {
                    hash: parts[0].to_string(),
                    short_hash: parts[1].to_string(),
                    author: parts[2].to_string(),
                    relative_date: parts[3].to_string(),
                    message: parts[4].to_string(),
                });
            }
        }
    }

    GitStatusResponse {
        is_repo: true,
        branch,
        branches,
        changes,
        recent_commits,
    }
}

pub fn git_diff(root: &Path, rel_path: Option<&str>, staged: bool) -> Result<String> {
    let mut args = vec!["diff"];
    if staged {
        args.push("--cached");
    }
    if let Some(p) = rel_path {
        if !p.is_empty() {
            args.push("--");
            args.push(p);
        }
    }
    run_git(root, &args)
}

/// Compute line-level diff markers for editor gutter (green=added, blue=modified, red=deleted).
pub fn git_line_diffs(root: &Path, rel_path: &str) -> Vec<GitLineDiff> {
    let mut markers = Vec::new();
    let Ok(diff) = run_git(root, &["diff", "-U0", "--", rel_path]) else {
        return markers;
    };
    let Ok(hunk_re) = Regex::new(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@") else {
        return markers;
    };
    for line in diff.lines() {
        if let Some(cap) = hunk_re.captures(line) {
            let old_count: usize = cap.get(2).and_then(|m| m.as_str().parse().ok()).unwrap_or(1);
            let new_start: usize = cap[3].parse().unwrap_or(1);
            let new_count: usize = cap.get(4).and_then(|m| m.as_str().parse().ok()).unwrap_or(1);

            if new_count == 0 {
                markers.push(GitLineDiff {
                    line: new_start.max(1),
                    kind: "deleted".to_string(),
                });
            } else {
                let kind = if old_count == 0 { "added" } else { "modified" };
                for l in new_start..(new_start + new_count) {
                    markers.push(GitLineDiff {
                        line: l,
                        kind: kind.to_string(),
                    });
                }
            }
        }
    }
    markers
}

/// Built-in inline Git Blame for a specific line (replaces GitToolBox / GitLens plugin!).
pub fn git_blame_line(root: &Path, rel_path: &str, line: usize) -> Option<GitBlameInfo> {
    let range = format!("{},{}", line, line);
    let out = run_git(root, &["blame", "-L", &range, "--porcelain", "--", rel_path]).ok()?;
    let mut hash = String::new();
    let mut author = String::new();
    let mut summary = String::new();
    let mut timestamp: i64 = 0;

    for (idx, l) in out.lines().enumerate() {
        if idx == 0 {
            hash = l.split_whitespace().next().unwrap_or("").chars().take(7).collect();
        } else if let Some(v) = l.strip_prefix("author ") {
            author = v.trim().to_string();
        } else if let Some(v) = l.strip_prefix("author-time ") {
            timestamp = v.trim().parse().unwrap_or(0);
        } else if let Some(v) = l.strip_prefix("summary ") {
            summary = v.trim().to_string();
        }
    }

    if author.is_empty() {
        return None;
    }

    let date = if hash == "0000000" {
        "Uncommitted".to_string()
    } else if timestamp > 0 {
        chrono::DateTime::from_timestamp(timestamp, 0)
            .map(|dt| dt.format("%Y-%m-%d").to_string())
            .unwrap_or_default()
    } else {
        String::new()
    };

    Some(GitBlameInfo {
        line,
        commit_hash: hash,
        author,
        date,
        summary,
    })
}

pub fn git_stage(root: &Path, paths: &[String]) -> Result<String> {
    let mut args: Vec<&str> = vec!["add"];
    if paths.is_empty() {
        args.push("-A");
    } else {
        for p in paths {
            args.push(p.as_str());
        }
    }
    run_git(root, &args)
}

pub fn git_unstage(root: &Path, paths: &[String]) -> Result<String> {
    let mut args: Vec<&str> = vec!["reset", "HEAD", "--"];
    for p in paths {
        args.push(p.as_str());
    }
    run_git(root, &args)
}

pub fn git_commit(root: &Path, message: &str) -> Result<String> {
    if message.trim().is_empty() {
        return Err(anyhow!("Commit message cannot be empty"));
    }
    run_git(root, &["commit", "-m", message])
}

pub fn git_checkout(root: &Path, branch: &str) -> Result<String> {
    run_git(root, &["checkout", branch])
}
