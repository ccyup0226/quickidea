use crate::models::{HttpRequestSpec, HttpResponseData};
use anyhow::{anyhow, Result};
use reqwest::Method;
use std::collections::HashMap;
use std::str::FromStr;
use std::time::{Duration, Instant};

/// Built-in Zero-Plugin HTTP Client (replaces Postman / IDEA HTTP Client / REST Client plugin).
pub async fn send_http_request(spec: HttpRequestSpec) -> Result<HttpResponseData> {
    let method = Method::from_str(&spec.method.to_uppercase())
        .map_err(|_| anyhow!("Unsupported HTTP method: {}", spec.method))?;

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .build()?;

    let mut req = client.request(method, &spec.url);
    for (k, v) in &spec.headers {
        if !k.trim().is_empty() {
            req = req.header(k.trim(), v.trim());
        }
    }
    if let Some(ref body) = spec.body {
        if !body.trim().is_empty() {
            req = req.body(body.clone());
        }
    }

    let started = Instant::now();
    let resp = req.send().await?;
    let duration_ms = started.elapsed().as_millis() as u64;

    let status = resp.status().as_u16();
    let status_text = resp
        .status()
        .canonical_reason()
        .unwrap_or("")
        .to_string();

    let mut headers = HashMap::new();
    let mut content_type = None;
    for (k, v) in resp.headers() {
        let val = v.to_str().unwrap_or("").to_string();
        if k.as_str().eq_ignore_ascii_case("content-type") {
            content_type = Some(val.clone());
        }
        headers.insert(k.to_string(), val);
    }

    let raw_bytes = resp.bytes().await?;
    let size_bytes = raw_bytes.len();
    let raw_body = String::from_utf8_lossy(&raw_bytes).to_string();

    // Auto pretty-print JSON bodies for effortless inspection
    let body = if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw_body) {
        serde_json::to_string_pretty(&val).unwrap_or(raw_body)
    } else {
        raw_body
    };

    Ok(HttpResponseData {
        status,
        status_text,
        duration_ms,
        size_bytes,
        headers,
        body,
        content_type,
    })
}
