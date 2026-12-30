"""Pack one Iskra checkpoint for the server-side JS transformer."""
import base64
import json

import numpy as np


def quantize(path):
    with path.open("rb") as f:
        header = json.loads(f.read(int.from_bytes(f.read(8), "little")))
        data = f.read()
    encoded = {}
    for key, item in header.items():
        if key == "__metadata__":
            continue
        a, b = item["data_offsets"]
        dtype = {"F32": "<f", "I64": "<i8"}[item["dtype"]]
        values = np.frombuffer(data[a:b], dtype=dtype).reshape(item["shape"])
        if values.ndim == 1:
            encoded[key] = values.tolist()
        else:
            scales = (abs(values).max(axis=1) / 127).clip(min=1e-10)
            quantized = (values / scales[:, None]).round().clip(-127, 127).astype(np.int8)
            blob = scales.tobytes() + quantized.tobytes()
            encoded[key] = [values.shape[1], base64.b64encode(blob).decode()]
    return encoded
