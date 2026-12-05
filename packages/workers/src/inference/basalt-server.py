import ctypes
import os
import socket
import socketserver
import struct
import sys
from pathlib import Path

root = Path(__file__).resolve().parent
sys.path[:0] = [str(root), str(root / "tools")]
from serve.engine import lifeline, modelfile
from serve.engine.process import ProcessEngine
from serve.engine.vision import EngineVision
from serve.handler import make_handler
from serve.models import dialect_for
from serve.router import Router
from serve.server import tokenizer_of
from serve.service import Service


class EnginePipes:
    # Core owns the native process in a separate single-process job.
    stderr = None
    def __init__(self):
        self.stdin = sys.stdout
        self.stdout = sys.stdin
        self.stdin.reconfigure(encoding="utf-8")
        self.stdout.reconfigure(encoding="utf-8")
        sys.stdout = sys.stderr

    def poll(self):
        return None

    def wait(self, timeout=None):
        raise OSError("Core owns the engine process")

    def terminate(self):
        os._exit(1)

    kill = terminate


class PrivateServer(socketserver.ThreadingMixIn, socketserver.TCPServer):
    address_family = 1  # Winsock AF_UNIX is absent from CPython's Windows socket module.
    daemon_threads = True

    def server_bind(self):
        path = os.fsencode(self.server_address)
        if len(path) >= 108:
            raise ValueError("private_socket_path_too_long")
        address = struct.pack("H108s", self.address_family, path)
        self.winsock = ctypes.WinDLL("ws2_32")
        self.winsock.accept.restype = ctypes.c_size_t
        if self.winsock.bind(ctypes.c_size_t(self.socket.fileno()), address, len(address)):
            raise OSError(self.winsock.WSAGetLastError(), "private_socket_bind_failed")

    def get_request(self):
        handle = self.winsock.accept(ctypes.c_size_t(self.socket.fileno()), None, None)
        if handle == ctypes.c_size_t(-1).value:
            raise OSError(self.winsock.WSAGetLastError(), "private_socket_accept_failed")
        return socket.socket(self.address_family, socket.SOCK_STREAM, fileno=handle), ("localhost", 0)


def main():
    model, endpoint = sys.argv[1:]
    pipes = EnginePipes()
    def attach(*args, **kwargs):
        nonlocal pipes
        if pipes is None:
            raise OSError("Core must restart the engine")
        proc, pipes = pipes, None
        return proc
    lifeline.popen = attach
    binary = str(root / "bin/basalt.exe")
    engine = ProcessEngine(binary, ["--model", model])
    cfg = modelfile.model_config(modelfile.ModelSpec(model, alias="Qwen4-35B-A3B-NVFP4", vision="dynamic"), binary)
    files = cfg["tokenizer"]
    template = files["chat_template.jinja"].decode() if "chat_template.jinja" in files else (root / "serve/chat_template.jinja").read_text(encoding="utf-8")
    dialect = dialect_for(cfg["arch"], template, cfg["chat_protocol"])
    vision = EngineVision(cfg["vision"])
    vision.attach(engine)
    service = Service(engine, tokenizer_of(files), dialect.template(template), cfg["model_name"],
                      vision=vision, dialect=dialect, grammar=True, more_samplers=True,
                      sampling_defaults=cfg["sampling"], fit_max_tokens=True)
    handler = make_handler(Router([service]))

    class Handler(handler):
        disable_nagle_algorithm = False

        def do_GET(self):
            if self.path != "/status":
                return self.send_error(404)
            with service.status_lock:
                state = dict(service.status)
            active = [{"prompt_tokens": state.get("prompt_tokens") or 0,
                       "generated_tokens": state.get("generated") or 0}] if state.get("busy") else []
            self._json(200, {"ready": engine.alive(), "maximum_context_tokens": engine.max_context,
                             "active_requests": active, "transport": {"status_stale": False},
                             "expert_cache_mib": engine.info.get("expert_cache_mib"),
                             "ram_experts_mib": engine.info.get("ram_experts_mib")})

        def do_POST(self):
            if self.path != "/v1/chat/completions":
                return self.send_error(404)
            super().do_POST()

    with PrivateServer(endpoint, Handler) as server:
        server.serve_forever()


if __name__ == "__main__":
    main()
