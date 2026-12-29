import os
import sys
from pathlib import Path

runtime = Path(__file__).resolve().parent
sys.path.insert(0, str(runtime))
from install.local import prepare_local_model
from server.server import main

target = Path(sys.argv[1])
bundle = target.parent.parent
model = prepare_local_model(
    target, bundle / "draft", mmproj=bundle / "vision/mmproj.gguf",
    models_dir=Path(os.environ["SPLASH_DATA_DIR"]) / "models",
)
sys.argv[1:2] = [str(model), "--binary", str(runtime / "engine/splash")]
main()
