fn main() {
    // Tauri embeds the default window icon into the Rust binary in development.
    // Track every source format so an icon replacement always rebuilds that binary.
    println!("cargo:rerun-if-changed=icons/icon.png");
    println!("cargo:rerun-if-changed=icons/icon.icns");
    println!("cargo:rerun-if-changed=icons/icon.ico");
    tauri_build::build()
}
