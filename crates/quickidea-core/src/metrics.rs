use crate::models::{IndexStats, SystemMetrics};
use std::sync::Mutex;
use std::time::Instant;
use sysinfo::{Pid, ProcessesToUpdate, System};

pub struct MetricsCollector {
    started_at: Instant,
    sys: Mutex<System>,
    pid: Pid,
}

impl Default for MetricsCollector {
    fn default() -> Self {
        Self::new()
    }
}

impl MetricsCollector {
    pub fn new() -> Self {
        let mut sys = System::new();
        sys.refresh_memory();
        let pid = Pid::from_u32(std::process::id());
        Self {
            started_at: Instant::now(),
            sys: Mutex::new(sys),
            pid,
        }
    }

    pub fn snapshot(
        &self,
        stats: &IndexStats,
        active_runs: usize,
        active_terminals: usize,
    ) -> SystemMetrics {
        let mut rss_mb = 0.0;
        let mut cpu_percent = 0.0;
        let mut total_system_mb = 0.0;

        if let Ok(mut sys) = self.sys.lock() {
            sys.refresh_processes(ProcessesToUpdate::Some(&[self.pid]), true);
            sys.refresh_memory();
            total_system_mb = sys.total_memory() as f64 / (1024.0 * 1024.0);
            if let Some(proc_info) = sys.process(self.pid) {
                rss_mb = proc_info.memory() as f64 / (1024.0 * 1024.0);
                cpu_percent = proc_info.cpu_usage();
            }
        }

        SystemMetrics {
            rss_mb: (rss_mb * 10.0).round() / 10.0,
            total_system_mb: total_system_mb.round(),
            cpu_percent: (cpu_percent * 10.0).round() / 10.0,
            uptime_secs: self.started_at.elapsed().as_secs(),
            indexed_files: stats.files_indexed,
            indexed_symbols: stats.symbols_indexed,
            index_duration_ms: stats.index_duration_ms,
            indexing: stats.indexing,
            active_runs,
            active_terminals,
            zero_plugin_mode: true,
        }
    }
}
