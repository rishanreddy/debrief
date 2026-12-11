"""FRC knowledge sent to the AI, and the devices a Driver Station log names."""

from backend.app.services import ai_providers
from backend.app.services.frc_context import devices_in_log


def test_devices_named_in_messages_and_stack_traces_are_listed_once_with_their_ids():
    texts = [
        "Error -44087 at frc.robot.Main.main(Main.java:23): CAN: Message not found",
        '{"stack": ["edu.wpi.first.hal.PowerDistributionJNI.getTotalCurrent(Native Method)"]}',
        "[SparkMax] CAN ID 12 timed out while waiting for periodic status 0",
        "SPARK MAX ID: 12 timed out again",
        "Talon FX device id 5 not found, and a Pigeon 2 reported a fault",
    ]
    assert devices_in_log(texts) == [
        "Power distribution",
        "SPARK MAX (CAN ID 12)",
        "Talon FX (CAN ID 5)",
        "Pigeon IMU",
    ]
    assert (
        devices_in_log(["Loop time of 0.02s overrun", "Joystick Button 3 on port 0 not available"])
        == []
    )


def test_every_review_explains_how_an_frc_robot_is_built():
    for phrase in ("roboRIO", "power distribution hub", "CAN bus", "robot radio", "Brownout"):
        assert phrase in ai_providers.INSTRUCTIONS
    assert (
        "robot_inventory" in ai_providers.INSTRUCTIONS
        and "devices_in_log" in ai_providers.INSTRUCTIONS
    )


def test_device_numbers_do_not_leak_from_another_device_or_become_valid_can_ids():
    assert devices_in_log(
        [
            "SPARK MAX timed out; Talon FX device id 5 did not answer",
            "CANcoder ID 64 failed; Pigeon CAN ID 2 timed out",
        ]
    ) == ["SPARK MAX", "Talon FX (CAN ID 5)", "CANcoder", "Pigeon IMU (CAN ID 2)"]
