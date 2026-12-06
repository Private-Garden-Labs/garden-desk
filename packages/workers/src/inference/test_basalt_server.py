import importlib
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

# Use the Python interpreter and Basalt modules from the staged Windows runtime.
runtime = Path(sys.executable).resolve().parents[1]
sys.path.extend([str(runtime), str(runtime / "tools")])
server = importlib.import_module("basalt-server")
from serve.prompt import CTX_SLACK


class BasaltContextTest(unittest.TestCase):
    def test_follow_up_fits_output_to_remaining_context(self):
        context = 65_536
        engine = SimpleNamespace(max_context=context, takes_text=True)
        config = {
            "tokenizer": {"chat_template.jinja": b"{{ messages[-1].content }}"},
            "arch": "qwen4exp", "chat_protocol": None, "model_name": "test",
            "vision": {}, "sampling": {},
        }
        with (
            patch.object(sys, "argv", ["basalt-server.py", "test", "unused"]),
            patch.object(server, "EnginePipes"), patch.object(server.lifeline, "popen"),
            patch.object(server, "ProcessEngine", return_value=engine),
            patch.object(server.modelfile, "model_config", return_value=config),
            patch.object(server, "EngineVision"), patch.object(server, "PrivateServer"),
            patch.object(server, "make_handler", wraps=server.make_handler) as handler,
        ):
            server.main()

        service = handler.call_args.args[0].front
        messages = [{"role": "user", "content": "x" * 3_600}]
        prompt, _, requested = service.prepare(messages, [], {}, max_new=context)
        ids, available = prompt.resolve(requested, context)
        self.assertEqual(available, context - len(ids) - CTX_SLACK)


if __name__ == "__main__":
    unittest.main()
