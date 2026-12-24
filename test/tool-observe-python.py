import importlib.util
import json
import math
from pathlib import Path

root = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location(
    "tool_observe",
    root / "examples/frameworks/tool-observe/tool_observe.py",
)
adapter = importlib.util.module_from_spec(spec)
spec.loader.exec_module(adapter)
fixture = json.loads((root / "examples/frameworks/tool-observe/fixtures.json").read_text(encoding="utf-8"))

for vector in fixture["vectors"].values():
    assert adapter.control_value_hash(vector["value"]) == vector["hash"]

assert adapter.observe_tool_proposal(assess=lambda *_: (_ for _ in ()).throw(AssertionError())) is None
try:
    adapter.observe_tool_proposal(mode="enforce")
except ValueError:
    pass
else:
    raise AssertionError("Enforce should be unavailable")

cyclic = []
cyclic.append(cyclic)
for invalid in [-0.0, math.inf, math.nan, 2**53, "\ud800", cyclic, {1: "coercion"}, "x" * 65537]:
    receipt = adapter.observe_tool_proposal(mode="observe", context=fixture["context"], arguments=invalid)
    assert receipt["reason"] == "invalid_proposal"
    assert receipt["request"] is None

def identify(outcome):
    def assess(request, request_hash):
        assert adapter.control_value_hash(request) == request_hash
        request["principal"] = "mutable assessor-local copy"
        decision = {"outcome": outcome, "request_hash": request_hash}
        if outcome == "modify":
            decision["transformed_arguments"] = {"label": "suggested change"}
        return decision
    return assess

evidence = []
for outcome in ("allow", "ask", "modify", "deny"):
    evidence.append(adapter.observe_tool_proposal(
        mode="observe", context=fixture["context"], arguments=fixture["vectors"]["unicode"]["value"],
        assess=identify(outcome),
    ))


def check_crewai_capture():
    from copy import deepcopy
    from types import SimpleNamespace

    capture = adapter.capture_crewai_tool_call
    assert capture() is None
    try:
        capture(mode="enforce")
    except ValueError:
        pass
    else:
        raise AssertionError("CrewAI must remain advisory")

    context = deepcopy(fixture["context"])
    binding = {"name": "inspect_note", "tool": context.pop("tool"), "operation": context.pop("operation")}
    del context["framework"], context["adapter_version"]
    tool = SimpleNamespace(name=binding["name"])
    arguments = deepcopy(fixture["vectors"]["unicode"]["value"])
    call = SimpleNamespace(tool=tool, tool_name=tool.name, tool_input=arguments,
                           agent="private agent", task="private task", crew="private crew")
    options = dict(mode="observe", context=context, binding=binding, registered_tool=tool, call=call)
    finish = capture(**options)
    assert arguments == fixture["vectors"]["unicode"]["value"]
    assert call.tool_input is arguments
    assert context["data_classes"] == fixture["context"]["data_classes"]

    # The host can change or drop the entire callback before assessment.
    arguments["keys"].clear()
    context["data_classes"].clear()
    binding["tool"] = context["agent"]
    for outcome, expected in zip(("allow", "ask", "modify", "deny"), evidence):
        record = finish(identify(outcome))
        assert record["status"] == "observed"
        assert record["authoritative"] is False and record["execution_observed"] is False
        assert record["decision"]["outcome"] == outcome
        assert record["decision"]["authoritative"] is False
        assert record["decision"]["execution_observed"] is False
        assert record["decision"]["transformation_hash"] == expected["decision"]["transformation_hash"]
        assert record["request"] == {**expected["request"], "framework": "crewai-python", "adapter_version": "1"}
        assert record["request_hash"] != expected["request_hash"]
        assert record["decision"]["request_hash"] == record["request_hash"]
        assert "private" not in json.dumps(record)
        record["request"]["principal"] = "discarded"

    def timeout(*_):
        raise TimeoutError("private diagnostic")

    for invalid in (None, timeout, lambda *_: {"outcome": "allow", "request_hash": evidence[0]["request_hash"]}):
        result = finish(invalid)
        assert result["reason"] == "assessment_unavailable" and result["decision"] is None
        assert "private" not in json.dumps(result)

    call.tool_input = {"principal": "private input", "authority": "private input", "mode": "enforce"}
    record = capture(**options)(identify("deny"))
    assert record["request"]["principal"] == context["principal"]
    assert record["request"]["authority"] == context["authority"]
    assert record["request"]["mode"] == "observe"
    assert record["decision"]["outcome"] == "deny"
    assert "private" not in json.dumps(record)

    def refused(**overrides):
        assessments = []
        result = capture(**{**options, **overrides})(lambda *args: assessments.append(args))
        assert not assessments and result["reason"] == "invalid_proposal"
        assert result["request"] is result["request_hash"] is result["decision"] is None
        assert "private" not in json.dumps(result)

    for key in ("tool", "operation", "framework", "adapter_version"):
        refused(context={**context, key: None})
    refused(registered_tool=SimpleNamespace(name=tool.name))
    refused(registered_tool=None)
    refused(binding={**binding, "name": "other"})
    refused(binding={**binding, "principal": context["agent"]})
    refused(binding={**binding, "tool": "private identifier"})
    refused(call=None)
    refused(call=SimpleNamespace(**{**vars(call), "tool_name": "other"}))
    refused(call=SimpleNamespace(**{**vars(call), "tool_result": "private result"}))
    refused(call=SimpleNamespace(**{**vars(call), "raw_tool_result": False}))
    for bad in (None, [], "{}", {"bad": cyclic}, {"bad": math.inf}, {"bad": "x" * 65537}):
        refused(call=SimpleNamespace(**{**vars(call), "tool_input": bad}))
    for name in ("", "a" * 65, "bad name", "newline\n"):
        wrong = SimpleNamespace(name=name)
        refused(binding={**binding, "name": name}, registered_tool=wrong,
                call=SimpleNamespace(tool=wrong, tool_name=name, tool_input={}))
    tool.name = "other"
    refused()


check_crewai_capture()
print(json.dumps(evidence))
