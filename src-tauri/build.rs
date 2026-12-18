use std::{env, fs, path::PathBuf, process::Command};

fn main() {
    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        locked_rack_bridge();
    }
    locales();
    tauri_build::build()
}

/// Rust's words (i18n.rs): every `locales/{ar,en}/*.json`, compiled in, so a
/// new namespace is a new file and nothing else.
fn locales() {
    println!("cargo:rerun-if-changed=locales");
    let manifest = PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    let mut code = String::new();
    for (language, name) in [("ar", "AR_FILES"), ("en", "EN_FILES")] {
        let dir = manifest.join("locales").join(language);
        let mut files: Vec<PathBuf> = fs::read_dir(&dir)
            .unwrap_or_else(|err| panic!("{}: {err}", dir.display()))
            .map(|entry| entry.expect("locales entry").path())
            .filter(|path| path.extension().is_some_and(|ext| ext == "json"))
            .collect();
        files.sort();
        code.push_str(&format!("const {name}: &[(&str, &str)] = &[\n"));
        for path in files {
            let namespace = path.file_name().expect("a file").to_string_lossy();
            code.push_str(&format!(
                "    ({namespace:?}, include_str!({:?})),\n",
                path.display().to_string()
            ));
        }
        code.push_str("];\n");
    }
    let out = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR"));
    fs::write(out.join("locales.rs"), code).expect("write locales.rs");
}

/// The locked rack's bridge to CryptoKit (phase 13b): swift/LockedRack.swift
/// compiled into a static library and linked with the Swift runtime the OS
/// ships in /usr/lib/swift. No crate and no swift-rs: swiftc and the linker
/// alone, as the spike proved signed like raff (ad-hoc, hardened runtime).
fn locked_rack_bridge() {
    const SOURCE: &str = "swift/LockedRack.swift";
    println!("cargo:rerun-if-changed={SOURCE}");
    println!("cargo:rerun-if-env-changed=MACOSX_DEPLOYMENT_TARGET");
    // Another Xcode or SDK builds the library again.
    println!("cargo:rerun-if-env-changed=DEVELOPER_DIR");
    println!("cargo:rerun-if-env-changed=SDKROOT");

    let out = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR"));
    let arch = match env::var("CARGO_CFG_TARGET_ARCH").as_deref() {
        Ok("aarch64") => "arm64",
        Ok("x86_64") => "x86_64",
        other => panic!("the locked rack's bridge has no Swift target for {other:?}"),
    };
    // tauri build sets this from bundle.macOS.minimumSystemVersion; a plain
    // cargo build gets the same floor, so the library and raff agree.
    let floor = env::var("MACOSX_DEPLOYMENT_TARGET").unwrap_or_else(|_| "12.0".into());
    let target = format!("{arch}-apple-macos{floor}");

    let swiftc = Command::new("xcrun")
        .args(["swiftc", "-emit-library", "-static", "-parse-as-library"])
        .args(["-module-name", "LockedRack", "-swift-version", "5", "-O"])
        .args(["-target", &target, SOURCE, "-o"])
        .arg(out.join("liblockedrack.a"))
        .output()
        .expect(
            "could not start xcrun (raff builds a Swift library: Xcode or its command line tools)",
        );
    if !swiftc.status.success() {
        panic!(
            "swiftc could not build {SOURCE}:\n{}",
            String::from_utf8_lossy(&swiftc.stderr)
        );
    }

    // The toolchain's back-deployment shims (libswiftCompatibility*.a), which
    // the library's objects ask for by name, and the SDK's runtime stubs.
    let swift = PathBuf::from(xcrun(&["--find", "swift"]));
    let toolchain = swift
        .parent()
        .and_then(|bin| bin.parent())
        .expect("swift lives in <toolchain>/usr/bin")
        .join("lib/swift/macosx");
    let sdk = xcrun(&["--show-sdk-path"]);
    println!("cargo:rustc-link-search=native={}", out.display());
    println!("cargo:rustc-link-lib=static=lockedrack");
    println!("cargo:rustc-link-search=native={}", toolchain.display());
    println!("cargo:rustc-link-search=native={sdk}/usr/lib/swift");
    println!("cargo:rustc-link-arg=-Wl,-rpath,/usr/lib/swift");
    for framework in [
        "AppKit",
        "CryptoKit",
        "Foundation",
        "IOKit",
        "LocalAuthentication",
        "Security",
    ] {
        println!("cargo:rustc-link-lib=framework={framework}");
    }
}

fn xcrun(args: &[&str]) -> String {
    let o = Command::new("xcrun").args(args).output().expect("xcrun");
    assert!(o.status.success(), "xcrun {args:?} failed");
    String::from_utf8(o.stdout)
        .expect("xcrun prints UTF-8")
        .trim()
        .to_string()
}
