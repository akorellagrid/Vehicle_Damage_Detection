import yaml
import shutil
from pathlib import Path
from ultralytics import YOLO

def train_plate_detector():
    config_path = Path("configs/plate_config.yaml")
    with open(config_path) as f:
        cfg = yaml.safe_load(f)

    model = YOLO(cfg["model"]["weights"])

    results = model.train(
        data     = cfg["training"]["data"],
        epochs   = cfg["training"]["epochs"],
        imgsz    = cfg["training"]["imgsz"],
        batch    = cfg["training"]["batch"],
        patience = cfg["training"]["patience"],
        device   = cfg["training"]["device"],
        optimizer= cfg["training"]["optimizer"],
        lr0      = cfg["training"]["lr0"],
        augment  = cfg["training"]["augment"],
        mosaic   = cfg["training"]["mosaic"],
        fliplr   = cfg["training"]["fliplr"],
        degrees  = cfg["training"]["degrees"],
        project  = "runs/number_plate",
        name     = "detector",
        exist_ok = True,
    )

    best = Path("runs/number_plate/detector/weights/best.pt")
    output = Path(cfg["model"]["output_path"])
    output.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy(best, output)
    print(f"✅ Plate detector saved to {output}")
    return results

if __name__ == "__main__":
    train_plate_detector()