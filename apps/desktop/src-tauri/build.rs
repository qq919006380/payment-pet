fn main() {
    #[cfg(target_os = "macos")]
    {
        cc::Build::new()
            .file("native/power.m")
            .file("native/presentation.m")
            .file("native/sound.m")
            .flag("-fobjc-arc")
            .compile("pancake_power");
        println!("cargo:rustc-link-lib=framework=AppKit");
        println!("cargo:rustc-link-lib=framework=CoreGraphics");
        println!("cargo:rerun-if-changed=native/power.m");
        println!("cargo:rerun-if-changed=native/presentation.m");
        println!("cargo:rerun-if-changed=native/sound.m");
    }
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        cc::Build::new()
            .cpp(true)
            .file("native/presentation.cpp")
            .compile("pancake_presentation");
        for library in ["comctl32", "dwmapi", "wtsapi32", "ole32", "uuid", "user32"] {
            println!("cargo:rustc-link-lib={library}");
        }
        println!("cargo:rerun-if-changed=native/presentation.cpp");
    }
    tauri_build::build();
}
