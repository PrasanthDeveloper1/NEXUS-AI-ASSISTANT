# NEXUS OmniParser detector adapter

This adapter uses the MIT licensed `icon_detect_v3/model.pt` TorchScript
detector. It intentionally excludes OmniParser's caption model and AGPL-based
older detector. It returns unnamed candidate boxes only; NEXUS must match them
to the live screenshot and its OCR before acting.

The Python worker imports `util/yolov9.py` from the locally downloaded
`NEXUS-Git-Repositories/OmniParser` checkout. Keep that repository available
at the user's Downloads path or set `NEXUS_REPOSITORIES_DIR` to its parent.

The isolated environment is CPU PyTorch because the large CUDA wheel download
was unavailable in this setup. This fallback runs only when both NEXUS UIA
readers return no controls and can take several seconds per screen.

To recreate the Python environment on Windows:

```powershell
python -m venv resources/omniparser-venv
resources/omniparser-venv/Scripts/python.exe -m pip install -r resources/omniparser/requirements.runtime.txt
```

The detector weights and their folder-specific MIT license are kept under
`weights/icon_detect_v3/`.
