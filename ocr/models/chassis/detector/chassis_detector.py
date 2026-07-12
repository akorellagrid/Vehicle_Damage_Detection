import yaml
from pathlib import Path
from ultralytics import YOLO

def train_chassis_detector():
    config_path = Path("configs/chassis_config.yaml")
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
        degrees  = cfg["training"]["degrees"],
        fliplr   = cfg["training"]["fliplr"],
        project  = "runs/chassis",
        name     = "detector",
        exist_ok = True,
    )

    # Copy best weights to models folder
    best = Path("runs/chassis/detector/weights/best.pt")
    output = Path(cfg["model"]["output_path"])
    output.parent.mkdir(parents=True, exist_ok=True)
    import shutil
    shutil.copy(best, output)
    print(f"✅ Chassis detector saved to {output}")
    return results

if __name__ == "__main__":
    train_chassis_detector()