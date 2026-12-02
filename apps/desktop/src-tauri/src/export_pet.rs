use sha2::{Digest, Sha256};
use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::Path,
};
use zip::{write::SimpleFileOptions, ZipWriter};

const COUNTS: [u32; 9] = [6, 8, 8, 4, 5, 8, 6, 6, 6];

pub fn validate_sheet(bytes: &[u8]) -> Result<(), String> {
    let rgba = image::load_from_memory(bytes)
        .map_err(|_| "Invalid pet image")?
        .to_rgba8();
    if rgba.dimensions() != (1536, 1872) {
        return Err("Invalid Codex V1 dimensions".into());
    }
    for (row, count) in COUNTS.iter().enumerate() {
        for col in 0..8 {
            let visible = (0..208).any(|y| {
                (0..192).any(|x| rgba.get_pixel(col * 192 + x, row as u32 * 208 + y)[3] > 0)
            });
            if visible != (col < *count) {
                return Err("Invalid used or unused pet frame".into());
            }
        }
    }
    Ok(())
}

/// Export only bundled public assets; the archive never reads CLI configuration.
pub fn export(resources: &Path, output: &Path) -> Result<(), String> {
    if !output.is_absolute() || output.extension().and_then(|v| v.to_str()) != Some("zip") {
        return Err("Choose an absolute ZIP filename".into());
    }
    let sheet =
        fs::read(resources.join("pet/spritesheet.webp")).map_err(|_| "Missing pet image")?;
    validate_sheet(&sheet)?;
    let manifest = serde_json::to_vec_pretty(&serde_json::json!({
        "id": "pancake", "displayName": "Pancake", "description": "A mint-green Pancake companion with a soft paper texture.",
        "spritesheetPath": "spritesheet.webp"
    }))
    .map_err(|_| "Invalid manifest")?;
    let readme = b"Pancake for Codex\n\nCodex sprite format V1: 1536x1872, 8x9, 192x208 cells.\n\nExtract the archive. Copy its pancake folder into your Codex Home pets directory.\nmacOS default: ~/.codex/pets/pancake/\nWindows default: %USERPROFILE%\\.codex\\pets\\pancake\\\nIf CODEX_HOME is customized, use that directory instead.\nPreserve any existing pet folder; use a different folder name if needed.\nOpen Codex Settings > Pets, refresh, and select Pancake.\nAvailability depends on your Codex client version and workspace.\n\nThis is appearance only. Payment celebrations remain in Pancake Pet.\nNo credentials or payment data are included.\nCompatibility: matches the official OpenAI hatch-pet V1 contract. Actual client\nimport must be verified separately; structural validation is not import evidence.\n";
    let sums = format!(
        "{:x}  pancake/spritesheet.webp\n{:x}  pancake/pet.json\n",
        Sha256::digest(&sheet),
        Sha256::digest(&manifest)
    );
    let file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(output)
        .map_err(|_| "File exists or destination is unavailable")?;
    let result = (|| {
        let mut zip = ZipWriter::new(file);
        let options =
            SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        for (name, data) in [
            ("pancake/pet.json", manifest.as_slice()),
            ("pancake/spritesheet.webp", sheet.as_slice()),
            ("README.txt", readme.as_slice()),
            ("SHA256SUMS", sums.as_bytes()),
        ] {
            zip.start_file(name, options)
                .map_err(|_| "Cannot write archive")?;
            zip.write_all(data).map_err(|_| "Cannot write archive")?;
        }
        if let Ok(preview) = fs::read(resources.join("pet/preview.gif")) {
            zip.start_file("preview.gif", options)
                .map_err(|_| "Cannot write preview")?;
            zip.write_all(&preview)
                .map_err(|_| "Cannot write preview")?;
        }
        zip.finish()
            .map_err(|_| "Cannot finish archive")?
            .sync_all()
            .map_err(|_| "Cannot save archive")?;
        Ok::<(), &str>(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(output);
    }
    result.map_err(str::to_string)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_non_image_and_preserves_existing_output() {
        assert!(validate_sheet(b"not an image").is_err());
        assert!(export(Path::new("missing"), Path::new("relative.zip")).is_err());
    }

    #[test]
    fn bundled_export_has_fixed_public_entries_and_preserves_existing_files() {
        use std::io::Read;
        let resources = Path::new(env!("CARGO_MANIFEST_DIR")).join("../assets/pets/pancake");
        let directory = std::env::temp_dir().join(format!("pancake-export-{}", std::process::id()));
        fs::create_dir_all(directory.join("pet")).unwrap();
        let sheet = fs::read(resources.join("spritesheet.webp")).unwrap();
        validate_sheet(&sheet).unwrap();
        fs::write(directory.join("pet/spritesheet.webp"), &sheet).unwrap();
        fs::write(directory.join("config.json"), "PRIVATE_TEST_CREDENTIAL").unwrap();
        let output = directory.join("pancake.zip");
        let _ = fs::remove_file(&output);
        export(&directory, &output).unwrap();
        let original = fs::read(&output).unwrap();
        assert!(export(&directory, &output).is_err());
        assert_eq!(original, fs::read(&output).unwrap());
        let mut archive = zip::ZipArchive::new(std::io::Cursor::new(original)).unwrap();
        let names: Vec<String> = archive.file_names().map(String::from).collect();
        assert_eq!(
            names,
            [
                "pancake/pet.json",
                "pancake/spritesheet.webp",
                "README.txt",
                "SHA256SUMS"
            ]
        );
        let mut manifest = String::new();
        archive
            .by_name("pancake/pet.json")
            .unwrap()
            .read_to_string(&mut manifest)
            .unwrap();
        let value: serde_json::Value = serde_json::from_str(&manifest).unwrap();
        assert_eq!(value.as_object().unwrap().len(), 4);
        assert_eq!(value["spritesheetPath"], "spritesheet.webp");
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn used_and_unused_cells_are_checked() {
        let mut image = image::RgbaImage::new(1536, 1872);
        let mut bytes = std::io::Cursor::new(Vec::new());
        for (row, count) in COUNTS.iter().enumerate() {
            for col in 0..*count {
                image.put_pixel(
                    col * 192 + 10,
                    row as u32 * 208 + 10,
                    image::Rgba([255, 200, 0, 255]),
                );
            }
        }
        image.write_to(&mut bytes, image::ImageFormat::Png).unwrap();
        validate_sheet(bytes.get_ref()).unwrap();
        image.put_pixel(7 * 192 + 10, 10, image::Rgba([255, 200, 0, 255]));
        bytes = std::io::Cursor::new(Vec::new());
        image.write_to(&mut bytes, image::ImageFormat::Png).unwrap();
        assert!(validate_sheet(bytes.get_ref()).is_err());
    }
}
