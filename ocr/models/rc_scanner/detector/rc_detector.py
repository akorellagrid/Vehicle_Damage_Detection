import yaml
import shutil
from pathlib import Path
from ultralytics import YOLO

def train_rc_detector():
    config_path = Path("configs/rc_config.yaml")
    with open(config_path) as f:
        cfg = yaml.safe_load(f)

    model = YOLO(cfg["model"]["weights"])

    results = model.train(
        data        = cfg["training"]["data"],
        epochs      = cfg["training"]["epochs"],
        imgsz       = cfg["training"]["imgsz"],
        batch       = cfg["training"]["batch"],
        patience    = cfg["training"]["patience"],
        device      = cfg["training"]["device"],
        optimizer   = cfg["training"]["optimizer"],
        lr0         = cfg["training"]["lr0"],
        augment     = cfg["training"]["augment"],
        mosaic      = cfg["training"]["mosaic"],
        degrees     = cfg["training"]["degrees"],
        perspective = cfg["training"]["perspective"],
        project     = "runs/rc_scanner",
        name        = "detector",
        exist_ok    = True,
    )

    best = Path("runs/rc_scanner/detector/weights/best.pt")
    output = Path(cfg["model"]["output_path"])
    output.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy(best, output)
    print(f"✅ RC detector saved to {output}")
    return results

if __name__ == "__main__":
    train_rc_detector()