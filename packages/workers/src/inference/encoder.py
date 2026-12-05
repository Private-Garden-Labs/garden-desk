import json
import struct
import sys
from pathlib import Path

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

model = Path(sys.argv[1])
tokenizer = Tokenizer.from_file(str(model.with_name("tokenizer.json")))
session = ort.InferenceSession(str(model), providers=["CPUExecutionProvider"])
empty_cache = {
    item.name: np.empty((1, item.shape[1], 0, item.shape[3]), dtype=np.float32)
    for item in session.get_inputs() if item.name.startswith("past_key_values.")
}


def encode(text, limit):
    tokens = tokenizer.encode(text).ids
    if not tokens or len(tokens) > limit:
        raise ValueError("context_size_exceeds_hardware_cap")
    ids = np.asarray([tokens], dtype=np.int64)
    inputs = {
        **empty_cache,
        "input_ids": ids,
        "attention_mask": np.ones_like(ids),
        "position_ids": np.arange(len(tokens), dtype=np.int64)[None, :],
    }
    hidden, = session.run(["last_hidden_state"], inputs)
    last = hidden[0, -1]
    return (last / np.linalg.norm(last)).tolist()


while header := sys.stdin.buffer.read(4):
    size, = struct.unpack(">I", header)
    if not 0 < size <= 32 * 1024**2:
        raise ValueError("invalid_frame_length")
    request = json.loads(sys.stdin.buffer.read(size))
    result = {"protocolVersion": 2, "requestId": request["requestId"]}
    try:
        vector = encode(request["input"], request["contextSize"])
        result.update(status="ok", operation="embed", vector=vector,
                      memory={"backend": "cpu", "gpuMemoryKind": "unified",
                              "selectedDeviceCount": 0, "budgetBytes": int(sys.argv[2])})
    except ValueError:
        result.update(status="error", error={"code": "invalid_argument", "message": "Invalid encoder input."})
    body = json.dumps(result, allow_nan=False).encode()
    sys.stdout.buffer.write(struct.pack(">I", len(body)) + body)
    sys.stdout.buffer.flush()
