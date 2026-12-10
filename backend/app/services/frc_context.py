"""What an AI placing issues on an FRC robot needs to know about how such a robot is built.

The primer is sent with every review. It describes the standard control system and what common
Driver Station messages mean, so a model with no FRC background still knows that a brownout is a
power problem and that a CAN message names a device on one shared bus.
"""

import re
from collections.abc import Iterable

# Background, distinct from the records cited by any individual finding:
# https://docs.wpilib.org/en/stable/docs/zero-to-robot/step-1/intro-to-frc-robot-wiring.html
# https://docs.wpilib.org/en/stable/docs/software/roborio-info/roborio-brownouts.html
# https://docs.wpilib.org/en/stable/docs/software/can-devices/can-addressing.html
PRIMER = """
FRC robot primer, for deciding where on the robot an issue belongs.
Control system. The roboRIO is the robot controller: it runs the team's
code and reaches the driver station through the robot radio over Ethernet. Power flows from the
12 volt battery through the main breaker to the power distribution hub (REV PDH) or panel (CTRE
PDP), which feeds the roboRIO, the radio's power, every motor controller, and other devices through
smaller breakers or fuses.
CAN bus. Motor controllers (REV SPARK MAX and SPARK Flex, CTRE Talon FX built into Kraken and Falcon
motors, Talon SRX, Victor SPX), sensors such as CANcoder and Pigeon, the power distribution hub, and
the pneumatic hub can share a CAN bus. A robot may have additional buses through a CANivore.
The roboRIO bus runs from device to device and commonly ends at power distribution. One loose
connection can affect several devices. Device identity includes its bus, manufacturer, type, and
device number; a CAN ID alone does not identify a physical part. The CAD rarely records that wiring.
Messages. A CAN timeout or "message not found" means a device did not answer; the device type,
its ID, or the class in the stack trace says which kind of device, such as PowerDistribution for
the power hub. Brownout and low input voltage reports mean the battery voltage sagged under load:
check the battery, the main breaker, the main power wiring, and power distribution. Lost
communication and ping timeouts point to the radio, its power, and the Ethernet cable to the
roboRIO, or to the field network. Loop overruns, watchdog messages, exceptions, crashes, and low
disk space or a log that could not start come from robot code or storage on the roboRIO.
"Output not updated often enough" is motor safety in robot code, about the mechanism it names.
Joystick and controller messages are about the driver station's USB controllers, not the robot.
Mechanisms. A motor or controller a message names belongs to the subsystem that uses it, such as
the drivetrain (swerve modules or gearboxes), intake, shooter, arm, elevator, climber, or indexer.
robot_inventory lists control system parts recognized from CAD labels. A missing entry means the
part was not recognized, not proof it is physically absent. When there is no matching CAD part,
leave part_ids empty for it; never put
the issue on a different part to fill the gap. devices_in_log lists the devices the messages in
this section name. Match a device to a candidate of the same type; when only a similar type is in
the CAD, such as a SPARK Flex for a SPARK MAX message, say so and mark the location uncertain.
"""

DEVICES = (
    ("SPARK MAX", re.compile(r"spark\s*max|sparkmax", re.I)),
    ("SPARK Flex", re.compile(r"spark\s*flex|sparkflex", re.I)),
    ("Talon FX", re.compile(r"talon\s*fx|talonfx", re.I)),
    ("Talon SRX", re.compile(r"talon\s*srx|talonsrx", re.I)),
    ("Victor SPX", re.compile(r"victor\s*spx|victorspx", re.I)),
    ("CANcoder", re.compile(r"cancoder", re.I)),
    ("Pigeon IMU", re.compile(r"pigeon", re.I)),
    ("CANivore", re.compile(r"canivore", re.I)),
    ("Power distribution", re.compile(r"power\s*distribution|powerdistribution|\bpd[hp]\b", re.I)),
    ("Pneumatic hub", re.compile(r"pneumatic\s*hub|pneumatichub|\bpcm\b", re.I)),
    ("navX", re.compile(r"navx", re.I)),
    ("Limelight camera", re.compile(r"limelight", re.I)),
)
NEARBY_ID = re.compile(
    r"^\s*[\]):,\-]?\s*(?:can\s*id|device\s*id|id)\s*[:#=]?\s*([0-9]{1,2})\b", re.I
)


def devices_in_log(texts: Iterable[str]) -> list[str]:
    """The devices these messages and stack traces name, with a CAN ID when one is written next
    to the device. Duplicates are listed once."""
    found: dict[str, None] = {}
    for text in texts:
        for label, pattern in DEVICES:
            for match in pattern.finditer(text):
                number = NEARBY_ID.match(text[match.end() : match.end() + 40])
                if number and int(number.group(1)) > 63:
                    number = None
                found[f"{label} (CAN ID {number.group(1)})" if number else label] = None
                if len(found) >= 16:
                    return list(found)
    return list(found)
