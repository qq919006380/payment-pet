use std::path::Path;

pub fn play(path: &Path) -> Result<(), String> {
    if !path.is_file() {
        return Err("Coin sound unavailable".into());
    }
    #[cfg(target_os = "macos")]
    {
        let path = std::ffi::CString::new(path.as_os_str().as_encoded_bytes())
            .map_err(|_| "Coin sound unavailable")?;
        if unsafe { pancake_play_coins(path.as_ptr()) } {
            Ok(())
        } else {
            Err("Coin sound unavailable".into())
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        let path: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
        // SND_FILENAME | SND_ASYNC | SND_NODEFAULT: one clip, no fallback beep.
        if unsafe { PlaySoundW(path.as_ptr(), std::ptr::null_mut(), 0x0002_0003) } == 0 {
            Err("Coin sound unavailable".into())
        } else {
            Ok(())
        }
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        Err("Coin sound is unsupported on this platform".into())
    }
}

#[cfg(target_os = "macos")]
extern "C" {
    fn pancake_play_coins(path: *const std::ffi::c_char) -> bool;
}

#[cfg(windows)]
#[link(name = "winmm")]
extern "system" {
    fn PlaySoundW(sound: *const u16, module: *mut std::ffi::c_void, flags: u32) -> i32;
}

#[cfg(test)]
mod tests {
    #[test]
    fn bundled_coin_clip_is_short_non_silent_unclipped_pcm() {
        let bytes = include_bytes!("../../../../packages/pet-visuals/assets/audio/coins.wav");
        assert_eq!(&bytes[0..4], b"RIFF");
        assert_eq!(&bytes[8..16], b"WAVEfmt ");
        assert_eq!(u16::from_le_bytes(bytes[20..22].try_into().unwrap()), 1);
        let channels = u16::from_le_bytes(bytes[22..24].try_into().unwrap());
        assert_eq!(channels, 2);
        let rate = u32::from_le_bytes(bytes[24..28].try_into().unwrap());
        assert_eq!(rate, 44100);
        assert_eq!(u16::from_le_bytes(bytes[34..36].try_into().unwrap()), 16);
        assert_eq!(&bytes[36..40], b"data");
        let length = u32::from_le_bytes(bytes[40..44].try_into().unwrap()) as usize;
        assert_eq!(bytes.len(), length + 44);
        let duration = length as f64 / 2.0 / channels as f64 / rate as f64;
        assert!((3.6..=3.8).contains(&duration));
        let peak = bytes[44..]
            .chunks_exact(2)
            .map(|sample| i16::from_le_bytes(sample.try_into().unwrap()).unsigned_abs())
            .max()
            .unwrap();
        assert!(peak > 1000 && peak < 32767);
    }
}
