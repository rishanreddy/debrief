/**
 * A Driver Station event file with two issues, a CAN error and a robot-code crash. An event file is
 * a header, then records of a LabVIEW time and text, so a small one can be written here.
 */
export function twoIssueEvents(): Buffer {
  const lastEpoch = (Date.UTC(2026, 6, 6, 23, 13, 18) - Date.UTC(1904, 0, 1)) / 1000;
  const header = Buffer.alloc(20);
  header.writeInt32BE(4, 0); header.writeBigInt64BE(BigInt(lastEpoch), 4);
  const text = Buffer.from([
    'FMS Connected:   None - 0:0, Field Time: -100/0/0 0:0:0\n -- FRC Driver Station - Version 26.0',
    '<TagVersion>1 <time> 03.500 <count> 1 <flags> 1 <Code> -44087 <details> CAN: Message not found <location> frc.robot.Main.main(Main.java:23) <stack> edu.wpi.first.hal.PowerDistributionJNI.getTotalCurrent(Native Method)\n',
    '<TagVersion>1 <time> 05.000 <count> 1 <flags> 1 <Code> 1 <details> Unhandled exception: java.lang.NullPointerException <location> frc.robot.Robot.robotInit(Robot.java:30) <stack> frc.robot.Robot.robotInit(Robot.java:30)\n',
  ].join(' '));
  const record = Buffer.alloc(20);
  record.writeBigInt64BE(BigInt(lastEpoch), 0); record.writeInt32BE(text.length, 16);
  return Buffer.concat([header, record, text]);
}
