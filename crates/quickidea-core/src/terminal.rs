use anyhow::{anyhow, Result};
use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::Path;
use std::sync::{Arc, Mutex as StdMutex};
use tokio::sync::{broadcast, Mutex};
use uuid::Uuid;

pub struct TerminalSession {
    pub id: String,
    pub tx: broadcast::Sender<String>,
    writer: Arc<StdMutex<Box<dyn Write + Send>>>,
    master: Arc<StdMutex<Box<dyn MasterPty + Send>>>,
}

impl TerminalSession {
    pub fn write_input(&self, data: &str) -> Result<()> {
        let mut w = self
            .writer
            .lock()
            .map_err(|_| anyhow!("Terminal writer lock poisoned"))?;
        w.write_all(data.as_bytes())?;
        w.flush()?;
        Ok(())
    }

    pub fn resize(&self, cols: u16, rows: u16) -> Result<()> {
        let m = self
            .master
            .lock()
            .map_err(|_| anyhow!("Terminal master lock poisoned"))?;
        m.resize(PtySize {
            rows: rows.max(4),
            cols: cols.max(20),
            pixel_width: 0,
            pixel_height: 0,
        })?;
        Ok(())
    }
}

pub struct TerminalManager {
    sessions: Mutex<HashMap<String, Arc<TerminalSession>>>,
}

impl Default for TerminalManager {
    fn default() -> Self {
        Self::new()
    }
}

impl TerminalManager {
    pub fn new() -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
        }
    }

    pub async fn active_count(&self) -> usize {
        self.sessions.lock().await.len()
    }

    pub async fn create_session(
        &self,
        cwd: &Path,
        cols: u16,
        rows: u16,
    ) -> Result<(String, broadcast::Receiver<String>)> {
        let pty_system = native_pty_system();
        let pair = pty_system.openpty(PtySize {
            rows: rows.max(12),
            cols: cols.max(60),
            pixel_width: 0,
            pixel_height: 0,
        })?;

        let shell = std::env::var("SHELL").unwrap_or_else(|_| {
            if cfg!(windows) {
                "powershell.exe".to_string()
            } else {
                "/bin/bash".to_string()
            }
        });

        let mut cmd = CommandBuilder::new(shell);
        cmd.cwd(cwd);
        cmd.env("TERM", "xterm-256color");

        let _child = pair.slave.spawn_command(cmd)?;
        let mut reader = pair.master.try_clone_reader()?;
        let writer = pair.master.take_writer()?;

        let id = Uuid::new_v4().to_string();
        let (tx, rx) = broadcast::channel(256);

        let session = Arc::new(TerminalSession {
            id: id.clone(),
            tx: tx.clone(),
            writer: Arc::new(StdMutex::new(writer)),
            master: Arc::new(StdMutex::new(pair.master)),
        });

        self.sessions.lock().await.insert(id.clone(), session);

        // Background blocking PTY reader thread -> broadcast to WS clients
        std::thread::spawn(move || {
            let mut buf = [0u8; 4096];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        let text = String::from_utf8_lossy(&buf[..n]).to_string();
                        let _ = tx.send(text);
                    }
                    Err(_) => break,
                }
            }
        });

        Ok((id, rx))
    }

    pub async fn get(&self, id: &str) -> Option<Arc<TerminalSession>> {
        self.sessions.lock().await.get(id).cloned()
    }

    pub async fn close(&self, id: &str) {
        self.sessions.lock().await.remove(id);
    }
}
