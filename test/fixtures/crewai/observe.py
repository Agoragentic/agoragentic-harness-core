"""Optional offline CrewAI hook and structured-tool check. Run in an isolated interpreter."""

from contextlib import chdir
from importlib import metadata, util
import json
import os
from pathlib import Path
import sys
import tempfile

if not __debug__ or not sys.flags.isolated or not sys.dont_write_bytecode:
    raise SystemExit("Run this fixture with python -I -B and assertions enabled")

root = Path(__file__).resolve().parents[3]
example = root / "examples/frameworks/tool-observe"
spec = util.spec_from_file_location("tool_observe", example / "tool_observe.py")
observer = util.module_from_spec(spec)
spec.loader.exec_module(observer)
fixture = json.loads((example / "fixtures.json").read_text(encoding="utf-8"))
versions = {package: metadata.version(package) for package in ("crewai", "crewai-core")}
assert set(versions.values()) == {"1.15.54"}, versions


def check_hooks():
    attempts = []
    self_pipes = 0
    if os.name == "nt":
        import asyncio
        import socket

        # CPython 3.12 on Windows uses TCP for the event loop's internal socketpair.
        # Match both stdlib frames and the exact sockets. Ordinary loopback is blocked.
        pair_code = socket.socketpair.__code__
        pipe_code = asyncio.ProactorEventLoop._make_self_pipe.__code__

    def offline(event, args):
        nonlocal self_pipes
        if event == "socket.connect" and os.name == "nt":
            caller = sys._getframe(1)
            if (caller.f_code is pair_code and caller.f_back is not None
                    and caller.f_back.f_code is pipe_code):
                pair = caller.f_locals
                client, address = args
                if (client is pair["csock"] and address[0] == "127.0.0.1"
                        and address == pair["lsock"].getsockname()):
                    self_pipes += 1
                    return
        if event in {"socket.connect", "socket.getaddrinfo", "socket.sendto", "socket.sendmsg"}:
            attempts.append(event)
            raise RuntimeError("Offline CrewAI test")

    sys.addaudithook(offline)
    from crewai_core.paths import db_storage_dir

    assert db_storage_dir().resolve().is_relative_to(Path.cwd().resolve())
    from crewai.hooks.dispatch import InterceptionPoint, scoped_hooks
    from crewai.hooks.tool_hooks import ToolCallHookContext, run_before_tool_call_hooks
    from crewai.tools.structured_tool import CrewStructuredTool

    context = fixture["context"].copy()
    binding = {"name": "read_note", "tool": context.pop("tool"), "operation": context.pop("operation")}
    del context["framework"], context["adapter_version"]
    executions = []
    pending = []

    def read_note(note: str) -> str:
        """Read a synthetic local label."""
        executions.append(note)
        return note.upper()

    registered = CrewStructuredTool.from_function(func=read_note, name=binding["name"])

    def observe(call):
        pending.append(observer.capture_crewai_tool_call(
            mode="observe", context=context, binding=binding, registered_tool=registered, call=call,
        ))
        return None

    def dispatch(note, *hooks):
        inputs = {"note": note}
        call = ToolCallHookContext(tool_name=registered.name, tool_input=inputs, tool=registered)
        with scoped_hooks({InterceptionPoint.PRE_TOOL_CALL: list(hooks)}):
            if run_before_tool_call_hooks(call):
                return None
        return registered.invoke(inputs)

    def change(call):
        call.tool_input["note"] = "host edit"

    def block(_call):
        return False

    def assess(_request, request_hash):
        return {"outcome": "deny", "request_hash": request_hash}

    # Host behavior must match in both runs, including independent veto and edits.
    for hooks in ([], [observe]):
        assert dispatch("private label", *hooks) == "PRIVATE LABEL"
        assert dispatch("private label", *hooks, change) == "HOST EDIT"
        assert dispatch("private label", *hooks, block) is None
        assert executions == ["private label", "host edit"]
        executions.clear()
        assert len(pending) == (3 if hooks else 0)

    generic = observer.observe_tool_proposal(
        mode="observe", context=fixture["context"], arguments={"note": "private label"}, assess=assess,
    )
    for finish in pending:
        record = finish(assess)
        assert record["status"] == "observed" and record["decision"]["outcome"] == "deny"
        assert record["request"]["action_hash"] == generic["request"]["action_hash"]
        assert record["request_hash"] != generic["request_hash"]
        assert record["authoritative"] is False and record["execution_observed"] is False
        assert "private label" not in json.dumps(record)
    assert not attempts, attempts
    print(json.dumps({"versions": versions, "proposals": len(pending), "calls_per_run": 2,
                      "host_edit": True, "host_block": True, "action_hash": generic["request"]["action_hash"],
                      "asyncio_self_pipes": self_pipes, "network_attempts": len(attempts)}))


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="crewai-observe-") as work, chdir(work):
        for key in tuple(os.environ):
            if key.upper() not in {"PATH", "SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT", "LANG"}:
                del os.environ[key]
        for key in ("HOME", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "XDG_CONFIG_HOME",
                    "XDG_CACHE_HOME", "XDG_DATA_HOME", "TEMP", "TMP", "TMPDIR"):
            os.environ[key] = str(work)
        os.environ.update(CREWAI_DISABLE_TELEMETRY="true", OTEL_SDK_DISABLED="true",
                          DO_NOT_TRACK="1", PYTHON_DOTENV_DISABLED="1")
        if os.name == "nt":
            # appdirs uses a Windows known folder even with a temporary USERPROFILE.
            # Redirect only that lookup. The SDK dispatcher and tool stay unmodified.
            from unittest.mock import patch

            with patch("appdirs._get_win_folder", return_value=work):
                check_hooks()
        else:
            check_hooks()
