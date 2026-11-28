use chrono::Local;
use log::{Level, LevelFilter, Metadata, Record};
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const DEFAULT_MAX_LOG_BYTES: u64 = 2 * 1024 * 1024; // 2 MiB per file
const DEFAULT_MAX_BACKUPS: usize = 2; // igt.log + igt.log.1 + igt.log.2 (max ~6 MiB)

pub struct RotatingFileWriter {
    path: PathBuf,
    max_bytes: u64,
    max_backups: usize,
    file: Option<File>,
    current_bytes: u64,
}

impl RotatingFileWriter {
    pub fn open(path: PathBuf, max_bytes: u64, max_backups: usize) -> std::io::Result<Self> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let current_bytes = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        let file = OpenOptions::new().create(true).append(true).open(&path)?;
        Ok(Self {
            path,
            max_bytes: max_bytes.max(1024),
            max_backups,
            file: Some(file),
            current_bytes,
        })
    }

    pub fn write_line(&mut self, line: &str) {
        let bytes = line.as_bytes();
        if self.current_bytes.saturating_add(bytes.len() as u64) > self.max_bytes {
            let _ = self.rotate();
        }
        if let Some(ref mut f) = self.file {
            if f.write_all(bytes).is_ok() {
                self.current_bytes = self.current_bytes.saturating_add(bytes.len() as u64);
            }
        }
    }

    pub fn flush(&mut self) {
        if let Some(ref mut f) = self.file {
            let _ = f.flush();
        }
    }

    fn rotate(&mut self) -> std::io::Result<()> {
        // Close active handle before renaming on Windows
        if let Some(mut f) = self.file.take() {
            let _ = f.flush();
        }

        if self.max_backups > 0 {
            let oldest = rotated_path(&self.path, self.max_backups);
            let _ = fs::remove_file(&oldest);

            for idx in (1..self.max_backups).rev() {
                let src = rotated_path(&self.path, idx);
                let dst = rotated_path(&self.path, idx + 1);
                if src.exists() {
                    let _ = fs::rename(&src, &dst);
                }
            }

            if self.path.exists() {
                let first = rotated_path(&self.path, 1);
                let _ = fs::rename(&self.path, &first);
            }
        } else if self.path.exists() {
            let _ = fs::remove_file(&self.path);
        }

        let file = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&self.path)?;
        self.file = Some(file);
        self.current_bytes = 0;
        Ok(())
    }
}

fn rotated_path(base: &Path, idx: usize) -> PathBuf {
    let mut os = base.as_os_str().to_os_string();
    os.push(format!(".{}", idx));
    PathBuf::from(os)
}

struct IgtLogger {
    writer: Option<Mutex<RotatingFileWriter>>,
    max_level: LevelFilter,
    mirror_stderr: bool,
}

impl log::Log for IgtLogger {
    fn enabled(&self, metadata: &Metadata<'_>) -> bool {
        if metadata.level() > self.max_level {
            return false;
        }
        let target = metadata.target();
        if target.starts_with("igt") {
            return true;
        }
        // Keep third-party crate noise out of user log files unless Warn/Error
        metadata.level() <= Level::Warn
    }

    fn log(&self, record: &Record<'_>) {
        if !self.enabled(record.metadata()) {
            return;
        }
        let ts = Local::now().format("%Y-%m-%d %H:%M:%S%.3f");
        let line = format!(
            "{} [{:<5}] {}: {}\n",
            ts,
            record.level(),
            record.target(),
            record.args()
        );
        if self.mirror_stderr {
            let _ = std::io::stderr().write_all(line.as_bytes());
        }
        if let Some(ref mutex) = self.writer {
            if let Ok(mut w) = mutex.lock() {
                w.write_line(&line);
                if record.level() <= Level::Warn {
                    w.flush();
                }
            }
        }
    }

    fn flush(&self) {
        if let Some(ref mutex) = self.writer {
            if let Ok(mut w) = mutex.lock() {
                w.flush();
            }
        }
    }
}

fn parse_level_filter() -> LevelFilter {
    let raw = std::env::var("IGT_LOG")
        .or_else(|_| std::env::var("RUST_LOG"))
        .unwrap_or_default();
    match raw.trim().to_ascii_lowercase().as_str() {
        "trace" => LevelFilter::Trace,
        "debug" => LevelFilter::Debug,
        "warn" | "warning" => LevelFilter::Warn,
        "error" => LevelFilter::Error,
        "off" => LevelFilter::Off,
        _ => LevelFilter::Info,
    }
}

/// Initializes a rotating file logger at `<app_data_dir>/logs/igt.log` (and mirrors to stderr in dev).
/// Also installs a panic hook so unexpected crashes leave a diagnostic trace in the log file.
pub fn init_logging(app_data_dir: Option<&Path>) -> Option<PathBuf> {
    let max_level = parse_level_filter();
    let log_path = app_data_dir.map(|dir| dir.join("logs").join("igt.log"));
    let writer = log_path
        .as_ref()
        .and_then(|p| RotatingFileWriter::open(p.clone(), DEFAULT_MAX_LOG_BYTES, DEFAULT_MAX_BACKUPS).ok())
        .map(Mutex::new);

    let logger = IgtLogger {
        writer,
        max_level,
        mirror_stderr: cfg!(debug_assertions) || std::env::var_os("IGT_LOG_STDERR").is_some(),
    };

    if log::set_boxed_logger(Box::new(logger)).is_ok() {
        log::set_max_level(max_level);
    }

    let prev_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        log::error!("PANIC: {}", info);
        log::logger().flush();
        prev_hook(info);
    }));

    log_path
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rotates_log_files_when_size_cap_exceeded() {
        let dir = std::env::temp_dir().join(format!("igt-log-test-{}", uuid::Uuid::new_v4()));
        let log_path = dir.join("igt.log");
        let mut writer = RotatingFileWriter::open(log_path.clone(), 1024, 2).unwrap();

        let payload = format!("{}\n", "A".repeat(300));
        for _ in 0..10 {
            writer.write_line(&payload);
        }
        writer.flush();

        assert!(log_path.exists());
        assert!(rotated_path(&log_path, 1).exists());
        assert!(rotated_path(&log_path, 2).exists());
        assert!(!rotated_path(&log_path, 3).exists());
        assert!(fs::metadata(&log_path).unwrap().len() <= 1024);

        let _ = fs::remove_dir_all(dir);
    }
}
