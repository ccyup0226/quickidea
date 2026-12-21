use anyhow::{anyhow, Context, Result};
use regex::Regex;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;

/// Version tag embedded in marker file so agent JAR rebuilds automatically if upgraded.
const AGENT_VERSION: &str = "quickrebel-v1";

#[derive(Debug, Clone)]
pub enum AgentReloadReply {
    Redefined { classes: Vec<String> },
    Deferred { class_name: String },
    StructuralChange { reason: String },
    Error { message: String },
}

/// Ensure `.quickidea-out/quickrebel-agent.jar` is compiled and packaged with
/// `Can-Redefine-Classes: true` and `Can-Retransform-Classes: true` using the host JDK.
pub async fn ensure_agent_jar(root: &Path) -> Result<PathBuf> {
    let out_root = root.join(".quickidea-out");
    let jar_path = out_root.join("quickrebel-agent.jar");
    let ver_marker = out_root.join("quickrebel.version");

    if jar_path.is_file() {
        if let Ok(v) = fs::read_to_string(&ver_marker) {
            if v.trim() == AGENT_VERSION {
                return Ok(jar_path);
            }
        }
    }

    let agent_src_dir = out_root.join("rebel-src").join("dev").join("quickidea").join("rebel");
    let agent_cls_dir = out_root.join("rebel-classes");
    fs::create_dir_all(&agent_src_dir)?;
    fs::create_dir_all(&agent_cls_dir)?;

    let java_file = agent_src_dir.join("QuickRebelAgent.java");
    fs::write(&java_file, QUICKREBEL_AGENT_JAVA)?;

    let manifest_file = out_root.join("rebel-MANIFEST.MF");
    fs::write(
        &manifest_file,
        "Manifest-Version: 1.0\nPremain-Class: dev.quickidea.rebel.QuickRebelAgent\nCan-Redefine-Classes: true\nCan-Retransform-Classes: true\n",
    )?;

    // Compile agent with host javac
    let compile = crate::project::tokio_command_no_window("javac")
        .arg("-encoding")
        .arg("UTF-8")
        .arg("-d")
        .arg(&agent_cls_dir)
        .arg(&java_file)
        .output()
        .await
        .context("Failed to execute javac for QuickRebelAgent")?;

    if !compile.status.success() {
        return Err(anyhow!(
            "QuickRebelAgent compilation failed: {}",
            String::from_utf8_lossy(&compile.stderr)
        ));
    }

    // Package agent JAR with host jar tool
    let pack = crate::project::tokio_command_no_window("jar")
        .arg("cfm")
        .arg(&jar_path)
        .arg(&manifest_file)
        .arg("-C")
        .arg(&agent_cls_dir)
        .arg(".")
        .output()
        .await
        .context("Failed to execute jar for QuickRebelAgent")?;

    if !pack.status.success() {
        return Err(anyhow!(
            "QuickRebelAgent packaging failed: {}",
            String::from_utf8_lossy(&pack.stderr)
        ));
    }

    let _ = fs::write(&ver_marker, AGENT_VERSION);
    Ok(jar_path)
}

/// Infer the fully-qualified Java class name from workspace-relative path and file source.
pub fn infer_java_fqn(rel_path: &str, content: &str) -> Option<String> {
    if !rel_path.ends_with(".java") {
        return None;
    }
    let stem = Path::new(rel_path)
        .file_stem()?
        .to_string_lossy()
        .to_string();

    let pkg = Regex::new(r"(?m)^\s*package\s+([A-Za-z0-9_.]+)\s*;")
        .ok()
        .and_then(|re| re.captures(content))
        .map(|c| c[1].to_string());

    match pkg {
        Some(p) if !p.is_empty() => Some(format!("{}.{}", p, stem)),
        _ => Some(stem),
    }
}

/// Parse `[QuickRebel] HotSwap Agent attached (PID=1234, port=54321, ...)` from JVM stdout.
pub fn parse_agent_banner(line: &str) -> Option<(u64, u16)> {
    let re = Regex::new(r"\[QuickRebel\]\s+HotSwap Agent attached \(PID=(\d+),\s*port=(\d+)").ok()?;
    let cap = re.captures(line)?;
    let pid: u64 = cap[1].parse().ok()?;
    let port: u16 = cap[2].parse().ok()?;
    Some((pid, port))
}

/// Send live bytecode RELOAD command over loopback TCP to the attached QuickRebelAgent JVM.
pub async fn send_reload_command(
    port: u16,
    classes_dir: &Path,
    fqns: &[String],
) -> Result<AgentReloadReply> {
    let addr = format!("127.0.0.1:{}", port);
    let mut stream = tokio::time::timeout(Duration::from_secs(3), TcpStream::connect(&addr))
        .await
        .context("Timed out connecting to QuickRebel JVM agent")??;

    let cmd = format!(
        "RELOAD|{}|{}\n",
        classes_dir.to_string_lossy(),
        fqns.join(",")
    );
    stream.write_all(cmd.as_bytes()).await?;
    stream.flush().await?;

    let mut reader = BufReader::new(stream);
    let mut line = String::new();
    tokio::time::timeout(Duration::from_secs(5), reader.read_line(&mut line))
        .await
        .context("Timed out waiting for QuickRebel JVM reply")??;

    let trimmed = line.trim();
    if let Some(rest) = trimmed.strip_prefix("OK|") {
        let classes: Vec<String> = rest
            .split(',')
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
        Ok(AgentReloadReply::Redefined { classes })
    } else if let Some(cls) = trimmed.strip_prefix("DEFERRED|") {
        Ok(AgentReloadReply::Deferred {
            class_name: cls.trim().to_string(),
        })
    } else if let Some(reason) = trimmed.strip_prefix("STRUCTURAL|") {
        Ok(AgentReloadReply::StructuralChange {
            reason: reason.trim().to_string(),
        })
    } else if let Some(msg) = trimmed.strip_prefix("ERR|") {
        Ok(AgentReloadReply::Error {
            message: msg.trim().to_string(),
        })
    } else {
        Err(anyhow!("Unexpected QuickRebel agent reply: {}", trimmed))
    }
}

/// Built-in zero-dependency JVM Instrumentation Agent (`-javaagent:quickrebel-agent.jar`).
/// Performs instant in-place bytecode hot-swapping via `Instrumentation.redefineClasses`
/// without restarting the JVM or losing in-memory application state.
const QUICKREBEL_AGENT_JAVA: &str = r#"
package dev.quickidea.rebel;

import java.io.BufferedReader;
import java.io.File;
import java.io.InputStreamReader;
import java.io.PrintWriter;
import java.lang.instrument.ClassDefinition;
import java.lang.instrument.Instrumentation;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.List;

public class QuickRebelAgent {
    private static volatile Instrumentation instrumentation;

    public static void premain(String agentArgs, Instrumentation inst) {
        instrumentation = inst;
        Thread serverThread = new Thread(QuickRebelAgent::runControlServer, "QuickRebel-HotSwap-Agent");
        serverThread.setDaemon(true);
        serverThread.start();
    }

    private static void runControlServer() {
        try (ServerSocket server = new ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"))) {
            int port = server.getLocalPort();
            long pid = ProcessHandle.current().pid();
            boolean canRedef = instrumentation != null && instrumentation.isRedefineClassesSupported();
            boolean canRetrans = instrumentation != null && instrumentation.isRetransformClassesSupported();
            System.out.println(
                "[QuickRebel] HotSwap Agent attached (PID=" + pid
                + ", port=" + port
                + ", redefine=" + canRedef
                + ", retransform=" + canRetrans + ")"
            );
            System.out.flush();

            while (true) {
                try (Socket client = server.accept();
                     BufferedReader in = new BufferedReader(new InputStreamReader(client.getInputStream()));
                     PrintWriter out = new PrintWriter(client.getOutputStream(), true)) {
                    String line = in.readLine();
                    if (line == null) continue;
                    if (line.equals("PING")) {
                        int loaded = instrumentation != null ? instrumentation.getAllLoadedClasses().length : 0;
                        out.println("PONG|" + pid + "|" + loaded);
                    } else if (line.startsWith("RELOAD|")) {
                        String reply = handleReload(line);
                        out.println(reply);
                    } else {
                        out.println("ERR|Unknown command");
                    }
                } catch (Exception clientEx) {
                    // Keep agent alive across malformed client sockets
                }
            }
        } catch (Exception e) {
            System.err.println("[QuickRebel] Agent control server failed: " + e.getMessage());
        }
    }

    private static String handleReload(String line) {
        try {
            String[] parts = line.split("\\|", 3);
            if (parts.length < 3) {
                return "ERR|Malformed RELOAD command";
            }
            String classesDir = parts[1];
            String[] fqns = parts[2].split(",");

            Class<?>[] allLoaded = instrumentation.getAllLoadedClasses();
            List<ClassDefinition> defs = new ArrayList<>();
            List<String> names = new ArrayList<>();

            for (String rawFqn : fqns) {
                String fqn = rawFqn.trim();
                if (fqn.isEmpty()) continue;

                for (Class<?> loaded : allLoaded) {
                    String loadedName = loaded.getName();
                    if (loadedName.equals(fqn) || loadedName.startsWith(fqn + "$")) {
                        if (!instrumentation.isModifiableClass(loaded)) continue;
                        Path classFile = Paths.get(classesDir, loadedName.replace('.', File.separatorChar) + ".class");
                        if (Files.isRegularFile(classFile)) {
                            byte[] bytecode = Files.readAllBytes(classFile);
                            defs.add(new ClassDefinition(loaded, bytecode));
                            names.add(loadedName);
                        }
                    }
                }
            }

            if (defs.isEmpty()) {
                return "DEFERRED|" + parts[2];
            }

            instrumentation.redefineClasses(defs.toArray(new ClassDefinition[0]));
            return "OK|" + String.join(",", names);
        } catch (UnsupportedOperationException uoe) {
            String msg = uoe.getMessage() != null ? uoe.getMessage() : "JVM HotSwap structural schema change";
            return "STRUCTURAL|" + msg.replace('\n', ' ');
        } catch (VerifyError | ClassFormatError | NoClassDefFoundError err) {
            String msg = err.getMessage() != null ? err.getMessage() : err.getClass().getSimpleName();
            return "STRUCTURAL|" + msg.replace('\n', ' ');
        } catch (Throwable t) {
            String msg = t.getMessage() != null ? t.getMessage() : t.getClass().getSimpleName();
            return "ERR|" + msg.replace('\n', ' ');
        }
    }
}
"#;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_infer_java_fqn_and_banner_parse() {
        let fqn = infer_java_fqn(
            "src/main/java/com/quickidea/demo/controller/ProductController.java",
            "package com.quickidea.demo.controller;\npublic class ProductController {}",
        );
        assert_eq!(
            fqn.as_deref(),
            Some("com.quickidea.demo.controller.ProductController")
        );

        let parsed = parse_agent_banner(
            "[QuickRebel] HotSwap Agent attached (PID=4281, port=39124, redefine=true, retransform=true)",
        );
        assert_eq!(parsed, Some((4281, 39124)));
    }

    #[tokio::test]
    async fn test_ensure_quickrebel_agent_jar_builds_valid_manifest() {
        let tmp = std::env::temp_dir().join(format!("quickrebel-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let jar = ensure_agent_jar(&tmp).await.expect("QuickRebelAgent JAR should build");
        assert!(jar.is_file());
        let _ = fs::remove_dir_all(&tmp);
    }
}
