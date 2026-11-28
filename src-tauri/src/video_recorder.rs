use chrono::Local;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::JoinHandle;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VideoCodec {
    H264,
    H265,
}

impl VideoCodec {
    pub fn from_str_opt(s: &str) -> Self {
        match s.trim().to_ascii_lowercase().as_str() {
            "h265" | "hevc" => Self::H265,
            _ => Self::H264,
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::H264 => "h264",
            Self::H265 => "h265",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VideoQuality {
    Compact,
    High,
    Ultra,
}

impl VideoQuality {
    pub fn from_str_opt(s: &str) -> Self {
        match s.trim().to_ascii_lowercase().as_str() {
            "compact" | "standard" => Self::Compact,
            "ultra" | "lossless" => Self::Ultra,
            _ => Self::High,
        }
    }
}

/// Default folder for saved benchmark video clips: `%USERPROFILE%\Videos\In Game Tracker`.
pub fn benchmark_videos_dir() -> PathBuf {
    if let Ok(profile) = std::env::var("USERPROFILE") {
        let p = PathBuf::from(profile);
        if p.exists() {
            return p.join("Videos").join("In Game Tracker");
        }
    }
    PathBuf::from("Videos").join("In Game Tracker")
}

/// Resolve user-configured video save directory, falling back to `%USERPROFILE%\Videos\In Game Tracker`.
pub fn resolve_benchmark_videos_dir(custom_dir: Option<&str>) -> PathBuf {
    if let Some(raw) = custom_dir {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    benchmark_videos_dir()
}

/// Build a safe timestamped `.mp4` path inside the resolved benchmark videos folder.
pub fn build_benchmark_video_path(game_name: &str, custom_dir: Option<&str>) -> PathBuf {
    let dir = resolve_benchmark_videos_dir(custom_dir);
    let _ = std::fs::create_dir_all(&dir);
    let safe_name: String = game_name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect::<String>()
        .trim_matches('_')
        .chars()
        .take(48)
        .collect();
    let base = if safe_name.is_empty() {
        "Benchmark".to_string()
    } else {
        safe_name
    };
    let stamp = Local::now().format("%Y%m%d_%H%M%S");
    dir.join(format!("{}_{}.mp4", base, stamp))
}

#[derive(Debug, Clone)]
pub struct VideoFinishInfo {
    pub path: PathBuf,
    pub codec_used: VideoCodec,
    pub frames_written: u64,
}

pub struct VideoRecorder {
    stop_flag: Arc<AtomicBool>,
    output_path: PathBuf,
    join_handle: Option<JoinHandle<Result<VideoFinishInfo, String>>>,
}

impl VideoRecorder {
    /// Start zero-copy GPU hardware video capture (DXGI Desktop Duplication -> D3D11 VideoProcessor
    /// BGRA->NV12 -> Media Foundation IMFSinkWriter with NVENC / AMD AMF / Intel QuickSync).
    pub fn start(
        output_path: PathBuf,
        codec: VideoCodec,
        quality: VideoQuality,
        fps: u32,
        target_hwnd: Option<isize>,
    ) -> Result<Self, String> {
        #[cfg(not(windows))]
        {
            let _ = (output_path, codec, quality, fps, target_hwnd);
            return Err("Video recording is only supported on Windows".to_string());
        }

        #[cfg(windows)]
        {
            if let Some(parent) = output_path.parent() {
                std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            let target_fps = if fps <= 30 { 30 } else { 60 };
            let stop_flag = Arc::new(AtomicBool::new(false));
            let stop_clone = stop_flag.clone();
            let path_clone = output_path.clone();

            let handle = std::thread::Builder::new()
                .name("igt-video-rec".to_string())
                .spawn(move || {
                    win_impl::record_loop(
                        &path_clone,
                        codec,
                        quality,
                        target_fps,
                        target_hwnd,
                        &stop_clone,
                    )
                })
                .map_err(|e| format!("Failed to spawn video recorder thread: {}", e))?;

            Ok(Self {
                stop_flag,
                output_path,
                join_handle: Some(handle),
            })
        }
    }

    /// Signal the recording thread to stop, finalize the `.mp4` container (`moov` atom),
    /// and return the final file path if at least one valid frame was written.
    pub fn stop(mut self) -> Option<String> {
        self.stop_flag.store(true, Ordering::Release);
        if let Some(handle) = self.join_handle.take() {
            match handle.join() {
                Ok(Ok(info)) => {
                    let meta_len = std::fs::metadata(&info.path).map(|m| m.len()).unwrap_or(0);
                    let file_ok = meta_len > 1024;
                    if info.frames_written > 0 && file_ok {
                        log::info!(
                            "Benchmark video saved: {:?} (codec={}, frames={}, bytes={})",
                            info.path,
                            info.codec_used.as_str(),
                            info.frames_written,
                            meta_len
                        );
                        return Some(info.path.to_string_lossy().to_string());
                    }
                    log::warn!(
                        "Benchmark video produced no usable frames (frames={}, bytes={}), removing partial file",
                        info.frames_written,
                        meta_len
                    );
                    let _ = std::fs::remove_file(&info.path);
                }
                Ok(Err(err)) => {
                    log::warn!("Benchmark video recorder failed: {}", err);
                    let _ = std::fs::remove_file(&self.output_path);
                }
                Err(_) => {
                    log::warn!("Benchmark video recorder thread panicked");
                    let _ = std::fs::remove_file(&self.output_path);
                }
            }
        }
        None
    }
}

impl Drop for VideoRecorder {
    fn drop(&mut self) {
        self.stop_flag.store(true, Ordering::Release);
        if let Some(handle) = self.join_handle.take() {
            let _ = handle.join();
        }
    }
}

#[cfg(windows)]
mod win_impl {
    use super::{VideoCodec, VideoFinishInfo, VideoQuality};
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::{Duration, Instant};
    use windows::core::{Interface, GUID, PCWSTR};
    use windows::Win32::Foundation::{HMODULE, HWND, RECT, SIZE};
    use windows::Win32::Graphics::Direct3D::{
        D3D_DRIVER_TYPE_UNKNOWN, D3D_FEATURE_LEVEL, D3D_FEATURE_LEVEL_11_0, D3D_FEATURE_LEVEL_11_1,
    };
    use windows::Win32::Graphics::Direct3D11::{
        D3D11CreateDevice, ID3D11Device, ID3D11DeviceContext, ID3D11Multithread, ID3D11Texture2D,
        ID3D11VideoContext, ID3D11VideoDevice, ID3D11VideoProcessor,
        ID3D11VideoProcessorEnumerator, ID3D11VideoProcessorInputView,
        ID3D11VideoProcessorOutputView, D3D11_BIND_RENDER_TARGET, D3D11_BIND_SHADER_RESOURCE,
        D3D11_BOX, D3D11_CREATE_DEVICE_BGRA_SUPPORT, D3D11_CREATE_DEVICE_VIDEO_SUPPORT,
        D3D11_RESOURCE_MISC_GDI_COMPATIBLE, D3D11_SDK_VERSION, D3D11_TEX2D_VPIV,
        D3D11_TEX2D_VPOV, D3D11_TEXTURE2D_DESC, D3D11_USAGE_DEFAULT,
        D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE, D3D11_VIDEO_PROCESSOR_COLOR_SPACE,
        D3D11_VIDEO_PROCESSOR_CONTENT_DESC, D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC,
        D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC_0, D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC,
        D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC_0, D3D11_VIDEO_PROCESSOR_STREAM,
        D3D11_VIDEO_USAGE_OPTIMAL_QUALITY, D3D11_VPIV_DIMENSION_TEXTURE2D,
        D3D11_VPOV_DIMENSION_TEXTURE2D,
    };
    use windows::Win32::Graphics::Dxgi::Common::{
        DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_FORMAT_NV12, DXGI_RATIONAL, DXGI_SAMPLE_DESC,
    };
    use windows::Win32::Graphics::Dxgi::{
        CreateDXGIFactory1, IDXGIAdapter1, IDXGIFactory1, IDXGIOutput1, IDXGIOutput5,
        IDXGIOutputDuplication, IDXGISurface1, DXGI_ERROR_ACCESS_LOST, DXGI_ERROR_WAIT_TIMEOUT,
        DXGI_OUTDUPL_FRAME_INFO,
    };
    use windows::Win32::Graphics::Gdi::{
        BitBlt, GetDC, MonitorFromWindow, ReleaseDC, HMONITOR, MONITOR_DEFAULTTONEAREST, SRCCOPY,
    };
    use windows::Win32::Media::Audio::{
        eConsole, eRender, IAudioCaptureClient, IAudioClient, IMMDeviceEnumerator,
        MMDeviceEnumerator, AUDCLNT_BUFFERFLAGS_SILENT, AUDCLNT_SHAREMODE_SHARED,
        AUDCLNT_STREAMFLAGS_LOOPBACK, WAVEFORMATEX, WAVEFORMATEXTENSIBLE, WAVE_FORMAT_PCM,
    };
    use windows::Win32::Media::{timeBeginPeriod, timeEndPeriod};
    use windows::Win32::Media::MediaFoundation::{
        IMF2DBuffer, IMFAttributes, IMFDXGIDeviceManager, IMFMediaBuffer, IMFMediaType, IMFSample,
        IMFSinkWriter, MFAudioFormat_AAC, MFAudioFormat_PCM, MFCreateAttributes,
        MFCreateDXGIDeviceManager, MFCreateDXGISurfaceBuffer, MFCreateMediaType,
        MFCreateMemoryBuffer, MFCreateSample, MFCreateSinkWriterFromURL, MFMediaType_Audio,
        MFMediaType_Video, MFNominalRange_16_235, MFOffset, MFShutdown, MFStartup, MFVideoArea,
        MFVideoFormat_H264, MFVideoFormat_HEVC, MFVideoFormat_NV12, MFVideoInterlace_Progressive,
        MFVideoPrimaries_BT709, MFVideoTransFunc_709, MFVideoTransferMatrix_BT709, MFSTARTUP_FULL,
        MF_MT_AAC_AUDIO_PROFILE_LEVEL_INDICATION, MF_MT_AAC_PAYLOAD_TYPE,
        MF_MT_AUDIO_AVG_BYTES_PER_SECOND, MF_MT_AUDIO_BITS_PER_SAMPLE,
        MF_MT_AUDIO_BLOCK_ALIGNMENT, MF_MT_AUDIO_NUM_CHANNELS, MF_MT_AUDIO_SAMPLES_PER_SECOND,
        MF_MT_AVG_BITRATE, MF_MT_FRAME_RATE, MF_MT_FRAME_SIZE, MF_MT_GEOMETRIC_APERTURE,
        MF_MT_INTERLACE_MODE, MF_MT_MAJOR_TYPE, MF_MT_MINIMUM_DISPLAY_APERTURE,
        MF_MT_MPEG2_PROFILE, MF_MT_PIXEL_ASPECT_RATIO, MF_MT_SUBTYPE, MF_MT_TRANSFER_FUNCTION,
        MF_MT_VIDEO_NOMINAL_RANGE, MF_MT_VIDEO_PRIMARIES, MF_MT_YUV_MATRIX,
        MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS, MF_SINK_WRITER_D3D_MANAGER, MF_VERSION,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL,
        COINIT_MULTITHREADED,
    };
    use windows::Win32::UI::HiDpi::{
        SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
    };

    const NV12_RING_SIZE: usize = 4;

    // Standard Windows CodecAPI GUIDs (from codecapi.h) for crisp VBR hardware encoding
    const CODECAPI_AVENC_COMMON_RATE_CONTROL_MODE: GUID =
        GUID::from_u128(0x1c0608e9_370c_4710_8a58_cb6181c4d423);
    const CODECAPI_AVENC_COMMON_QUALITY: GUID =
        GUID::from_u128(0xfcbf57a3_7ea5_4b0c_9644_69b40c39c391);
    const CODECAPI_AVENC_COMMON_QUALITY_VS_SPEED: GUID =
        GUID::from_u128(0x98332df8_03cd_476b_89fa_3f9e442dec9f);
    const CODECAPI_AVENC_COMMON_MEAN_BITRATE: GUID =
        GUID::from_u128(0xf7222374_2144_4815_b550_a37f8e12ee52);
    const CODECAPI_AVENC_COMMON_MAX_BITRATE: GUID =
        GUID::from_u128(0x9651eae4_39b9_4ebf_85ef_d7f444ec7465);
    const CODECAPI_AVENC_MPV_GOP_SIZE: GUID =
        GUID::from_u128(0x95f31b26_95a4_41aa_9303_246a7fc6eef1);
    const CODECAPI_AVENC_MPV_DEFAULT_B_PICTURE_COUNT: GUID =
        GUID::from_u128(0x8d390aac_dc5c_4200_b57f_814d04babab2);
    const CODECAPI_AVENC_H264_CABAC_ENABLE: GUID =
        GUID::from_u128(0xee6cad62_d305_4248_a50e_e1b255f7caf8);

    struct HighResTimerGuard;

    impl HighResTimerGuard {
        fn new() -> Self {
            unsafe {
                let _ = timeBeginPeriod(1);
            }
            Self
        }
    }

    impl Drop for HighResTimerGuard {
        fn drop(&mut self) {
            unsafe {
                let _ = timeEndPeriod(1);
            }
        }
    }

    struct ComMfGuard {
        com_ok: bool,
        mf_ok: bool,
    }

    impl ComMfGuard {
        fn init() -> Result<Self, String> {
            unsafe {
                let com_hr = CoInitializeEx(None, COINIT_MULTITHREADED);
                let com_ok = com_hr.is_ok();
                MFStartup(MF_VERSION, MFSTARTUP_FULL)
                    .map_err(|e| format!("MFStartup failed: {}", e))?;
                Ok(Self {
                    com_ok,
                    mf_ok: true,
                })
            }
        }
    }

    impl Drop for ComMfGuard {
        fn drop(&mut self) {
            unsafe {
                if self.mf_ok {
                    let _ = MFShutdown();
                }
                if self.com_ok {
                    CoUninitialize();
                }
            }
        }
    }

    #[inline]
    fn pack_u64(hi: u32, lo: u32) -> u64 {
        ((hi as u64) << 32) | (lo as u64)
    }

    fn select_adapter_and_output(
        target_hwnd: Option<isize>,
    ) -> Result<(IDXGIAdapter1, IDXGIOutput1, i32, i32, u32, u32), String> {
        unsafe {
            let factory: IDXGIFactory1 =
                CreateDXGIFactory1().map_err(|e| format!("CreateDXGIFactory1 failed: {}", e))?;

            let target_monitor: Option<HMONITOR> = target_hwnd.and_then(|raw| {
                if raw == 0 {
                    None
                } else {
                    let h = MonitorFromWindow(HWND(raw as *mut _), MONITOR_DEFAULTTONEAREST);
                    if h.0.is_null() {
                        None
                    } else {
                        Some(h)
                    }
                }
            });

            let mut fallback: Option<(IDXGIAdapter1, IDXGIOutput1, i32, i32, u32, u32)> = None;

            let mut adapter_idx = 0u32;
            while let Ok(adapter) = factory.EnumAdapters1(adapter_idx) {
                let mut output_idx = 0u32;
                while let Ok(output) = adapter.EnumOutputs(output_idx) {
                    if let Ok(desc) = output.GetDesc() {
                        let left = desc.DesktopCoordinates.left;
                        let top = desc.DesktopCoordinates.top;
                        let w = (desc.DesktopCoordinates.right - left).max(0) as u32;
                        let h = (desc.DesktopCoordinates.bottom - top).max(0) as u32;
                        if w >= 64 && h >= 64 {
                            if let Ok(out1) = output.cast::<IDXGIOutput1>() {
                                if let Some(tm) = target_monitor {
                                    if desc.Monitor == tm {
                                        return Ok((adapter, out1, left, top, w, h));
                                    }
                                }
                                if fallback.is_none() {
                                    fallback = Some((adapter.clone(), out1, left, top, w, h));
                                }
                            }
                        }
                    }
                    output_idx += 1;
                }
                adapter_idx += 1;
            }

            fallback.ok_or_else(|| "No active DXGI display output found".to_string())
        }
    }

    fn create_d3d11_device(
        adapter: &IDXGIAdapter1,
    ) -> Result<(ID3D11Device, ID3D11DeviceContext), String> {
        unsafe {
            let levels = [D3D_FEATURE_LEVEL_11_1, D3D_FEATURE_LEVEL_11_0];
            let mut device: Option<ID3D11Device> = None;
            let mut ctx: Option<ID3D11DeviceContext> = None;
            let mut chosen = D3D_FEATURE_LEVEL::default();

            let flags = D3D11_CREATE_DEVICE_BGRA_SUPPORT | D3D11_CREATE_DEVICE_VIDEO_SUPPORT;
            D3D11CreateDevice(
                adapter,
                D3D_DRIVER_TYPE_UNKNOWN,
                HMODULE::default(),
                flags,
                Some(&levels),
                D3D11_SDK_VERSION,
                Some(&mut device),
                Some(&mut chosen),
                Some(&mut ctx),
            )
            .map_err(|e| format!("D3D11CreateDevice failed: {}", e))?;

            let device = device.ok_or_else(|| "D3D11CreateDevice returned null device".to_string())?;
            let ctx = ctx.ok_or_else(|| "D3D11CreateDevice returned null context".to_string())?;

            if let Ok(mt) = device.cast::<ID3D11Multithread>() {
                let _ = mt.SetMultithreadProtected(true);
            }

            Ok((device, ctx))
        }
    }

    struct VideoColorConverter {
        video_ctx: ID3D11VideoContext,
        processor: ID3D11VideoProcessor,
        bgra_tex: ID3D11Texture2D,
        input_view: ID3D11VideoProcessorInputView,
        nv12_ring: Vec<(ID3D11Texture2D, ID3D11VideoProcessorOutputView)>,
        width: u32,
        height: u32,
    }

    impl VideoColorConverter {
        fn new(
            device: &ID3D11Device,
            ctx: &ID3D11DeviceContext,
            width: u32,
            height: u32,
            fps: u32,
        ) -> Result<Self, String> {
            unsafe {
                let video_dev: ID3D11VideoDevice = device
                    .cast()
                    .map_err(|e| format!("ID3D11VideoDevice unavailable: {}", e))?;
                let video_ctx: ID3D11VideoContext = ctx
                    .cast()
                    .map_err(|e| format!("ID3D11VideoContext unavailable: {}", e))?;

                let content_desc = D3D11_VIDEO_PROCESSOR_CONTENT_DESC {
                    InputFrameFormat: D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE,
                    InputFrameRate: DXGI_RATIONAL {
                        Numerator: fps,
                        Denominator: 1,
                    },
                    InputWidth: width,
                    InputHeight: height,
                    OutputFrameRate: DXGI_RATIONAL {
                        Numerator: fps,
                        Denominator: 1,
                    },
                    OutputWidth: width,
                    OutputHeight: height,
                    Usage: D3D11_VIDEO_USAGE_OPTIMAL_QUALITY,
                };

                let enumerator: ID3D11VideoProcessorEnumerator = video_dev
                    .CreateVideoProcessorEnumerator(&content_desc)
                    .map_err(|e| format!("CreateVideoProcessorEnumerator failed: {}", e))?;
                let processor: ID3D11VideoProcessor = video_dev
                    .CreateVideoProcessor(&enumerator, 0)
                    .map_err(|e| format!("CreateVideoProcessor failed: {}", e))?;

                // Pure 1:1 full-range sRGB (0..255) -> BT.709 HD NV12 (16..235) color conversion
                let rc = RECT {
                    left: 0,
                    top: 0,
                    right: width as i32,
                    bottom: height as i32,
                };
                video_ctx.VideoProcessorSetStreamSourceRect(&processor, 0, true, Some(&rc));
                video_ctx.VideoProcessorSetStreamDestRect(&processor, 0, true, Some(&rc));
                video_ctx.VideoProcessorSetOutputTargetRect(&processor, true, Some(&rc));
                video_ctx.VideoProcessorSetStreamAutoProcessingMode(&processor, 0, false);

                // D3D11_VIDEO_PROCESSOR_COLOR_SPACE bitfield (d3d11.h):
                //   bit 1: RGB_Range (0 = Full 0-255, 1 = Limited 16-235)
                //   bit 2: YCbCr_Matrix (0 = BT.601, 1 = BT.709)
                //   bits 4..5: Nominal_Range (1 = 16-235 Limited, 2 = 0-255 Full)
                // Input desktop BGRA is Full-Range (0-255); output NV12 is standard HD BT.709 (16-235).
                let in_cs = D3D11_VIDEO_PROCESSOR_COLOR_SPACE {
                    _bitfield: (1 << 2) | (2 << 4),
                };
                video_ctx.VideoProcessorSetStreamColorSpace(&processor, 0, &in_cs);
                let out_cs = D3D11_VIDEO_PROCESSOR_COLOR_SPACE {
                    _bitfield: (1 << 2) | (1 << 4),
                };
                video_ctx.VideoProcessorSetOutputColorSpace(&processor, &out_cs);

                let bgra_desc = D3D11_TEXTURE2D_DESC {
                    Width: width,
                    Height: height,
                    MipLevels: 1,
                    ArraySize: 1,
                    Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                    SampleDesc: DXGI_SAMPLE_DESC {
                        Count: 1,
                        Quality: 0,
                    },
                    Usage: D3D11_USAGE_DEFAULT,
                    BindFlags: (D3D11_BIND_RENDER_TARGET.0 | D3D11_BIND_SHADER_RESOURCE.0) as u32,
                    CPUAccessFlags: 0,
                    MiscFlags: 0,
                };
                let mut bgra_tex: Option<ID3D11Texture2D> = None;
                device
                    .CreateTexture2D(&bgra_desc, None, Some(&mut bgra_tex))
                    .map_err(|e| format!("CreateTexture2D(BGRA) failed: {}", e))?;
                let bgra_tex = bgra_tex.ok_or_else(|| "BGRA texture is null".to_string())?;

                let iv_desc = D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC {
                    FourCC: 0,
                    ViewDimension: D3D11_VPIV_DIMENSION_TEXTURE2D,
                    Anonymous: D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC_0 {
                        Texture2D: D3D11_TEX2D_VPIV {
                            MipSlice: 0,
                            ArraySlice: 0,
                        },
                    },
                };
                let mut input_view: Option<ID3D11VideoProcessorInputView> = None;
                video_dev
                    .CreateVideoProcessorInputView(
                        &bgra_tex,
                        &enumerator,
                        &iv_desc,
                        Some(&mut input_view),
                    )
                    .map_err(|e| format!("CreateVideoProcessorInputView failed: {}", e))?;
                let input_view = input_view.ok_or_else(|| "InputView is null".to_string())?;

                let nv12_desc = D3D11_TEXTURE2D_DESC {
                    Width: width,
                    Height: height,
                    MipLevels: 1,
                    ArraySize: 1,
                    Format: DXGI_FORMAT_NV12,
                    SampleDesc: DXGI_SAMPLE_DESC {
                        Count: 1,
                        Quality: 0,
                    },
                    Usage: D3D11_USAGE_DEFAULT,
                    BindFlags: D3D11_BIND_RENDER_TARGET.0 as u32,
                    CPUAccessFlags: 0,
                    MiscFlags: 0,
                };

                let ov_desc = D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC {
                    ViewDimension: D3D11_VPOV_DIMENSION_TEXTURE2D,
                    Anonymous: D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC_0 {
                        Texture2D: D3D11_TEX2D_VPOV { MipSlice: 0 },
                    },
                };

                let mut nv12_ring = Vec::with_capacity(NV12_RING_SIZE);
                for _ in 0..NV12_RING_SIZE {
                    let mut nv12_tex: Option<ID3D11Texture2D> = None;
                    device
                        .CreateTexture2D(&nv12_desc, None, Some(&mut nv12_tex))
                        .map_err(|e| format!("CreateTexture2D(NV12) failed: {}", e))?;
                    let nv12_tex = nv12_tex.ok_or_else(|| "NV12 texture is null".to_string())?;

                    let mut output_view: Option<ID3D11VideoProcessorOutputView> = None;
                    video_dev
                        .CreateVideoProcessorOutputView(
                            &nv12_tex,
                            &enumerator,
                            &ov_desc,
                            Some(&mut output_view),
                        )
                        .map_err(|e| format!("CreateVideoProcessorOutputView failed: {}", e))?;
                    let output_view = output_view.ok_or_else(|| "OutputView is null".to_string())?;
                    nv12_ring.push((nv12_tex, output_view));
                }

                Ok(Self {
                    video_ctx,
                    processor,
                    bgra_tex,
                    input_view,
                    nv12_ring,
                    width,
                    height,
                })
            }
        }

        fn copy_from_desktop(&self, ctx: &ID3D11DeviceContext, src: &ID3D11Texture2D) {
            unsafe {
                let mut src_desc = D3D11_TEXTURE2D_DESC::default();
                src.GetDesc(&mut src_desc);
                let copy_w = self.width.min(src_desc.Width);
                let copy_h = self.height.min(src_desc.Height);
                if copy_w == 0 || copy_h == 0 {
                    return;
                }
                let src_box = D3D11_BOX {
                    left: 0,
                    top: 0,
                    front: 0,
                    right: copy_w,
                    bottom: copy_h,
                    back: 1,
                };
                ctx.CopySubresourceRegion(&self.bgra_tex, 0, 0, 0, 0, src, 0, Some(&src_box));
            }
        }

        fn convert_to_nv12(&self, slot: usize) -> Result<&ID3D11Texture2D, String> {
            unsafe {
                let (ref nv12_tex, ref output_view) = self.nv12_ring[slot];
                let mut streams = [D3D11_VIDEO_PROCESSOR_STREAM {
                    Enable: true.into(),
                    OutputIndex: 0,
                    InputFrameOrField: 0,
                    PastFrames: 0,
                    FutureFrames: 0,
                    ppPastSurfaces: std::ptr::null_mut(),
                    pInputSurface: std::mem::ManuallyDrop::new(Some(self.input_view.clone())),
                    ppFutureSurfaces: std::ptr::null_mut(),
                    ppPastSurfacesRight: std::ptr::null_mut(),
                    pInputSurfaceRight: std::mem::ManuallyDrop::new(None),
                    ppFutureSurfacesRight: std::ptr::null_mut(),
                }];
                let res = self
                    .video_ctx
                    .VideoProcessorBlt(&self.processor, output_view, 0, &streams);
                // Release the cloned COM ref held inside ManuallyDrop
                std::mem::ManuallyDrop::drop(&mut streams[0].pInputSurface);
                std::mem::ManuallyDrop::drop(&mut streams[0].pInputSurfaceRight);
                res.map_err(|e| format!("VideoProcessorBlt failed: {}", e))?;
                Ok(nv12_tex)
            }
        }
    }

    fn recommended_bitrate(
        codec: VideoCodec,
        quality: VideoQuality,
        width: u32,
        height: u32,
        fps: u32,
    ) -> (u32, u32) {
        let pixels = u64::from(width) * u64::from(height);
        // 1080p60 base bitrates + quality score (0..100) tuned for crisp 3D gameplay
        let (base_1080p60, q_score): (u64, u32) = match (codec, quality) {
            (VideoCodec::H264, VideoQuality::Compact) => (14_000_000, 78),
            (VideoCodec::H265, VideoQuality::Compact) => (10_000_000, 78),
            (VideoCodec::H264, VideoQuality::High) => (30_000_000, 88),
            (VideoCodec::H265, VideoQuality::High) => (22_000_000, 88),
            (VideoCodec::H264, VideoQuality::Ultra) => (50_000_000, 95),
            (VideoCodec::H265, VideoQuality::Ultra) => (36_000_000, 95),
        };
        let res_scale = ((pixels as f64) / (1920.0 * 1080.0)).clamp(0.5, 2.5);
        let fps_scale = if fps <= 30 { 0.75 } else { 1.0 };
        (((base_1080p60 as f64) * res_scale * fps_scale) as u32, q_score)
    }

    fn apply_bt709_and_aperture(mt: &IMFMediaType, width: u32, height: u32) {
        unsafe {
            let _ = mt.SetUINT32(&MF_MT_YUV_MATRIX, MFVideoTransferMatrix_BT709.0 as u32);
            let _ = mt.SetUINT32(&MF_MT_VIDEO_PRIMARIES, MFVideoPrimaries_BT709.0 as u32);
            let _ = mt.SetUINT32(&MF_MT_TRANSFER_FUNCTION, MFVideoTransFunc_709.0 as u32);
            let _ = mt.SetUINT32(&MF_MT_VIDEO_NOMINAL_RANGE, MFNominalRange_16_235.0 as u32);
            let area = MFVideoArea {
                OffsetX: MFOffset { fract: 0, value: 0 },
                OffsetY: MFOffset { fract: 0, value: 0 },
                Area: SIZE {
                    cx: width as i32,
                    cy: height as i32,
                },
            };
            let area_bytes = std::slice::from_raw_parts(
                (&area as *const MFVideoArea) as *const u8,
                std::mem::size_of::<MFVideoArea>(),
            );
            let _ = mt.SetBlob(&MF_MT_MINIMUM_DISPLAY_APERTURE, area_bytes);
            let _ = mt.SetBlob(&MF_MT_GEOMETRIC_APERTURE, area_bytes);
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn create_sink_writer_for_codec(
        output_path: &Path,
        device_manager: &IMFDXGIDeviceManager,
        codec: VideoCodec,
        quality: VideoQuality,
        width: u32,
        height: u32,
        fps: u32,
        audio_sample_rate: Option<u32>,
    ) -> Result<(IMFSinkWriter, u32, Option<u32>), String> {
        unsafe {
            let mut attrs: Option<IMFAttributes> = None;
            MFCreateAttributes(&mut attrs, 4)
                .map_err(|e| format!("MFCreateAttributes failed: {}", e))?;
            let attrs = attrs.ok_or_else(|| "IMFAttributes is null".to_string())?;
            // Enable hardware NVENC / AMD AMF / Intel QSV transforms (without MF_LOW_LATENCY
            // so hardware encoder uses full lookahead & B-frames for sharp local MP4 recording)
            attrs
                .SetUINT32(&MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS, 1)
                .map_err(|e| format!("Set HARDWARE_TRANSFORMS failed: {}", e))?;
            attrs
                .SetUnknown(&MF_SINK_WRITER_D3D_MANAGER, device_manager)
                .map_err(|e| format!("Set D3D_MANAGER failed: {}", e))?;

            let wide_path: Vec<u16> = OsStr::new(output_path)
                .encode_wide()
                .chain(std::iter::once(0))
                .collect();
            let writer = MFCreateSinkWriterFromURL(PCWSTR(wide_path.as_ptr()), None, &attrs)
                .map_err(|e| format!("MFCreateSinkWriterFromURL failed: {}", e))?;

            let (bitrate, q_score) = recommended_bitrate(codec, quality, width, height, fps);

            // Output compressed stream media type (H.264 or H.265/HEVC)
            let out_type: IMFMediaType =
                MFCreateMediaType().map_err(|e| format!("MFCreateMediaType(out) failed: {}", e))?;
            out_type
                .SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)
                .map_err(|e| e.to_string())?;
            let subtype = match codec {
                VideoCodec::H264 => MFVideoFormat_H264,
                VideoCodec::H265 => MFVideoFormat_HEVC,
            };
            out_type
                .SetGUID(&MF_MT_SUBTYPE, &subtype)
                .map_err(|e| e.to_string())?;
            out_type
                .SetUINT32(&MF_MT_AVG_BITRATE, bitrate)
                .map_err(|e| e.to_string())?;
            out_type
                .SetUINT32(
                    &MF_MT_INTERLACE_MODE,
                    MFVideoInterlace_Progressive.0 as u32,
                )
                .map_err(|e| e.to_string())?;
            out_type
                .SetUINT64(&MF_MT_FRAME_SIZE, pack_u64(width, height))
                .map_err(|e| e.to_string())?;
            out_type
                .SetUINT64(&MF_MT_FRAME_RATE, pack_u64(fps, 1))
                .map_err(|e| e.to_string())?;
            out_type
                .SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, pack_u64(1, 1))
                .map_err(|e| e.to_string())?;
            if codec == VideoCodec::H264 {
                // High profile (100) enables 8x8 DCT for much sharper HUD text & foliage details
                let _ = out_type.SetUINT32(&MF_MT_MPEG2_PROFILE, 100);
            }
            apply_bt709_and_aperture(&out_type, width, height);

            let stream_idx = writer
                .AddStream(&out_type)
                .map_err(|e| format!("AddStream({:?}) failed: {}", codec, e))?;

            // Input uncompressed GPU surface media type (NV12, BT.709 HD)
            let in_type: IMFMediaType =
                MFCreateMediaType().map_err(|e| format!("MFCreateMediaType(in) failed: {}", e))?;
            in_type
                .SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)
                .map_err(|e| e.to_string())?;
            in_type
                .SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_NV12)
                .map_err(|e| e.to_string())?;
            in_type
                .SetUINT32(
                    &MF_MT_INTERLACE_MODE,
                    MFVideoInterlace_Progressive.0 as u32,
                )
                .map_err(|e| e.to_string())?;
            in_type
                .SetUINT64(&MF_MT_FRAME_SIZE, pack_u64(width, height))
                .map_err(|e| e.to_string())?;
            in_type
                .SetUINT64(&MF_MT_FRAME_RATE, pack_u64(fps, 1))
                .map_err(|e| e.to_string())?;
            in_type
                .SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, pack_u64(1, 1))
                .map_err(|e| e.to_string())?;
            apply_bt709_and_aperture(&in_type, width, height);

            // Configure Peak-Constrained VBR + B-frames + Quality preset via encoding parameters
            let mut enc_params: Option<IMFAttributes> = None;
            let enc_applied = if MFCreateAttributes(&mut enc_params, 8).is_ok() {
                if let Some(ref ep) = enc_params {
                    // 1 = PeakConstrainedVBR (bursts 1.5x during fast motion, stays sharp!)
                    let _ = ep.SetUINT32(&CODECAPI_AVENC_COMMON_RATE_CONTROL_MODE, 1);
                    let _ = ep.SetUINT32(&CODECAPI_AVENC_COMMON_MEAN_BITRATE, bitrate);
                    let _ = ep.SetUINT32(&CODECAPI_AVENC_COMMON_MAX_BITRATE, bitrate + bitrate / 2);
                    let _ = ep.SetUINT32(&CODECAPI_AVENC_COMMON_QUALITY, q_score);
                    let _ = ep.SetUINT32(&CODECAPI_AVENC_COMMON_QUALITY_VS_SPEED, 85);
                    let _ = ep.SetUINT32(&CODECAPI_AVENC_MPV_GOP_SIZE, fps * 2);
                    let _ = ep.SetUINT32(&CODECAPI_AVENC_MPV_DEFAULT_B_PICTURE_COUNT, 2);
                    if codec == VideoCodec::H264 {
                        let _ = ep.SetUINT32(&CODECAPI_AVENC_H264_CABAC_ENABLE, 1);
                    }
                    writer.SetInputMediaType(stream_idx, &in_type, ep).is_ok()
                } else {
                    false
                }
            } else {
                false
            };

            if !enc_applied {
                writer
                    .SetInputMediaType(stream_idx, &in_type, None)
                    .map_err(|e| format!("SetInputMediaType({:?}) failed: {}", codec, e))?;
            }

            // Optional AAC 192 kbps stereo audio stream (WASAPI Loopback game audio)
            let audio_stream_idx = audio_sample_rate.and_then(|sr| {
                match add_aac_audio_stream(&writer, sr) {
                    Ok(idx) => Some(idx),
                    Err(err) => {
                        log::warn!("AAC audio stream unavailable ({}), recording video only", err);
                        None
                    }
                }
            });

            writer
                .BeginWriting()
                .map_err(|e| format!("BeginWriting({:?}) failed: {}", codec, e))?;

            Ok((writer, stream_idx, audio_stream_idx))
        }
    }

    fn add_aac_audio_stream(writer: &IMFSinkWriter, sample_rate: u32) -> Result<u32, String> {
        unsafe {
            let sr = if sample_rate == 44100 { 44100 } else { 48000 };
            let out_type: IMFMediaType = MFCreateMediaType()
                .map_err(|e| format!("MFCreateMediaType(aac out) failed: {}", e))?;
            out_type
                .SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Audio)
                .map_err(|e| e.to_string())?;
            out_type
                .SetGUID(&MF_MT_SUBTYPE, &MFAudioFormat_AAC)
                .map_err(|e| e.to_string())?;
            out_type
                .SetUINT32(&MF_MT_AUDIO_BITS_PER_SAMPLE, 16)
                .map_err(|e| e.to_string())?;
            out_type
                .SetUINT32(&MF_MT_AUDIO_SAMPLES_PER_SECOND, sr)
                .map_err(|e| e.to_string())?;
            out_type
                .SetUINT32(&MF_MT_AUDIO_NUM_CHANNELS, 2)
                .map_err(|e| e.to_string())?;
            // 192 kbps = 24,000 bytes/sec (crisp stereo gameplay audio)
            out_type
                .SetUINT32(&MF_MT_AUDIO_AVG_BYTES_PER_SECOND, 24_000)
                .map_err(|e| e.to_string())?;
            let _ = out_type.SetUINT32(&MF_MT_AAC_PAYLOAD_TYPE, 0);
            let _ = out_type.SetUINT32(&MF_MT_AAC_AUDIO_PROFILE_LEVEL_INDICATION, 0x29);

            let stream_idx = writer
                .AddStream(&out_type)
                .map_err(|e| format!("AddStream(AAC) failed: {}", e))?;

            let in_type: IMFMediaType = MFCreateMediaType()
                .map_err(|e| format!("MFCreateMediaType(pcm in) failed: {}", e))?;
            in_type
                .SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Audio)
                .map_err(|e| e.to_string())?;
            in_type
                .SetGUID(&MF_MT_SUBTYPE, &MFAudioFormat_PCM)
                .map_err(|e| e.to_string())?;
            in_type
                .SetUINT32(&MF_MT_AUDIO_BITS_PER_SAMPLE, 16)
                .map_err(|e| e.to_string())?;
            in_type
                .SetUINT32(&MF_MT_AUDIO_SAMPLES_PER_SECOND, sr)
                .map_err(|e| e.to_string())?;
            in_type
                .SetUINT32(&MF_MT_AUDIO_NUM_CHANNELS, 2)
                .map_err(|e| e.to_string())?;
            in_type
                .SetUINT32(&MF_MT_AUDIO_BLOCK_ALIGNMENT, 4)
                .map_err(|e| e.to_string())?;
            in_type
                .SetUINT32(&MF_MT_AUDIO_AVG_BYTES_PER_SECOND, sr * 4)
                .map_err(|e| e.to_string())?;

            writer
                .SetInputMediaType(stream_idx, &in_type, None)
                .map_err(|e| format!("SetInputMediaType(PCM) failed: {}", e))?;

            Ok(stream_idx)
        }
    }

    fn write_pcm_audio_sample(
        writer: &IMFSinkWriter,
        audio_stream_idx: u32,
        pcm_stereo_i16: &[i16],
        pts_100ns: i64,
        dur_100ns: i64,
    ) -> Result<(), String> {
        if pcm_stereo_i16.is_empty() {
            return Ok(());
        }
        unsafe {
            let byte_len = (pcm_stereo_i16.len() * 2) as u32;
            let buffer: IMFMediaBuffer = MFCreateMemoryBuffer(byte_len)
                .map_err(|e| format!("MFCreateMemoryBuffer failed: {}", e))?;
            let mut dst_ptr: *mut u8 = std::ptr::null_mut();
            buffer
                .Lock(&mut dst_ptr, None, None)
                .map_err(|e| format!("Audio buffer Lock failed: {}", e))?;
            std::ptr::copy_nonoverlapping(
                pcm_stereo_i16.as_ptr() as *const u8,
                dst_ptr,
                byte_len as usize,
            );
            let _ = buffer.Unlock();
            buffer
                .SetCurrentLength(byte_len)
                .map_err(|e| format!("SetCurrentLength(audio) failed: {}", e))?;

            let sample: IMFSample =
                MFCreateSample().map_err(|e| format!("MFCreateSample(audio) failed: {}", e))?;
            sample
                .AddBuffer(&buffer)
                .map_err(|e| format!("AddBuffer(audio) failed: {}", e))?;
            sample
                .SetSampleTime(pts_100ns)
                .map_err(|e| format!("SetSampleTime(audio) failed: {}", e))?;
            sample
                .SetSampleDuration(dur_100ns)
                .map_err(|e| format!("SetSampleDuration(audio) failed: {}", e))?;
            writer
                .WriteSample(audio_stream_idx, &sample)
                .map_err(|e| format!("WriteSample(audio) failed: {}", e))?;
            Ok(())
        }
    }

    #[derive(Clone, Copy)]
    enum AudioSampleFmt {
        Float32,
        Pcm16,
        Pcm24,
        Pcm32,
    }

    const KSDATAFORMAT_SUBTYPE_IEEE_FLOAT: GUID =
        GUID::from_u128(0x00000003_0000_0010_8000_00aa00389b71);
    const WAVE_FORMAT_IEEE_FLOAT_TAG: u16 = 3;
    const WAVE_FORMAT_EXTENSIBLE_TAG: u16 = 0xFFFE;

    /// Zero-dependency Windows WASAPI Loopback capture for recording system/game audio.
    struct WasapiLoopbackCapture {
        audio_client: IAudioClient,
        capture_client: IAudioCaptureClient,
        src_fmt: AudioSampleFmt,
        src_channels: usize,
        src_rate: u32,
        dst_rate: u32,
        bytes_per_frame: usize,
    }

    impl WasapiLoopbackCapture {
        fn start() -> Result<Self, String> {
            unsafe {
                let enumerator: IMMDeviceEnumerator =
                    CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
                        .map_err(|e| format!("IMMDeviceEnumerator failed: {}", e))?;
                let device = enumerator
                    .GetDefaultAudioEndpoint(eRender, eConsole)
                    .map_err(|e| format!("GetDefaultAudioEndpoint failed: {}", e))?;
                let audio_client: IAudioClient = device
                    .Activate(CLSCTX_ALL, None)
                    .map_err(|e| format!("IAudioClient Activate failed: {}", e))?;
                let mix_ptr: *mut WAVEFORMATEX = audio_client
                    .GetMixFormat()
                    .map_err(|e| format!("GetMixFormat failed: {}", e))?;
                if mix_ptr.is_null() {
                    return Err("GetMixFormat returned null".to_string());
                }

                let wf = std::ptr::read_unaligned(mix_ptr);
                let src_channels = usize::from(wf.nChannels.max(1));
                let src_rate = wf.nSamplesPerSec.max(8000);
                let bits = wf.wBitsPerSample;
                let tag = wf.wFormatTag;

                let is_float = if tag == WAVE_FORMAT_IEEE_FLOAT_TAG {
                    true
                } else if tag == WAVE_FORMAT_EXTENSIBLE_TAG
                    && usize::from(wf.cbSize) >= 22
                {
                    let ext = std::ptr::read_unaligned(mix_ptr as *const WAVEFORMATEXTENSIBLE);
                    let sub = ext.SubFormat;
                    sub == KSDATAFORMAT_SUBTYPE_IEEE_FLOAT
                } else {
                    false
                };

                let src_fmt = if is_float && bits == 32 {
                    AudioSampleFmt::Float32
                } else if (tag == WAVE_FORMAT_PCM as u16 || tag == WAVE_FORMAT_EXTENSIBLE_TAG)
                    && bits == 16
                {
                    AudioSampleFmt::Pcm16
                } else if bits == 24 {
                    AudioSampleFmt::Pcm24
                } else if bits == 32 {
                    AudioSampleFmt::Pcm32
                } else {
                    CoTaskMemFree(Some(mix_ptr as *const _));
                    return Err(format!("Unsupported WASAPI mix format (tag={}, bits={})", tag, bits));
                };

                let bytes_per_frame = usize::from(wf.nBlockAlign).max(src_channels * usize::from(bits / 8));
                let dst_rate = if src_rate == 44100 { 44100 } else { 48000 };

                // 100 ms buffer so loopback never drops audio even at 30 FPS video ticks
                let init_res = audio_client.Initialize(
                    AUDCLNT_SHAREMODE_SHARED,
                    AUDCLNT_STREAMFLAGS_LOOPBACK,
                    1_000_000,
                    0,
                    mix_ptr,
                    None,
                );
                CoTaskMemFree(Some(mix_ptr as *const _));
                init_res.map_err(|e| format!("IAudioClient::Initialize(LOOPBACK) failed: {}", e))?;

                let capture_client: IAudioCaptureClient = audio_client
                    .GetService()
                    .map_err(|e| format!("GetService(IAudioCaptureClient) failed: {}", e))?;
                audio_client
                    .Start()
                    .map_err(|e| format!("IAudioClient::Start failed: {}", e))?;

                Ok(Self {
                    audio_client,
                    capture_client,
                    src_fmt,
                    src_channels,
                    src_rate,
                    dst_rate,
                    bytes_per_frame,
                })
            }
        }

        fn dst_sample_rate(&self) -> u32 {
            self.dst_rate
        }

        #[inline]
        fn read_channel_f32(&self, frame_bytes: &[u8], ch: usize) -> f32 {
            match self.src_fmt {
                AudioSampleFmt::Float32 => {
                    let o = ch * 4;
                    if o + 4 <= frame_bytes.len() {
                        f32::from_le_bytes([
                            frame_bytes[o],
                            frame_bytes[o + 1],
                            frame_bytes[o + 2],
                            frame_bytes[o + 3],
                        ])
                    } else {
                        0.0
                    }
                }
                AudioSampleFmt::Pcm16 => {
                    let o = ch * 2;
                    if o + 2 <= frame_bytes.len() {
                        f32::from(i16::from_le_bytes([frame_bytes[o], frame_bytes[o + 1]]))
                            / 32768.0
                    } else {
                        0.0
                    }
                }
                AudioSampleFmt::Pcm24 => {
                    let o = ch * 3;
                    if o + 3 <= frame_bytes.len() {
                        let b0 = i32::from(frame_bytes[o]);
                        let b1 = i32::from(frame_bytes[o + 1]) << 8;
                        let b2 = (i32::from(frame_bytes[o + 2] as i8)) << 16;
                        ((b0 | b1 | b2) as f32) / 8_388_608.0
                    } else {
                        0.0
                    }
                }
                AudioSampleFmt::Pcm32 => {
                    let o = ch * 4;
                    if o + 4 <= frame_bytes.len() {
                        let v = i32::from_le_bytes([
                            frame_bytes[o],
                            frame_bytes[o + 1],
                            frame_bytes[o + 2],
                            frame_bytes[o + 3],
                        ]);
                        (v as f32) / 2_147_483_648.0
                    } else {
                        0.0
                    }
                }
            }
        }

        fn drain_stereo_i16(&self, out: &mut Vec<i16>) {
            out.clear();
            let mut raw_stereo: Vec<(f32, f32)> = Vec::new();
            unsafe {
                loop {
                    let pkt_len = match self.capture_client.GetNextPacketSize() {
                        Ok(n) if n > 0 => n,
                        _ => break,
                    };
                    let mut data_ptr: *mut u8 = std::ptr::null_mut();
                    let mut num_frames: u32 = 0;
                    let mut flags: u32 = 0;
                    if self
                        .capture_client
                        .GetBuffer(&mut data_ptr, &mut num_frames, &mut flags, None, None)
                        .is_err()
                    {
                        break;
                    }
                    let nf = num_frames as usize;
                    if nf > 0 {
                        let is_silent = (flags & (AUDCLNT_BUFFERFLAGS_SILENT.0 as u32)) != 0
                            || data_ptr.is_null();
                        if is_silent {
                            raw_stereo.resize(raw_stereo.len() + nf, (0.0, 0.0));
                        } else {
                            let total_bytes = nf * self.bytes_per_frame;
                            let bytes = std::slice::from_raw_parts(data_ptr, total_bytes);
                            raw_stereo.reserve(nf);
                            for f in 0..nf {
                                let fb = &bytes[f * self.bytes_per_frame..(f + 1) * self.bytes_per_frame];
                                let (l, r) = if self.src_channels == 1 {
                                    let m = self.read_channel_f32(fb, 0);
                                    (m, m)
                                } else if self.src_channels >= 6 {
                                    // Standard ITU 5.1/7.1 downmix to stereo
                                    let fl = self.read_channel_f32(fb, 0);
                                    let fr = self.read_channel_f32(fb, 1);
                                    let fc = self.read_channel_f32(fb, 2);
                                    let sl = self.read_channel_f32(fb, 4);
                                    let sr = self.read_channel_f32(fb, 5);
                                    (fl + 0.707 * fc + 0.707 * sl, fr + 0.707 * fc + 0.707 * sr)
                                } else {
                                    (self.read_channel_f32(fb, 0), self.read_channel_f32(fb, 1))
                                };
                                raw_stereo.push((l, r));
                            }
                        }
                    }
                    let _ = self.capture_client.ReleaseBuffer(num_frames);
                    if pkt_len == 0 {
                        break;
                    }
                }
            }

            if raw_stereo.is_empty() {
                return;
            }

            let to_i16 = |v: f32| -> i16 { (v.clamp(-1.0, 1.0) * 32767.0).round() as i16 };

            if self.src_rate == self.dst_rate {
                out.reserve(raw_stereo.len() * 2);
                for (l, r) in raw_stereo {
                    out.push(to_i16(l));
                    out.push(to_i16(r));
                }
            } else {
                // Linear resample to 48 kHz for 96/192 kHz DACs
                let out_frames = ((raw_stereo.len() as u64) * u64::from(self.dst_rate)
                    / u64::from(self.src_rate))
                    .max(1) as usize;
                out.reserve(out_frames * 2);
                let step = (self.src_rate as f64) / (self.dst_rate as f64);
                let last = raw_stereo.len() - 1;
                for i in 0..out_frames {
                    let pos = (i as f64) * step;
                    let idx = (pos as usize).min(last);
                    let next = (idx + 1).min(last);
                    let frac = (pos - (idx as f64)) as f32;
                    let (l0, r0) = raw_stereo[idx];
                    let (l1, r1) = raw_stereo[next];
                    out.push(to_i16(l0 + (l1 - l0) * frac));
                    out.push(to_i16(r0 + (r1 - r0) * frac));
                }
            }
        }
    }

    impl Drop for WasapiLoopbackCapture {
        fn drop(&mut self) {
            unsafe {
                let _ = self.audio_client.Stop();
            }
        }
    }

    fn write_nv12_sample(
        writer: &IMFSinkWriter,
        stream_idx: u32,
        nv12_tex: &ID3D11Texture2D,
        pts_100ns: i64,
        dur_100ns: i64,
    ) -> Result<(), String> {
        unsafe {
            let buffer: IMFMediaBuffer =
                MFCreateDXGISurfaceBuffer(&ID3D11Texture2D::IID, nv12_tex, 0, false)
                    .map_err(|e| format!("MFCreateDXGISurfaceBuffer failed: {}", e))?;
            if let Ok(buf2d) = buffer.cast::<IMF2DBuffer>() {
                if let Ok(len) = buf2d.GetContiguousLength() {
                    let _ = buffer.SetCurrentLength(len);
                }
            }
            let sample: IMFSample =
                MFCreateSample().map_err(|e| format!("MFCreateSample failed: {}", e))?;
            sample
                .AddBuffer(&buffer)
                .map_err(|e| format!("AddBuffer failed: {}", e))?;
            sample
                .SetSampleTime(pts_100ns)
                .map_err(|e| format!("SetSampleTime failed: {}", e))?;
            sample
                .SetSampleDuration(dur_100ns)
                .map_err(|e| format!("SetSampleDuration failed: {}", e))?;
            writer
                .WriteSample(stream_idx, &sample)
                .map_err(|e| format!("WriteSample failed: {}", e))?;
            Ok(())
        }
    }

    fn acquire_duplication(
        output1: &IDXGIOutput1,
        device: &ID3D11Device,
    ) -> Result<IDXGIOutputDuplication, String> {
        unsafe {
            if let Ok(output5) = output1.cast::<IDXGIOutput5>() {
                let formats = [DXGI_FORMAT_B8G8R8A8_UNORM];
                if let Ok(dup) = output5.DuplicateOutput1(device, 0, &formats) {
                    return Ok(dup);
                }
            }
            output1
                .DuplicateOutput(device)
                .map_err(|e| format!("DXGI DuplicateOutput failed: {:?}", e))
        }
    }

    /// Fallback GDI-to-GPU texture capture when DXGI Desktop Duplication returns E_ACCESSDENIED
    /// (e.g. another capture app holds the slot, Optimus hybrid GPU, or exclusive fullscreen switch).
    /// Still feeds the GPU ID3D11VideoProcessor -> Hardware NVENC/AMF/QSV IMFSinkWriter!
    struct GdiGpuCapture {
        gdi_tex: ID3D11Texture2D,
        surface1: IDXGISurface1,
        mon_left: i32,
        mon_top: i32,
        width: i32,
        height: i32,
        logged_err: bool,
    }

    impl GdiGpuCapture {
        fn new(
            device: &ID3D11Device,
            mon_left: i32,
            mon_top: i32,
            width: u32,
            height: u32,
        ) -> Result<Self, String> {
            unsafe {
                let desc = D3D11_TEXTURE2D_DESC {
                    Width: width,
                    Height: height,
                    MipLevels: 1,
                    ArraySize: 1,
                    Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                    SampleDesc: DXGI_SAMPLE_DESC {
                        Count: 1,
                        Quality: 0,
                    },
                    Usage: D3D11_USAGE_DEFAULT,
                    BindFlags: D3D11_BIND_RENDER_TARGET.0 as u32,
                    CPUAccessFlags: 0,
                    MiscFlags: D3D11_RESOURCE_MISC_GDI_COMPATIBLE.0 as u32,
                };
                let mut gdi_tex: Option<ID3D11Texture2D> = None;
                device
                    .CreateTexture2D(&desc, None, Some(&mut gdi_tex))
                    .map_err(|e| format!("CreateTexture2D(GDI) failed: {}", e))?;
                let gdi_tex = gdi_tex.ok_or_else(|| "GDI texture is null".to_string())?;
                let surface1: IDXGISurface1 = gdi_tex
                    .cast()
                    .map_err(|e| format!("IDXGISurface1 unavailable: {}", e))?;
                Ok(Self {
                    gdi_tex,
                    surface1,
                    mon_left,
                    mon_top,
                    width: width as i32,
                    height: height as i32,
                    logged_err: false,
                })
            }
        }

        fn capture_into(&mut self, ctx: &ID3D11DeviceContext, converter: &VideoColorConverter) -> bool {
            unsafe {
                let screen_dc = GetDC(None);
                if screen_dc.is_invalid() {
                    return false;
                }
                let ok = match self.surface1.GetDC(true) {
                    Ok(dst_dc) => {
                        let blt_res = BitBlt(
                            dst_dc,
                            0,
                            0,
                            self.width,
                            self.height,
                            Some(screen_dc),
                            self.mon_left,
                            self.mon_top,
                            SRCCOPY,
                        );
                        let _ = self.surface1.ReleaseDC(None);
                        match blt_res {
                            Ok(()) => {
                                converter.copy_from_desktop(ctx, &self.gdi_tex);
                                true
                            }
                            Err(e) => {
                                if !self.logged_err {
                                    log::warn!("GDI BitBlt fallback failed: {:?}", e);
                                    self.logged_err = true;
                                }
                                false
                            }
                        }
                    }
                    Err(e) => {
                        if !self.logged_err {
                            log::warn!("IDXGISurface1::GetDC failed: {:?}", e);
                            self.logged_err = true;
                        }
                        false
                    }
                };
                let _ = ReleaseDC(None, screen_dc);
                ok
            }
        }
    }

    pub fn record_loop(
        output_path: &Path,
        requested_codec: VideoCodec,
        quality: VideoQuality,
        fps: u32,
        target_hwnd: Option<isize>,
        stop_flag: &AtomicBool,
    ) -> Result<VideoFinishInfo, String> {
        // Desktop Duplication requires per-monitor DPI awareness on the calling thread
        unsafe {
            let _ = SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        }
        let _timer_guard = HighResTimerGuard::new();
        let _guard = ComMfGuard::init()?;
        let (adapter, output1, mon_left, mon_top, raw_w, raw_h) =
            select_adapter_and_output(target_hwnd)?;
        let width = raw_w & !1;
        let height = raw_h & !1;
        if width < 64 || height < 64 {
            return Err("Display dimensions too small for video encoding".to_string());
        }

        let (device, ctx) = create_d3d11_device(&adapter)?;

        // Bind D3D11 device into a Media Foundation DXGI Device Manager for zero-copy hardware encode
        let mut reset_token: u32 = 0;
        let mut dev_mgr: Option<IMFDXGIDeviceManager> = None;
        unsafe {
            MFCreateDXGIDeviceManager(&mut reset_token, &mut dev_mgr)
                .map_err(|e| format!("MFCreateDXGIDeviceManager failed: {}", e))?;
        }
        let dev_mgr = dev_mgr.ok_or_else(|| "IMFDXGIDeviceManager is null".to_string())?;
        unsafe {
            dev_mgr
                .ResetDevice(&device, reset_token)
                .map_err(|e| format!("ResetDevice failed: {}", e))?;
        }

        let converter = VideoColorConverter::new(&device, &ctx, width, height, fps)?;

        // Start WASAPI Loopback system/game audio capture (gracefully optional if no audio output)
        let audio_capture: Option<WasapiLoopbackCapture> = match WasapiLoopbackCapture::start() {
            Ok(cap) => {
                log::info!(
                    "WASAPI Loopback audio capture started ({} Hz -> {} Hz stereo AAC 192 kbps)",
                    cap.src_rate,
                    cap.dst_sample_rate()
                );
                Some(cap)
            }
            Err(err) => {
                log::warn!("WASAPI audio loopback unavailable ({}), recording video only", err);
                None
            }
        };
        let audio_sr = audio_capture.as_ref().map(|a| a.dst_sample_rate());

        // Try requested codec; if H.265/HEVC MFT is unavailable, seamlessly fall back to H.264
        let (writer, stream_idx, audio_stream_idx, codec_used) = match create_sink_writer_for_codec(
            output_path,
            &dev_mgr,
            requested_codec,
            quality,
            width,
            height,
            fps,
            audio_sr,
        ) {
            Ok((w, v_idx, a_idx)) => (w, v_idx, a_idx, requested_codec),
            Err(hevc_err) if requested_codec == VideoCodec::H265 => {
                log::warn!(
                    "H.265/HEVC encoder unavailable ({}), falling back to H.264",
                    hevc_err
                );
                let _ = std::fs::remove_file(output_path);
                let (w, v_idx, a_idx) = create_sink_writer_for_codec(
                    output_path,
                    &dev_mgr,
                    VideoCodec::H264,
                    quality,
                    width,
                    height,
                    fps,
                    audio_sr,
                )?;
                (w, v_idx, a_idx, VideoCodec::H264)
            }
            Err(e) => return Err(e),
        };

        // Primary: Zero-copy DXGI Desktop Duplication; Fallback: GDI-to-GPU surface -> GPU VideoProcessor -> NVENC/AMF/QSV
        let mut duplication: Option<IDXGIOutputDuplication> =
            match acquire_duplication(&output1, &device) {
                Ok(dup) => Some(dup),
                Err(err) => {
                    log::info!(
                        "DXGI Desktop Duplication unavailable ({}), using GDI-to-GPU hardware encoder path",
                        err
                    );
                    None
                }
            };
        let mut gdi_fallback: Option<GdiGpuCapture> = if duplication.is_none() {
            Some(GdiGpuCapture::new(&device, mon_left, mon_top, width, height)?)
        } else {
            None
        };

        let frame_interval = Duration::from_nanos(1_000_000_000u64 / u64::from(fps));
        let dur_100ns = (10_000_000i64) / i64::from(fps);
        let timeout_ms = (1000 / fps).clamp(8, 33);

        let start_inst = Instant::now();
        let mut next_frame_at = start_inst;
        let mut last_pts_100ns: i64 = -dur_100ns;
        let mut ring_idx: usize = 0;
        let mut last_valid_slot: Option<usize> = None;
        let mut frames_written: u64 = 0;

        // Audio sync state (monotonic frame counter aligned to start_inst)
        let mut audio_frames_written: u64 = 0;
        let mut pcm_buf: Vec<i16> = Vec::with_capacity(8192);
        // Drain any stale pre-start WASAPI loopback packets before entering the main loop
        if let Some(ref cap) = audio_capture {
            cap.drain_stereo_i16(&mut pcm_buf);
            pcm_buf.clear();
        }

        while !stop_flag.load(Ordering::Acquire) {
            let now = Instant::now();
            if now < next_frame_at {
                let wait = next_frame_at - now;
                if wait > Duration::from_millis(2) {
                    std::thread::sleep((wait - Duration::from_millis(1)).min(Duration::from_millis(10)));
                    continue;
                }
                while Instant::now() < next_frame_at {
                    std::thread::yield_now();
                }
            }
            next_frame_at += frame_interval;
            let now_after = Instant::now();
            if next_frame_at + frame_interval < now_after {
                next_frame_at = now_after + frame_interval;
            }

            if duplication.is_none() && gdi_fallback.is_none() {
                duplication = acquire_duplication(&output1, &device).ok();
                if duplication.is_none() {
                    gdi_fallback =
                        GdiGpuCapture::new(&device, mon_left, mon_top, width, height).ok();
                }
                if duplication.is_none() && gdi_fallback.is_none() {
                    std::thread::sleep(Duration::from_millis(50));
                    continue;
                }
            }

            let mut got_new_frame = false;
            if let Some(ref dup) = duplication {
                let mut frame_info = DXGI_OUTDUPL_FRAME_INFO::default();
                let mut desktop_res = None;
                let acquire_res =
                    unsafe { dup.AcquireNextFrame(timeout_ms, &mut frame_info, &mut desktop_res) };

                match acquire_res {
                    Ok(()) => {
                        if let Some(res) = desktop_res {
                            if let Ok(tex) = res.cast::<ID3D11Texture2D>() {
                                converter.copy_from_desktop(&ctx, &tex);
                                got_new_frame = true;
                            }
                        }
                        unsafe {
                            let _ = dup.ReleaseFrame();
                        }
                    }
                    Err(e) if e.code() == DXGI_ERROR_WAIT_TIMEOUT => {
                        // Static screen — reuse the most recent converted NV12 frame
                    }
                    Err(e) if e.code() == DXGI_ERROR_ACCESS_LOST => {
                        // Fullscreen / UAC mode transition — drop & recreate duplication next tick
                        duplication = None;
                        continue;
                    }
                    Err(_) => {
                        duplication = None;
                        continue;
                    }
                }
            } else if let Some(ref mut gdi) = gdi_fallback {
                got_new_frame = gdi.capture_into(&ctx, &converter);
            }

            let slot_to_write = if got_new_frame {
                let slot = ring_idx;
                ring_idx = (ring_idx + 1) % NV12_RING_SIZE;
                match converter.convert_to_nv12(slot) {
                    Ok(_) => {
                        last_valid_slot = Some(slot);
                        Some(slot)
                    }
                    Err(err) => {
                        log::warn!("BGRA->NV12 VideoProcessorBlt failed: {}", err);
                        last_valid_slot
                    }
                }
            } else {
                last_valid_slot
            };

            if let Some(slot) = slot_to_write {
                let elapsed_100ns = (start_inst.elapsed().as_nanos() / 100) as i64;
                let pts = if frames_written == 0 {
                    0
                } else {
                    elapsed_100ns.max(last_pts_100ns + 10_000)
                };
                let (ref nv12_tex, _) = converter.nv12_ring[slot];
                if let Err(err) = write_nv12_sample(&writer, stream_idx, nv12_tex, pts, dur_100ns) {
                    log::warn!("Skipping benchmark video frame: {}", err);
                } else {
                    last_pts_100ns = pts;
                    frames_written += 1;
                }
            }

            // Drain WASAPI Loopback audio & keep lip-synced with video clock
            if let (Some(ref cap), Some(a_idx)) = (&audio_capture, audio_stream_idx) {
                let sr = u64::from(cap.dst_sample_rate());
                let wall_100ns = (start_inst.elapsed().as_nanos() / 100) as i64;
                let audio_pts_100ns = ((audio_frames_written * 10_000_000) / sr) as i64;

                cap.drain_stereo_i16(&mut pcm_buf);
                if !pcm_buf.is_empty() {
                    let pkt_frames = (pcm_buf.len() / 2) as u64;
                    let pkt_dur_100ns = ((pkt_frames * 10_000_000) / sr) as i64;
                    // If audio lagged behind wall clock during a silent period, pad silence first
                    let gap_100ns = wall_100ns - (audio_pts_100ns + pkt_dur_100ns);
                    if gap_100ns > 600_000 {
                        let gap_frames = (((gap_100ns as u64) * sr) / 10_000_000).min(sr) as usize;
                        if gap_frames > 0 {
                            let silence = vec![0i16; gap_frames * 2];
                            let s_dur = ((gap_frames as u64 * 10_000_000) / sr) as i64;
                            if write_pcm_audio_sample(&writer, a_idx, &silence, audio_pts_100ns, s_dur)
                                .is_ok()
                            {
                                audio_frames_written += gap_frames as u64;
                            }
                        }
                    }
                    let next_pts = ((audio_frames_written * 10_000_000) / sr) as i64;
                    if write_pcm_audio_sample(&writer, a_idx, &pcm_buf, next_pts, pkt_dur_100ns)
                        .is_ok()
                    {
                        audio_frames_written += pkt_frames;
                    }
                } else if wall_100ns - audio_pts_100ns > 1_000_000 && frames_written > 0 {
                    // System silent for >100ms: write 100ms of silence so AAC stream stays continuous
                    let silent_frames = (sr / 10) as usize;
                    let silence = vec![0i16; silent_frames * 2];
                    let s_dur = ((silent_frames as u64 * 10_000_000) / sr) as i64;
                    if write_pcm_audio_sample(&writer, a_idx, &silence, audio_pts_100ns, s_dur)
                        .is_ok()
                    {
                        audio_frames_written += silent_frames as u64;
                    }
                }
            }
        }

        // Flush hardware encoder & write MP4 moov atom
        unsafe {
            if let Err(err) = writer.Finalize() {
                log::warn!("IMFSinkWriter::Finalize failed: {:?}", err);
            }
        }

        Ok(VideoFinishInfo {
            path: output_path.to_path_buf(),
            codec_used,
            frames_written,
        })
    }

    #[cfg(test)]
    pub fn test_gpu_encode_synthetic(
        output_path: &Path,
        requested_codec: VideoCodec,
        width: u32,
        height: u32,
        fps: u32,
        num_frames: u32,
    ) -> Result<VideoFinishInfo, String> {
        let _guard = ComMfGuard::init()?;
        let (adapter, _output1, _l, _t, _w, _h) = select_adapter_and_output(None)?;
        let (device, ctx) = create_d3d11_device(&adapter)?;

        let mut reset_token: u32 = 0;
        let mut dev_mgr: Option<IMFDXGIDeviceManager> = None;
        unsafe {
            MFCreateDXGIDeviceManager(&mut reset_token, &mut dev_mgr)
                .map_err(|e| format!("MFCreateDXGIDeviceManager failed: {}", e))?;
        }
        let dev_mgr = dev_mgr.ok_or_else(|| "IMFDXGIDeviceManager is null".to_string())?;
        unsafe {
            dev_mgr
                .ResetDevice(&device, reset_token)
                .map_err(|e| format!("ResetDevice failed: {}", e))?;
        }

        let converter = VideoColorConverter::new(&device, &ctx, width, height, fps)?;

        let test_sr = 48_000u32;
        let (writer, stream_idx, audio_stream_idx, codec_used) = match create_sink_writer_for_codec(
            output_path,
            &dev_mgr,
            requested_codec,
            VideoQuality::High,
            width,
            height,
            fps,
            Some(test_sr),
        ) {
            Ok((w, v_idx, a_idx)) => (w, v_idx, a_idx, requested_codec),
            Err(hevc_err) if requested_codec == VideoCodec::H265 => {
                log::warn!("Synthetic test: H.265 unavailable ({}), falling back to H.264", hevc_err);
                let _ = std::fs::remove_file(output_path);
                let (w, v_idx, a_idx) = create_sink_writer_for_codec(
                    output_path,
                    &dev_mgr,
                    VideoCodec::H264,
                    VideoQuality::High,
                    width,
                    height,
                    fps,
                    Some(test_sr),
                )?;
                (w, v_idx, a_idx, VideoCodec::H264)
            }
            Err(e) => return Err(e),
        };

        let row_pitch = width * 4;
        let mut pixels = vec![0u8; (row_pitch * height) as usize];
        let dur_100ns = 10_000_000i64 / i64::from(fps);
        let mut frames_written: u64 = 0;
        let samples_per_frame = (test_sr / fps) as usize;
        let mut pcm_frame = vec![0i16; samples_per_frame * 2];

        for f in 0..num_frames {
            // Paint a simple animated color gradient so the hardware encoder encodes real motion
            let shift = (f * 8) as u8;
            for y in 0..height {
                let row_off = (y * row_pitch) as usize;
                let g = ((y * 255) / height) as u8;
                for x in 0..width {
                    let i = row_off + (x * 4) as usize;
                    pixels[i] = (x as u8).wrapping_add(shift); // B
                    pixels[i + 1] = g;                           // G
                    pixels[i + 2] = shift;                       // R
                    pixels[i + 3] = 255;                         // A
                }
            }
            unsafe {
                ctx.UpdateSubresource(
                    &converter.bgra_tex,
                    0,
                    None,
                    pixels.as_ptr() as *const _,
                    row_pitch,
                    0,
                );
            }
            let slot = (f as usize) % NV12_RING_SIZE;
            converter.convert_to_nv12(slot)?;
            let (ref nv12_tex, _) = converter.nv12_ring[slot];
            let pts = i64::from(f) * dur_100ns;
            write_nv12_sample(&writer, stream_idx, nv12_tex, pts, dur_100ns)?;
            if let Some(a_idx) = audio_stream_idx {
                let base_sample = (f as usize) * samples_per_frame;
                for s in 0..samples_per_frame {
                    let t = ((base_sample + s) as f64) / f64::from(test_sr);
                    let v = ((2.0 * std::f64::consts::PI * 440.0 * t).sin() * 8000.0) as i16;
                    pcm_frame[s * 2] = v;
                    pcm_frame[s * 2 + 1] = v;
                }
                write_pcm_audio_sample(&writer, a_idx, &pcm_frame, pts, dur_100ns)?;
            }
            frames_written += 1;
        }

        unsafe {
            writer
                .Finalize()
                .map_err(|e| format!("IMFSinkWriter::Finalize failed: {:?}", e))?;
        }

        Ok(VideoFinishInfo {
            path: output_path.to_path_buf(),
            codec_used,
            frames_written,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_safe_video_filename() {
        let p = build_benchmark_video_path("Black Myth: Wukong / Test*", None);
        let name = p.file_name().unwrap().to_string_lossy();
        assert!(name.starts_with("Black_Myth__Wukong___Test_"));
        assert!(name.ends_with(".mp4"));

        let custom = std::env::temp_dir().join("igt_custom_vid_test");
        let p2 = build_benchmark_video_path("ForHonor", custom.to_str());
        assert_eq!(p2.parent(), Some(custom.as_path()));
        let _ = std::fs::remove_dir(&custom);
    }

    #[cfg(windows)]
    #[test]
    fn hardware_gpu_encode_pipeline_test() {
        let _ = env_logger::builder()
            .is_test(true)
            .filter_level(log::LevelFilter::Info)
            .try_init();
        for codec in [VideoCodec::H264, VideoCodec::H265] {
            let tmp = std::env::temp_dir().join(format!(
                "igt_gpu_encode_{}_{}.mp4",
                codec.as_str(),
                uuid::Uuid::new_v4()
            ));
            let info = win_impl::test_gpu_encode_synthetic(&tmp, codec, 1280, 720, 30, 30)
                .unwrap_or_else(|e| panic!("GPU hardware encode {:?} failed: {}", codec, e));
            let bytes = std::fs::read(&info.path).expect("encoded mp4 must exist");
            eprintln!(
                "[GpuEncodeTest] requested={:?} actual={:?} frames={} size={} bytes",
                codec,
                info.codec_used,
                info.frames_written,
                bytes.len()
            );
            assert_eq!(info.frames_written, 30);
            assert!(
                bytes.len() > 8192,
                "MP4 output should be > 8 KB, got {}",
                bytes.len()
            );
            assert_eq!(&bytes[4..8], b"ftyp", "MP4 container must start with ftyp box");
            assert!(
                bytes.windows(4).any(|w| w == b"moov"),
                "MP4 container must contain finalized moov atom"
            );
            assert!(
                bytes.windows(4).any(|w| w == b"mp4a"),
                "MP4 container must contain muxed AAC audio track (mp4a)"
            );
            let _ = std::fs::remove_file(&info.path);
        }
    }

    #[cfg(windows)]
    #[test]
    fn hardware_video_capture_smoke_test() {
        let _ = env_logger::builder()
            .is_test(true)
            .filter_level(log::LevelFilter::Info)
            .try_init();
        for codec in [VideoCodec::H264, VideoCodec::H265] {
            let tmp = std::env::temp_dir().join(format!(
                "igt_video_smoke_{}_{}.mp4",
                codec.as_str(),
                uuid::Uuid::new_v4()
            ));
            let rec = match VideoRecorder::start(tmp.clone(), codec, VideoQuality::High, 30, None) {
                Ok(r) => r,
                Err(err) => {
                    eprintln!("Skipping hardware video capture ({:?}): {}", codec, err);
                    return;
                }
            };
            std::thread::sleep(std::time::Duration::from_millis(1200));
            let saved = rec.stop();
            match saved {
                Some(saved_path) => {
                    let meta = std::fs::metadata(&saved_path).expect("saved mp4 must exist");
                    let header = std::fs::read(&saved_path).expect("read mp4");
                    eprintln!(
                        "[VideoSmokeTest] {:?} SUCCESS -> {} bytes ({})",
                        codec,
                        meta.len(),
                        saved_path
                    );
                    assert!(
                        meta.len() > 4096,
                        "mp4 size should be > 4 KB, got {}",
                        meta.len()
                    );
                    assert!(header.len() >= 12);
                    assert_eq!(
                        &header[4..8],
                        b"ftyp",
                        "output file must be a valid MP4 container"
                    );
                    let _ = std::fs::remove_file(&saved_path);
                }
                None => {
                    eprintln!("[VideoSmokeTest] {:?} returned None (no frames or encoder error)", codec);
                    let _ = std::fs::remove_file(&tmp);
                }
            }
        }
    }
}
