"""The AI review as an AG-UI run: events a standard client can follow while the review works."""

import json
import threading

import httpx

from backend.app.services import ai_providers
from backend.app.services.analysis_engine import process_analysis
from backend.tests.test_analysis import analyze, imported, local_connection
from backend.tests.test_analysis import client as analysis_client
from backend.tests.test_driver_station import CAN_ERRORS
from backend.tests.test_driver_station_api import imported as imported_ds

client = analysis_client
RUN = {
    "threadId": "thread-1",
    "runId": "run-1",
    "state": {},
    "messages": [],
    "tools": [],
    "context": [],
    "forwardedProps": {},
}


def events(client, job_id: str, body=None):
    found = []
    with client.stream(
        "POST",
        f"/api/v1/jobs/{job_id}/agent",
        json=RUN if body is None else body,
        headers={"Accept": "text/event-stream"},
    ) as response:
        assert response.status_code == 200
        assert response.headers["content-type"].startswith("text/event-stream")
        for line in response.iter_lines():
            if line.startswith("data: "):
                found.append(json.loads(line.removeprefix("data: ")))
    return found


def test_a_finished_review_is_one_complete_run_with_its_report(client):
    session = imported(client)
    report, job = analyze(client, session)
    stream = events(client, job["id"])
    assert [event["type"] for event in stream] == [
        "RUN_STARTED",
        "STEP_STARTED",
        "STATE_SNAPSHOT",
        "STEP_FINISHED",
        "RUN_FINISHED",
    ]
    # The run belongs to the caller's thread and run, as the protocol expects.
    assert stream[0]["threadId"] == "thread-1" and stream[0]["runId"] == "run-1"
    state = stream[2]["snapshot"]
    assert state["status"] == job["status"] and state["report_id"] == report["id"]
    assert stream[-1]["result"] == {"status": job["status"], "report_id": report["id"]}


def test_a_failed_review_ends_with_its_own_message(client):
    session = imported(client)
    _, job = analyze(client, session)
    storage = client.app.state.analysis_storage
    storage.update_job(job["id"], status="failed", message="The AI account reached its limit.")
    stream = events(client, job["id"])
    assert stream[-1] == {
        "type": "RUN_ERROR",
        "message": "The AI account reached its limit.",
        "code": "review_failed",
    }


def test_a_missing_or_unreadable_request_is_handled(client):
    assert (
        client.post("/api/v1/jobs/00000000-0000-4000-8000-000000000000/agent", json=RUN).status_code
        == 404
    )
    session = imported(client)
    _, job = analyze(client, session)
    # A plain client that sends no run input still gets a run named after the log and job.
    stream = events(client, job["id"], body={})
    assert stream[0]["runId"] == job["id"] and stream[-1]["type"] == "RUN_FINISHED"


def test_a_running_review_streams_its_progress_and_the_problems_found_so_far(client):
    session = imported(client)
    created = client.post(
        f"/api/v1/sessions/{session}/analyses", json={}, headers={"Idempotency-Key": "live"}
    ).json()
    storage = client.app.state.analysis_storage
    storage.update_job(
        created["id"],
        status="processing",
        stage="AI is reviewing the recorded data",
        completed_chunks=1,
        total_chunks=2,
    )
    found = [{"id": "a", "title": "CAN reports", "severity": "warning", "places": ["PDH"]}]
    storage.share_progress(session, created["id"], found)
    # The review ends while the page is watching.
    finish = threading.Timer(
        0.8, lambda: storage.update_job(created["id"], status="cancelled", stage="Cancelled")
    )
    finish.start()
    try:
        stream = events(client, created["id"])
    finally:
        finish.cancel()
    states = [event["snapshot"] for event in stream if event["type"] == "STATE_SNAPSHOT"]
    assert states[0] == {
        "status": "processing",
        "stage": "AI is reviewing the recorded data",
        "completed": 1,
        "total": 2,
        "found": found,
        "report_id": None,
    }
    steps = [event["stepName"] for event in stream if event["type"].startswith("STEP_")]
    assert steps == [
        "AI is reviewing the recorded data",
        "AI is reviewing the recorded data",
        "Cancelled",
        "Cancelled",
    ]
    # After the first snapshot, only the changes arrive, as a JSON Patch.
    deltas = [event["delta"] for event in stream if event["type"] == "STATE_DELTA"]
    assert {"op": "replace", "path": "/status", "value": "cancelled"} in deltas[-1]
    assert all(change["path"] != "/found" for change in deltas[-1])
    assert stream[-1]["type"] == "RUN_FINISHED"


def test_the_worker_shares_each_problem_while_the_review_runs_and_cleans_up(client, monkeypatch):
    from backend.app.analysis_models import AIProposals

    session = imported_ds(client, CAN_ERRORS)["id"]
    storage = client.app.state.analysis_storage
    seen = []

    def discover(_connections, _connection, _model, data, **_options):
        job = next(
            item
            for item in client.get(f"/api/v1/sessions/{session}/jobs").json()
            if item["status"] == "processing"
        )
        seen.append([item["title"] for item in storage.progress(session, job["id"])])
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
    _, job = analyze(
        client, session, {"connection_id": local_connection(client), "model_id": "model-a"}
    )
    # The basic checks are shared before the first AI call.
    assert seen and "CAN communication reports need attention" in seen[0]
    assert storage.progress(session, job["id"]) == []
    assert not list(storage.logs.folder(session).glob("review-*.json"))


def test_process_analysis_is_still_the_only_writer(client):
    # The stream only reads; it never claims or changes a job.
    session = imported(client)
    created = client.post(
        f"/api/v1/sessions/{session}/analyses", json={}, headers={"Idempotency-Key": "q"}
    ).json()
    storage = client.app.state.analysis_storage
    storage.update_job(created["id"], status="cancelled")
    events(client, created["id"])
    assert storage.job(created["id"]).status == "cancelled"
    assert process_analysis(storage) is False
