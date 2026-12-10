# Physical Quest 2 test procedure

Status: **not yet performed**. Desktop scene tests do not verify an immersive XR
session, tracked controllers, headset comfort, or headset frame rate.

Record the tester, date, Quest system/browser versions, model URL, and the
hardware result for each step. Use the supplied CAD and repeat the interaction
checks with the lightweight demo robot.

1. Build the frontend and start one FastAPI worker as described in the README.
2. Connect the Mac and Quest to a working network. Start the trusted HTTPS tunnel
   and open its HTTPS address in Quest Browser's regular 2D window.
3. Confirm the page has no certificate warning, reports Backend connected, and
   clearly says Simulation mode and Demo data.
4. Wait for the robot to load. Check that its proportions, orientation, textures,
   and colors match the CAD. Try browser-window inspection and model reset.
5. Confirm Enter VR is enabled. Select it and grant the WebXR permission. Record
   any denial or unsupported-browser message instead of calling the test passed.
6. Confirm you stand at floor height in front of the robot. Head rotation and
   movement should match physical motion. Remain inside the headset's safe area.
7. Confirm that both floating panels appear inside the immersive view and that
   their text is readable at a comfortable distance.
8. With the left controller, point its ray at a visible part and press the
   trigger. Check that a specific nested CAD mesh is selected, not the entire
   robot. Confirm its information and cyan highlight.
9. Repeat with the right controller on another part. Check ray visibility,
   selection responsiveness, and that the previous selection clears.
10. Activate Motor disconnect on the VR panel. Check the red motor highlight,
    critical severity, communication-loss description, and 124.8s simulated timestamp.
    Open Checks for controller-power/CAN troubleshooting and Evidence for the
    simulated observations. Verify the pages do not overlap controls.
11. Select the detected finding with either controller. Confirm its logical
    component becomes selected. The headset camera must not jump to it.
12. Activate Drivetrain issue. Confirm only the assigned drive motor assembly has
    the amber fault state and its panel shows the matching description and checks.
13. Activate Sensor failure. Confirm the assigned encoder cover has the warning
    state and the panel shows invalid simulated feedback and sensor checks.
14. Clear faults. Verify the report is healthy and the CAD's original materials
    return. Clear selection and verify that its cyan state also disappears.
15. Use Rotate left/right, Smaller/Larger, and Closer/Farther with each controller.
    The model should move while the headset camera follows only physical motion.
16. Use Reset view. Confirm model size, orientation, and position return to their
    initial values. Naturally walk around the model within your safe area.
    Hold each grip individually and move the model. Hold both grips to resize
    and turn it. Release one grip and check there is no position jump. The
    headset camera must follow physical motion only. Check Y resets the model.
17. Verify ray selection and text remain usable on parts behind other geometry.
    Select through the detected-finding buttons when a part is occluded.
    Isolate a selected part, hide it, and use B or Show all to restore the robot.
    Hidden surfaces must not intercept rays. Select a fault while another part
    is isolated and verify its component is revealed. Move and turn naturally,
    then press A to place panels in front of the current view. Repeat seated.
18. Measure headset frame timing with the headset/browser profiling tools for
    at least 60 seconds, including controller rays and a highlighted fault.
    Record refresh rate, median frame rate, missed frames, and model draw calls.
    Target approximately 72 FPS. A desktop measurement is not evidence of this.
    Compare Balanced and Detail, plus full robot versus isolated component.
    Record peak memory and load time for the original export. On-screen render
    FPS estimates are not a substitute for headset compositor timing.
19. Use Exit VR. Check that the normal dashboard returns, its camera controls
    work, and the diagnostic report matches what was visible in VR. Re-enter VR
    once to check resource and controller lifecycle behavior.
20. Disconnect the backend temporarily. Verify the 2D and VR interfaces identify
    stale reports. Restore the server and confirm reconnection and report refresh.

If frame rate is low, compare Demo robot and an isolated original component to
identify model cost. Use Balanced rendering and record CPU/GPU frame timing.
Keep the original CAD unchanged. Record any memory/load failures and which
views remain usable. Do not mark the original export verified based only on
the placeholder. Keep failures in the record until a physical retest passes.
