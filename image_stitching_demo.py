"""
image_stitching_demo.py — Image stitching + grid compositor demo.

Run:
    streamlit run image_stitching_demo.py

Install (if needed):
    pip install stitching
"""

import tempfile
from pathlib import Path

import cv2
import numpy as np
import streamlit as st
from PIL import Image, ImageDraw, ImageFont
from stitching import AffineStitcher, Stitcher

# ── Page ──────────────────────────────────────────────────────────────────────
st.set_page_config(page_title="Image Stitching Demo", layout="wide")
st.title("Image Stitching & Grid Compositor Demo")

# ── Sidebar settings ──────────────────────────────────────────────────────────
st.sidebar.header("Mode")

mode = st.sidebar.radio(
    "Mode",
    ["2×2 Grid", "4×1 Strip", "Panorama (Stitcher)", "Flat/Affine (AffineStitcher)"],
    help=(
        "Grid/Strip: always works — arranges images with labels. Great for VLM input.\n"
        "Panorama/Affine: classical stitching — needs overlapping flat-scene images."
    ),
)

# Stitching-only settings (hidden for grid modes)
if "Grid" not in mode and "Strip" not in mode:
    st.sidebar.header("Stitcher Settings")
    detector   = st.sidebar.selectbox("Feature detector", ["sift", "orb", "brisk", "akaze"])
    confidence = st.sidebar.slider("Confidence threshold", 0.0, 1.0, 0.1, 0.05)
    crop       = st.sidebar.checkbox("Crop black borders", value=True)
    verbose    = st.sidebar.checkbox("Show intermediate steps", value=True)
else:
    # Grid settings
    st.sidebar.header("Grid Settings")
    cell_w  = st.sidebar.slider("Cell width (px)", 400, 1200, 640, 40)
    cell_h  = st.sidebar.slider("Cell height (px)", 300, 900, 480, 40)
    show_labels = st.sidebar.checkbox("Show view labels", value=True)
    label_color = st.sidebar.color_picker("Label colour", "#FFFFFF")
    save_grid   = st.sidebar.checkbox("Download button", value=True)

# ── Upload ────────────────────────────────────────────────────────────────────
st.subheader("1. Upload Images")

view_names = ["Front", "Left", "Right", "Rear"]

if "Grid" in mode or "Strip" in mode:
    st.caption("Label each image by its view — order: Front, Left, Right, Rear.")
    cols = st.columns(4)
    files = []
    for col, label in zip(cols, view_names):
        f = col.file_uploader(label, type=["jpg", "jpeg", "png", "webp"], key=label)
        files.append(f)
    files = [f for f in files if f is not None]
    if len(files) < 2:
        st.info("Upload at least 2 view images to build the grid.")
        st.stop()
else:
    files = st.file_uploader(
        "Upload 2–4 overlapping images (left → right order)",
        type=["jpg", "jpeg", "png", "webp"],
        accept_multiple_files=True,
    )
    if not files or len(files) < 2:
        st.info("Upload at least 2 images to start.")
        st.stop()
    if len(files) > 4:
        st.warning("Using first 4 images only.")
        files = files[:4]

# ── Preview uploaded images ───────────────────────────────────────────────────
preview_cols = st.columns(len(files))
for col, f in zip(preview_cols, files):
    col.image(f, caption=f.name, use_container_width=True)


# ── Helpers ───────────────────────────────────────────────────────────────────

def load_pil(f) -> Image.Image:
    f.seek(0)
    return Image.open(f).convert("RGB")


def hex_to_rgb(hex_color: str):
    h = hex_color.lstrip("#")
    return tuple(int(h[i:i+2], 16) for i in (0, 2, 4))


def add_label(img: Image.Image, text: str, color_hex: str) -> Image.Image:
    draw = ImageDraw.Draw(img)
    # Semi-transparent black bar at the bottom
    bar_h = max(36, img.height // 12)
    draw.rectangle([0, img.height - bar_h, img.width, img.height], fill=(0, 0, 0, 180))
    rgb = hex_to_rgb(color_hex)
    try:
        font = ImageFont.truetype("/System/Library/Fonts/Helvetica.ttc", size=bar_h - 8)
    except Exception:
        font = ImageFont.load_default()
    bbox = draw.textbbox((0, 0), text, font=font)
    tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
    draw.text(
        ((img.width - tw) // 2, img.height - bar_h + (bar_h - th) // 2 - 2),
        text, fill=rgb, font=font,
    )
    return img


def build_grid_2x2(images, labels, cell_w, cell_h, show_labels, label_color) -> Image.Image:
    """Arrange up to 4 images in a 2×2 grid."""
    # Pad to 4 slots with blank images
    slots = list(images) + [Image.new("RGB", (cell_w, cell_h), (30, 30, 30))] * (4 - len(images))
    slot_labels = list(labels) + [""] * (4 - len(labels))

    cells = []
    for img, lbl in zip(slots, slot_labels):
        cell = img.resize((cell_w, cell_h), Image.LANCZOS)
        if show_labels and lbl:
            cell = add_label(cell, lbl, label_color)
        cells.append(np.array(cell))

    top    = np.hstack([cells[0], cells[1]])
    bottom = np.hstack([cells[2], cells[3]])
    grid   = np.vstack([top, bottom])
    return Image.fromarray(grid)


def build_strip_4x1(images, labels, cell_w, cell_h, show_labels, label_color) -> Image.Image:
    """Arrange up to 4 images in a horizontal 4×1 strip."""
    cells = []
    for img, lbl in zip(images, labels):
        cell = img.resize((cell_w, cell_h), Image.LANCZOS)
        if show_labels and lbl:
            cell = add_label(cell, lbl, label_color)
        cells.append(np.array(cell))
    strip = np.hstack(cells)
    return Image.fromarray(strip)


# ── Grid modes ────────────────────────────────────────────────────────────────
if "Grid" in mode or "Strip" in mode:
    st.subheader("2. Result")

    pil_images = [load_pil(f) for f in files]

    # Assign view labels: use the uploader key (Front/Left/Right/Rear) as label
    # We reconstruct from which uploaders were filled.
    used_labels = []
    for lbl, f_orig in zip(view_names, [None, None, None, None]):
        pass  # placeholder — labels come from upload order

    # Simpler: labels in the order files were uploaded
    filled = [(lbl, f) for lbl, f in zip(view_names, [
        st.session_state.get("Front"),
        st.session_state.get("Left"),
        st.session_state.get("Right"),
        st.session_state.get("Rear"),
    ]) if f is not None]

    # Fallback: just use the file names as labels
    if not filled:
        used_labels = [f.name.split(".")[0] for f in files]
        pil_images_ordered = pil_images
    else:
        used_labels    = [lbl for lbl, _ in filled]
        pil_images_ordered = [load_pil(f) for _, f in filled]

    if "Grid" in mode:
        result_img = build_grid_2x2(
            pil_images_ordered, used_labels, cell_w, cell_h, show_labels, label_color
        )
        caption = "2×2 Grid — all 4 views in one image"
    else:
        result_img = build_strip_4x1(
            pil_images_ordered, used_labels, cell_w, cell_h, show_labels, label_color
        )
        caption = "4×1 Strip — all views in a horizontal band"

    st.image(result_img, caption=caption, use_container_width=True)

    if save_grid:
        import io
        buf = io.BytesIO()
        result_img.save(buf, format="JPEG", quality=92)
        st.download_button(
            "Download grid image",
            data=buf.getvalue(),
            file_name="multi_view_grid.jpg",
            mime="image/jpeg",
        )

    st.info(
        "**Tip:** This grid image can be passed directly to Qwen as a single image. "
        "The VLM sees all views at once and can reason across them — "
        "e.g. 'the dent visible in the Front view connects to the scratch in the Left view'."
    )
    st.stop()


# ── Classical stitching modes ─────────────────────────────────────────────────
st.subheader("2. Stitching Result")

# Save to temp files
tmp_paths = []
for f in files:
    f.seek(0)
    tmp = tempfile.NamedTemporaryFile(suffix=Path(f.name).suffix, delete=False)
    tmp.write(f.read())
    tmp.flush()
    tmp_paths.append(tmp.name)


def make_stitcher(mode_str, detector, confidence, crop):
    cls = AffineStitcher if "Affine" in mode_str else Stitcher
    return cls(detector=detector, confidence_threshold=confidence, crop=crop)


def show_panorama(panorama, caption="Stitched Panorama"):
    st.image(
        Image.fromarray(cv2.cvtColor(panorama, cv2.COLOR_BGR2RGB)),
        caption=caption,
        use_container_width=True,
    )


def show_intermediate(verbose_dir):
    verbose_path = Path(verbose_dir)
    step_files = sorted(verbose_path.glob("*.jpg")) + sorted(verbose_path.glob("*.png"))
    if step_files:
        st.subheader("3. Intermediate Steps")
        st.caption("Keypoint detection → RANSAC matches → warped images → seam lines → blend.")
        for img_path in step_files:
            st.image(
                str(img_path),
                caption=img_path.stem.replace("_", " ").title(),
                use_container_width=True,
            )


try:
    stitcher = make_stitcher(mode, detector, confidence, crop)

    if verbose:
        with tempfile.TemporaryDirectory() as verbose_dir:
            try:
                panorama = stitcher.stitch_verbose(tmp_paths, verbose_dir=verbose_dir)
            except Exception as e:
                if "Invalid Contour" in str(e) and crop:
                    st.warning("Crop failed (Invalid Contour) — retrying without cropping.")
                    stitcher = make_stitcher(mode, detector, confidence, crop=False)
                    panorama = stitcher.stitch_verbose(tmp_paths, verbose_dir=verbose_dir)
                else:
                    raise
            show_panorama(panorama)
            show_intermediate(verbose_dir)
    else:
        try:
            panorama = stitcher.stitch(tmp_paths)
        except Exception as e:
            if "Invalid Contour" in str(e) and crop:
                st.warning("Crop failed (Invalid Contour) — retrying without cropping.")
                stitcher = make_stitcher(mode, detector, confidence, crop=False)
                panorama = stitcher.stitch(tmp_paths)
            else:
                raise
        show_panorama(panorama)

except Exception as e:
    st.error(f"Stitching failed: {e}")
    st.markdown("""
**Common reasons stitching fails on car images:**
- Camera translated in 3D (walked around the car) — homography assumes rotation only
- Curved surfaces (bumper, hood, door) break the flat-plane assumption
- Not enough overlapping features between shots

**Use the 2×2 Grid or 4×1 Strip mode instead** — always works, and can be fed
directly to a VLM as a single multi-view image.
""")
