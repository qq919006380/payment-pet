"""Pack larger desktop frames directly from the approved pet animation strips."""

import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
from unittest.mock import patch

from PIL import Image


def sha256(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def build_atlas(source, extractor_path, desktop):
    spec = importlib.util.spec_from_file_location("pet_extractor", extractor_path)
    extractor = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(extractor)

    codex = desktop / "assets/pets/pancake"
    approved = json.loads((codex / "asset-info.json").read_text())
    atlas_info = approved["atlas"]
    cell_w, cell_h = atlas_info["cell_width"], atlas_info["cell_height"]
    atlas = Image.new("RGBA", (2 * atlas_info["width"], 2 * atlas_info["height"]))
    calibration = json.loads((source / "qa/scale-calibration.json").read_text())
    transforms = {(record["state"], record["frame"]): record for record in calibration["frames"]}
    sources = json.loads((source / "qa/alpha-cleanup-report.json").read_text())["rows"]
    source_hashes = {row["state"]: row["cleanedSha256"] for row in sources}

    for row in approved["rows"]:
        state = row["state"]
        path = source / "cleaned" / f"{state}.png"
        if sha256(path) != source_hashes[state]:
            raise ValueError(f"Approved source strip has changed: {state}")
        with Image.open(path) as image:
            strip = extractor.remove_chroma_background(image, (255, 0, 255), 96)
        # Reuse the same grouping and viewports but keep their original resolution until packing.
        with patch.object(extractor, "fit_viewport_to_cell", side_effect=lambda viewport: viewport):
            viewports = extractor.extract_stable_slot_frames(strip, row["frames"])
        for index, viewport in enumerate(viewports):
            transform = transforms.get((state, index))
            reference_dir = "qa/pre-calibration" if transform else "frames"
            with Image.open(source / reference_dir / state / f"{index:02}.png") as reference:
                if extractor.fit_viewport_to_cell(viewport).tobytes() != reference.convert("RGBA").tobytes():
                    raise ValueError(f"Extraction no longer matches approved frame {state}/{index}")

            scale = min((cell_w - 10) / viewport.width, (cell_h - 10) / viewport.height, 1)
            width, height = round(viewport.width * scale), round(viewport.height * scale)
            left, top = (cell_w - width) // 2, (cell_h - height) // 2
            if transform:
                sx, sy = transform["actualScaleXY"]
                ox, oy = transform["rasterOffsetXY"]
                left, top = left * sx + ox, top * sy + oy
                width, height = width * sx, height * sy
            sprite = viewport.resize((round(width * 2), round(height * 2)), Image.Resampling.LANCZOS)
            cell = Image.new("RGBA", (cell_w * 2, cell_h * 2))
            cell.alpha_composite(sprite, (round(left * 2), round(top * 2)))
            bounds = cell.getbbox()
            if not bounds or bounds[0] < 2 or bounds[1] < 2 or bounds[2] > cell.width - 2 or bounds[3] > cell.height - 2:
                raise ValueError(f"Frame touches a cell edge: {state}/{index}")
            atlas.paste(cell, (index * cell.width, row["row"] * cell.height))

    output = desktop.parents[1] / "packages/pet-visuals/assets/desktop-pet/spritesheet.webp"
    output.parent.mkdir(parents=True, exist_ok=True)
    atlas.save(output, lossless=True, method=6)
    metadata = {
        "width": atlas.width,
        "height": atlas.height,
        "cellWidth": cell_w * 2,
        "cellHeight": cell_h * 2,
        "sha256": sha256(output),
        "codexAtlasSha256": sha256(codex / "spritesheet.webp"),
        "sourceStripsSha256": source_hashes,
    }
    output.with_name("asset-info.json").write_text(json.dumps(metadata, indent=2) + "\n")
    print(f"Packed {sum(row['frames'] for row in approved['rows'])} frames into {atlas.width}×{atlas.height} ({output.stat().st_size:,} bytes)")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="Archive containing cleaned strips and frame QA")
    parser.add_argument("extractor", type=Path, help="Path to hatch-pet extract_strip_frames.py")
    args = parser.parse_args()
    build_atlas(args.source, args.extractor, Path(__file__).resolve().parents[1])
