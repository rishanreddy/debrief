"""Process-local demo state. Run one Uvicorn worker for consistent shared reports."""

from datetime import UTC, datetime
from threading import RLock
from uuid import uuid4

from ..models import DemoScenario, DiagnosticFinding, DiagnosticReport, Severity

SCENARIOS = (
    DemoScenario(
        id="healthy",
        name="Healthy robot",
        description="Clear all simulated faults.",
        severity=None,
        component_ids=[],
    ),
    DemoScenario(
        id="motor_disconnect",
        name="Motor disconnect",
        description="Simulate a motor controller losing CAN communication.",
        severity=Severity.CRITICAL,
        component_ids=["intake_motor"],
    ),
    DemoScenario(
        id="drivetrain_issue",
        name="Drivetrain issue",
        description="Simulate a drive motor that does not follow its command.",
        severity=Severity.WARNING,
        component_ids=["front_left_drive_motor"],
    ),
    DemoScenario(
        id="sensor_failure",
        name="Sensor failure",
        description="Simulate invalid feedback from a drive motor encoder.",
        severity=Severity.WARNING,
        component_ids=["drive_encoder"],
    ),
)

FINDINGS = {
    "motor_disconnect": DiagnosticFinding(
        id="demo-can-loss",
        component_id="intake_motor",
        severity=Severity.CRITICAL,
        title="Motor controller disconnected",
        description="The simulated intake controller stopped reporting on the CAN bus. "
        "This demonstrates communication loss, not a confirmed physical motor failure.",
        timestamp_seconds=124.8,
        evidence=[
            "Simulated CAN heartbeat absent for 2.0 seconds.",
            "Simulated controller command was active before communication stopped.",
        ],
        recommended_checks=[
            "Verify controller power and status LEDs.",
            "Inspect CAN connectors, wiring continuity, and termination.",
            "Confirm the configured device ID and controller firmware.",
        ],
        source="demo",
    ),
    "drivetrain_issue": DiagnosticFinding(
        id="demo-drive-response",
        component_id="front_left_drive_motor",
        severity=Severity.WARNING,
        title="Drivetrain response mismatch",
        description="A simulated drive motor reports less velocity than its command suggests. "
        "A mechanical obstruction or configuration issue is a possibility, not a diagnosis.",
        timestamp_seconds=87.3,
        evidence=[
            "Simulated output command: 45%.",
            "Simulated measured velocity: 8% of the expected demo response for 1.5 seconds.",
        ],
        recommended_checks=[
            "With the robot safely disabled, inspect the wheel and transmission.",
            "Check encoder direction, units, and drive controller configuration.",
            "Compare current, voltage, and velocity telemetry from each drive motor.",
        ],
        source="demo",
    ),
    "sensor_failure": DiagnosticFinding(
        id="demo-encoder-invalid",
        component_id="drive_encoder",
        severity=Severity.WARNING,
        title="Encoder feedback unavailable",
        description="The simulated drive encoder returns invalid samples. "
        "Inspect its wiring and configuration before replacing hardware.",
        timestamp_seconds=63.1,
        evidence=[
            "Simulated encoder samples invalid for 1.2 seconds.",
            "Simulated drive controller communication remains available.",
        ],
        recommended_checks=[
            "Inspect encoder connectors and cable strain relief.",
            "Verify sensor power and the controller's feedback configuration.",
            "Check readings while rotating the mechanism safely by hand.",
        ],
        source="demo",
    ),
}


class DemoDiagnostics:
    def __init__(self) -> None:
        self._lock = RLock()
        self._report = self._make_report("healthy")

    @staticmethod
    def scenarios() -> tuple[DemoScenario, ...]:
        return SCENARIOS

    @staticmethod
    def _make_report(scenario_id: str) -> DiagnosticReport:
        if scenario_id not in {scenario.id for scenario in SCENARIOS}:
            raise ValueError(f"Unknown demo scenario: {scenario_id}")
        finding = FINDINGS.get(scenario_id)
        return DiagnosticReport(
            id=f"demo-{uuid4()}",
            mode="demo",
            scenario_id=scenario_id,
            generated_at=datetime.now(UTC),
            status=finding.severity.value if finding else "healthy",
            findings=[finding.model_copy(deep=True)] if finding else [],
        )

    def report(self) -> DiagnosticReport:
        with self._lock:
            return self._report.model_copy(deep=True)

    def activate(self, scenario_id: str) -> DiagnosticReport:
        with self._lock:
            self._report = self._make_report(scenario_id)
            return self._report.model_copy(deep=True)

    def reset(self) -> DiagnosticReport:
        return self.activate("healthy")
