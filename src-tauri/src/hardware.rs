use serde::Serialize;
use std::process::Command;
use sysinfo::System;

#[derive(Debug, Clone, Serialize)]
pub struct HardwareInfo {
    pub os: String,
    pub arch: String,
    pub total_ram_gb: f64,
    pub available_ram_gb: f64,
    pub cpu_cores: usize,
    pub accelerator: String,
    pub recommended_quant: String,
    pub max_recommended_model_gb: f64,
}

pub fn pick_quant_for_ram(total_ram_gb: f64) -> String {
    if total_ram_gb >= 48.0 {
        "Q6_K".to_string()
    } else if total_ram_gb >= 28.0 {
        "Q4_K_M".to_string()
    } else if total_ram_gb >= 18.0 {
        "IQ4_XS".to_string()
    } else {
        "Q3_K_M".to_string()
    }
}

fn detect_accelerator() -> String {
    if cfg!(target_os = "macos") && cfg!(target_arch = "aarch64") {
        return "Apple Silicon (Metal)".to_string();
    }
    if let Ok(out) = Command::new("nvidia-smi")
        .args(["--query-gpu=name,memory.total", "--format=csv,noheader"])
        .output()
    {
        if out.status.success() {
            let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if !s.is_empty() {
                return format!("NVIDIA CUDA ({})", s.lines().next().unwrap_or(&s));
            }
        }
    }
    if cfg!(target_os = "macos") {
        "macOS (Metal / CPU)".to_string()
    } else {
        "CPU / Vulkan".to_string()
    }
}

pub fn inspect_hardware() -> HardwareInfo {
    let mut sys = System::new_all();
    sys.refresh_memory();

    let gb = 1024.0 * 1024.0 * 1024.0;
    let total_ram_gb = (sys.total_memory() as f64 / gb * 10.0).round() / 10.0;
    let available_ram_gb = (sys.available_memory() as f64 / gb * 10.0).round() / 10.0;
    let cpu_cores = sys.cpus().len().max(1);
    let recommended_quant = pick_quant_for_ram(total_ram_gb);
    // Reserve ~25% headroom for OS + KV cache on unified memory hosts.
    let max_recommended_model_gb = ((total_ram_gb * 0.72) * 10.0).round() / 10.0;

    HardwareInfo {
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        total_ram_gb,
        available_ram_gb,
        cpu_cores,
        accelerator: detect_accelerator(),
        recommended_quant,
        max_recommended_model_gb,
    }
}
