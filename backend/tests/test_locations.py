"""Locations shown automatically stay checkable, labeled, and never invented."""

import json

import pytest

from backend.tests.test_analysis import (
    analyze,
    imported,
    install_local_model,
    local_connection,
    mapped_proposal,
    named_robot,
    proposal,
)
from backend.tests.test_analysis import client as analysis_client

client = analysis_client


def robot_with(client, *names):
    path = client.app.state.model_assets / "robot/Robot.gltf"
    path.write_text(
        json.dumps(
            {
                "asset": {"version": "2.0"},
                "scene": 0,
                "scenes": [{"nodes": [0]}],
                "nodes": [
                    {"name": "Robot", "children": list(range(1, len(names) + 1))},
                    *({"name": name, "mesh": index} for index, name in enumerate(names)),
                ],
            }
        )
    )


def review(client, session):
    report, _ = analyze(
        client, session, {"connection_id": local_connection(client), "model_id": "model-a"}
    )
    return next(item for item in report["findings"] if item["origin"] == "llm"), report


def test_a_model_that_forgets_the_signal_still_places_the_problem_as_an_uncertain_match(
    client, monkeypatch
):
    session = imported(client)
    named_robot(client)
    output = mapped_proposal()
    output["findings"][0]["mapping_signal_id"] = None
    install_local_model(monkeypatch, output)
    finding, _ = review(client, session)
    part = finding["suggested_parts"][0]
    # The server chose the cited signal that best matches the part. The model did not.
    assert part["node_id"] == 1 and part["signal_id"] == 2
    assert part["confidence"] == "uncertain"
    assert any("not confirmed" in item for item in finding["limitations"])


def test_a_blank_explanation_is_replaced_by_a_plain_statement_and_stays_uncertain(
    client, monkeypatch
):
    session = imported(client)
    named_robot(client)
    output = mapped_proposal()
    output["findings"][0]["mapping_reason"] = " "
    install_local_model(monkeypatch, output)
    finding, _ = review(client, session)
    part = finding["suggested_parts"][0]
    assert part["confidence"] == "uncertain" and "did not explain why" in part["explanation"]


def test_a_signal_the_model_did_not_cite_is_still_rejected(client, monkeypatch):
    session = imported(client)
    named_robot(client)
    install_local_model(monkeypatch, mapped_proposal(signal=1))
    finding, _ = review(client, session)
    assert finding["suggested_parts"] == []
    assert any("location was rejected" in item for item in finding["limitations"])


def test_a_part_is_matched_by_name_when_ai_names_none_and_it_says_so(client, monkeypatch):
    session = imported(client)
    named_robot(client)
    output = proposal(14)
    output["findings"][0]["evidence_ordinals"] = [14, 17]
    install_local_model(monkeypatch, output)
    finding, report = review(client, session)
    part = finding["suggested_parts"][0]
    assert part["node_id"] == 1 and part["name"] == "Intake controller"
    assert part["confidence"] == "uncertain" and part["signal_id"] == 2
    assert "match by name" in part["explanation"] and "not verified wiring" in part["explanation"]
    assert any("matched a location by name" in item for item in finding["limitations"])
    assert finding["components"] == []
    assert report["model_context"]["kind"] == "cad"


def test_equally_likely_parts_or_unrelated_names_stay_unresolved(client, monkeypatch):
    session = imported(client)
    output = proposal(14)
    output["findings"][0]["evidence_ordinals"] = [14, 17]
    install_local_model(monkeypatch, output)
    robot_with(client, "Intake left roller", "Intake right roller")
    finding, _ = review(client, session)
    assert finding["suggested_parts"] == []
    robot_with(client, "Climber hook", "Shooter wheel")
    other, _ = analyze(
        client,
        session,
        {"connection_id": local_connection(client), "model_id": "model-a"},
        key="unrelated",
    )
    assert (
        next(item for item in other["findings"] if item["origin"] == "llm")["suggested_parts"] == []
    )


@pytest.mark.parametrize("part", ["ai_invented", "ai_node_3"])
def test_a_fabricated_or_inactive_part_is_not_quietly_replaced_by_a_name_guess(
    client, monkeypatch, part
):
    session = imported(client)
    named_robot(client)
    install_local_model(monkeypatch, mapped_proposal(part=part))
    finding, _ = review(client, session)
    assert finding["suggested_parts"] == []
    assert any("location was rejected" in item for item in finding["limitations"])
