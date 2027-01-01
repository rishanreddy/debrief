"""Real Driver Station reports, held-value intervals, grouped messages, and AI context."""

import hashlib

import httpx

from backend.app.import_models import LogRecord
from backend.app.services import ai_providers
from backend.app.services.analysis_engine import Rules, process_analysis
from backend.app.services.driver_station_checks import DriverStationChecks
from backend.tests.test_analysis import analyze, local_connection
from backend.tests.test_analysis import client as analysis_client
from backend.tests.test_driver_station import BROWNOUT, CAN_ERRORS, COMMS_LOST, HEALTHY
from backend.tests.test_driver_station_api import imported

client = analysis_client


def test_automatic_tags_survive_cached_rechecks_and_repeated_ai_issues_stay_grouped(
    client, monkeypatch
):
    from backend.app.analysis_models import AIProposals
    from backend.tests.test_model_uploads import export

    calls = []

    def discover(_connections, _connection, _model, data, **_options):
        calls.append(data)
        target = next(
            (item for item in data["basic_findings"] if "CAN communication" in item["title"]), None
        )
        if target is None:
            # A long log is reviewed in sections. Most hold nothing to locate.
            return AIProposals(findings=[])
        ordinal = target["evidence_ordinals"][0]
        record = next(item for item in data["records"] if item["ordinal"] == ordinal)
        part = next(
            item for item in data["candidate_parts"] if item["name"] == "Power distribution hub"
        )
        location = dict(
            finding_id=target["id"],
            evidence_ordinals=[ordinal],
            part_ids=[part["id"]],
            mapping_signal_id=record["signal_id"],
            mapping_reason="The recorded stack names power distribution.",
            mapping_confidence="uncertain",
        )
        return AIProposals(
            findings=[
                dict(
                    title=target["title"],
                    category="communication",
                    severity="warning",
                    hypothesis="A communication problem may affect power distribution.",
                    evidence_ordinals=[ordinal],
                    recommended_checks=["Inspect CAN with the robot disabled."],
                    limitations=["The cause is not confirmed."],
                )
            ],
            locations=[location],
        )

    monkeypatch.setattr(ai_providers, "discover", discover)
    monkeypatch.setattr(
        ai_providers,
        "client",
        lambda: httpx.Client(
            transport=httpx.MockTransport(
                lambda request: httpx.Response(200, json={"models": [{"name": "model-a"}]})
            )
        ),
    )
    asset = client.post(
        "/api/v1/model-assets", files=export("Power distribution hub", format="glb")
    ).json()
    source = imported(client, CAN_ERRORS)
    settings = dict(
        connection_id=local_connection(client), model_id="model-a", model_asset_id=asset["id"]
    )
    report, _ = analyze(client, source["id"], settings, key="auto-tags-first")
    assert len(report["findings"]) == 1
    first = report["findings"][0]
    assert (
        first["origin"] == "rule"
        and first["suggested_parts"][0]["name"] == "Power distribution hub"
    )
    count = len(calls)
    again, _ = analyze(client, source["id"], settings, key="auto-tags-recheck")
    assert len(calls) == count and again["provenance"]["calls_made"] == 0
    assert again["findings"][0]["id"] != first["id"]
    assert again["findings"][0]["suggested_parts"] == first["suggested_parts"]


def test_real_problem_logs_produce_a_small_set_of_evidence_backed_findings(client):
    # An event file has no battery, link, or enabled readings, so only messages can be findings.
    # Startup overruns and joystick notices are not findings when the robot may be disabled.
    expected = {
        BROWNOUT: set(),
        CAN_ERRORS: {"driver_station_can"},
        COMMS_LOST: set(),
        HEALTHY: set(),
    }
    for stem, categories in expected.items():
        source = imported(client, stem)
        report, job = analyze(client, source["id"])
        assert {finding["category"] for finding in report["findings"]} == categories
        assert report["provenance"]["parser_version"] == "driver-station-1"
        assert report["coverage"]["checked_records"] == source["sample_count"]
        assert report["sample_data"] is False
        assert report["assessment"] == "incomplete"  # DS has no complete per-device telemetry.
        for finding in report["findings"]:
            assert finding["origin"] == "rule" and finding["components"] == []
            assert finding["hypotheses"] and finding["limitations"]
            assert len(finding["evidence"]) <= 12
            for ref in finding["evidence"]:
                evidence = client.get(
                    f"/api/v1/sessions/{source['id']}/records/{ref['ordinal']}"
                ).json()
                assert ref["value"] == evidence["record"]["value"][:800]
                assert evidence["signal"]["source"] == "dsevents"
                raw = client.get(f"/api/v1/sessions/{source['id']}/source?file=dsevents").content
                assert hashlib.sha256(raw).hexdigest() == evidence["source"]["sha256"]
                assert 0 <= ref["byte_offset"] < ref["byte_offset"] + ref["byte_length"] <= len(raw)
        if stem == CAN_ERRORS:
            assert "10 recorded messages" in report["findings"][0]["observation"]


def test_changing_the_original_invalidates_analysis(client):
    source = imported(client, CAN_ERRORS)
    original = client.app.state.log_storage.folder(source["id"]) / "source.dsevents"
    original.write_bytes(original.read_bytes() + b"changed")
    created = client.post(
        f"/api/v1/sessions/{source['id']}/analyses",
        json={},
        headers={"Idempotency-Key": "changed-source"},
    )
    assert created.status_code == 202
    process_analysis(client.app.state.analysis_storage)
    job = client.get(f"/api/v1/jobs/{created.json()['id']}").json()
    assert job["status"] == "failed" and job["report_id"] is None
    assert "original changed" in job["message"]


def checks():
    names = {
        1: "DriverStation/Enabled",
        2: "DriverStation/RobotLink",
        3: "DriverStation/BatteryVoltage",
        4: "DriverStation/Brownout",
        5: "DriverStation/Watchdog",
        6: "Events/Warnings",
    }
    rules = Rules(None, names, messages=False)
    return DriverStationChecks(names, rules.emit), rules


def feed(check, signal, value, timestamp):
    # Ordinals are independent of time: many signals can have the same timestamp.
    number = getattr(check, "test_ordinal", 0) + 1
    check.test_ordinal = number
    check.consume(
        LogRecord(
            ordinal=number,
            signal_id=signal,
            timestamp_us=timestamp,
            value=str(value).lower(),
            quality="decoded",
            byte_offset=number * 20,
            byte_length=20,
            metadata="",
        )
    )


def test_held_voltage_is_checked_by_elapsed_time_not_number_of_changed_samples():
    check, rules = checks()
    for signal, value in [(1, True), (2, True), (3, 12.0)]:
        feed(check, signal, value, 0)
    feed(check, 3, 6.8, 2_000_000)
    feed(check, 3, 12.0, 2_400_000)
    check.finish(3_000_000)
    [finding] = rules.findings
    assert finding.category == "driver_station_voltage"
    assert (finding.start_us, finding.end_us) == (2_000_000, 2_400_000)
    assert any(ref.value == "6.8" for ref in finding.evidence)


def test_short_link_blips_and_initial_disconnected_state_are_not_enabled_disconnects():
    check, rules = checks()
    feed(check, 2, False, 0)
    feed(check, 1, True, 1_000_000)
    feed(check, 2, True, 2_000_000)
    feed(check, 2, False, 3_000_000)
    feed(check, 2, True, 3_080_000)
    check.finish(4_000_000)
    assert rules.findings == []


def test_loss_while_enabled_still_counts_when_the_driver_station_immediately_disables():
    check, rules = checks()
    feed(check, 1, True, 0)
    feed(check, 2, True, 0)
    feed(check, 2, False, 1_000_000)
    feed(check, 1, False, 1_000_000)
    feed(check, 2, True, 1_200_000)
    check.finish(2_000_000)
    assert [finding.category for finding in rules.findings] == ["driver_station_link"]
    assert rules.findings[0].severity == "critical"


def test_startup_overruns_are_not_failures_and_repeated_enabled_reports_are_grouped():
    check, rules = checks()
    feed(check, 1, False, 0)
    for i in range(30):
        feed(check, 6, f"Warning 1: Loop time of 0.{i} s overrun", i * 20_000)
    feed(check, 1, True, 1_000_000)
    for i in range(5):
        feed(check, 6, f"Warning 1: Loop time of 0.{i} s overrun", 2_000_000 + i * 20_000)
    check.finish(3_000_000)
    [finding] = rules.findings
    assert (
        finding.category == "driver_station_overrun"
        and "5 recorded messages" in finding.observation
    )


def test_event_tail_cannot_extend_a_telemetry_flag_after_the_telemetry_ended():
    check, rules = checks()
    feed(check, 2, True, 0)
    feed(check, 4, True, 100_000)
    feed(check, 6, "driver station text", 100_000_000)
    check.finish(200_000)
    [finding] = rules.findings
    assert finding.end_us == 200_000


def test_ai_receives_real_driver_station_stack_traces_clocks_and_format_context(
    client, monkeypatch
):
    shown = []

    def discover(_connections, _connection, _model, data, **_options):
        shown.append(data)
        from backend.app.analysis_models import AIProposals

        return AIProposals(findings=[])

    monkeypatch.setattr(ai_providers, "discover", discover)
    monkeypatch.setattr(
        ai_providers,
        "client",
        lambda: httpx.Client(
            transport=httpx.MockTransport(
                lambda request: httpx.Response(200, json={"models": [{"name": "model-a"}]})
            )
        ),
    )
    source = imported(client, CAN_ERRORS)
    report, _ = analyze(
        client, source["id"], {"connection_id": local_connection(client), "model_id": "model-a"}
    )
    assert shown and report["provenance"]["calls_made"] <= 4
    context = shown[0]["log_context"]
    assert context["format"] == "driver_station" and context["files"] == ["dsevents"]
    assert "not the robot boot clock" in context["time_basis"]
    # The stack traces name the power distribution hub, so the AI is told which device it is.
    assert "Power distribution" in {device for part in shown for device in part["devices_in_log"]}
    messages = [
        row
        for section in shown
        for row in section["records"]
        if row.get("report_details", {}).get("code") == -44087
    ]
    assert messages and messages[0]["report_details"]["stack"]
    assert "Main.java" in messages[0]["report_details"]["location"]


def test_an_issue_the_ai_did_not_place_is_placed_by_name_and_labeled_as_such(client, monkeypatch):
    from backend.app.analysis_models import AIProposals
    from backend.tests.test_model_uploads import export

    monkeypatch.setattr(
        ai_providers, "discover", lambda *_args, **_options: AIProposals(findings=[])
    )
    monkeypatch.setattr(
        ai_providers,
        "client",
        lambda: httpx.Client(
            transport=httpx.MockTransport(
                lambda request: httpx.Response(200, json={"models": [{"name": "model-a"}]})
            )
        ),
    )
    asset = client.post(
        "/api/v1/model-assets", files=export("Power Distribution Hub (PDH)", format="glb")
    ).json()
    source = imported(client, CAN_ERRORS)
    settings = dict(
        connection_id=local_connection(client), model_id="model-a", model_asset_id=asset["id"]
    )
    report, _ = analyze(client, source["id"], settings)
    finding = next(item for item in report["findings"] if item["category"] == "driver_station_can")
    assert [part["name"] for part in finding["suggested_parts"]] == ["Power Distribution Hub (PDH)"]
    assert finding["suggested_parts"][0]["confidence"] == "uncertain"
    assert "matched a location by name" in " ".join(finding["limitations"])
    # A check without AI places it the same way, and never as an AI result.
    plain, _ = analyze(client, source["id"], {"model_asset_id": asset["id"]}, key="no-ai")
    finding = next(item for item in plain["findings"] if item["category"] == "driver_station_can")
    assert [part["name"] for part in finding["suggested_parts"]] == ["Power Distribution Hub (PDH)"]
    assert finding["suggested_parts"][0]["confidence"] == "uncertain"
    assert not any("AI" in text for text in finding["limitations"])


def test_one_issue_ai_finds_in_every_section_is_one_card_at_its_places(client, monkeypatch):
    from backend.app.analysis_models import AIProposals
    from backend.tests.test_model_uploads import export

    def discover(_connections, _connection, _model, data, **_options):
        record = data["records"][0]
        part = data["candidate_parts"][0]
        return AIProposals(
            findings=[
                dict(
                    title="Input voltage brownouts reported",
                    category="power",
                    severity="warning",
                    hypothesis="Input power may be dropping.",
                    evidence_ordinals=[record["ordinal"]],
                    recommended_checks=["Check the battery with the robot disabled."],
                    limitations=[],
                    part_ids=[part["id"]],
                    mapping_signal_id=record["signal_id"],
                    mapping_reason="Brownouts are traced at power distribution.",
                    mapping_confidence="uncertain",
                )
            ]
        )

    monkeypatch.setattr(ai_providers, "discover", discover)
    monkeypatch.setattr(
        ai_providers,
        "client",
        lambda: httpx.Client(
            transport=httpx.MockTransport(
                lambda request: httpx.Response(200, json={"models": [{"name": "model-a"}]})
            )
        ),
    )
    asset = client.post(
        "/api/v1/model-assets", files=export("Power Distribution Hub (PDH)", format="glb")
    ).json()
    source = imported(client, CAN_ERRORS)
    settings = dict(
        connection_id=local_connection(client), model_id="model-a", model_asset_id=asset["id"]
    )
    report, _ = analyze(client, source["id"], settings)
    calls = report["provenance"]["calls_made"]
    assert calls > 1
    cards = [item for item in report["findings"] if item["origin"] == "llm"]
    assert len(cards) == 1
    assert f"{calls} times" in " ".join(cards[0]["limitations"])
