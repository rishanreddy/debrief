import { useState } from 'react';
import { ArrowLeft, ArrowRight, Bot, Box, Check, Cpu, FileText, FlaskConical, Glasses, Layers, Monitor, Sparkles, Upload } from 'lucide-react';
import { Dialog, DialogContent } from './ui/dialog';
import { Button } from './ui/button';
import { Badge } from './ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from './ui/card';
import { useAIDefault, useAISetup } from '../hooks/useAI';
import { BrandMark } from './BrandMark';

interface OnboardingModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onTrySample?: () => void;
  onUploadLog?: () => void;
}

const TOTAL_STEPS = 5;

export function OnboardingModal({ open, onOpenChange, onTrySample, onUploadLog }: OnboardingModalProps) {
  const [step, setStep] = useState(0);
  const ai = useAIDefault();
  const setup = useAISetup();

  function finish(trySample = false) {
    try {
      localStorage.setItem('robodiag_onboarded', 'true');
    } catch {
      // Storage unavailable
    }
    onOpenChange(false);
    if (trySample && onTrySample) {
      onTrySample();
    }
  }

  function handleOpenChange(nextOpen: boolean) {
    if (!nextOpen) {
      try {
        localStorage.setItem('robodiag_onboarded', 'true');
      } catch {
        // Storage unavailable
      }
    }
    onOpenChange(nextOpen);
  }

  const aiReady = ai.data?.state === 'ready';

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-2xl sm:max-w-3xl overflow-hidden p-0 gap-0 border-border bg-card shadow-2xl">
        {/* Header with step progress indicator */}
        <div className="bg-muted/40 border-b border-border px-6 pt-5 pb-4">
          <div className="flex items-center justify-between gap-4 mb-3">
            <div className="flex items-center gap-2.5">
              <div className="size-8 rounded-lg bg-primary/10 border border-primary/20 flex items-center justify-center text-primary">
                <BrandMark />
              </div>
              <span className="font-semibold text-sm tracking-wide uppercase text-muted-foreground">
                Welcome to Debrief
              </span>
            </div>
            <Badge variant="outline" className="text-xs font-mono">
              Step {step + 1} of {TOTAL_STEPS}
            </Badge>
          </div>

          {/* Stepper Dots / Bars */}
          <div className="grid grid-cols-5 gap-1.5 h-1.5 rounded-full overflow-hidden bg-muted">
            {Array.from({ length: TOTAL_STEPS }).map((_, index) => (
              <div
                key={index}
                className={`h-full transition-[width] duration-300 ease-out ${
                  index <= step ? 'bg-primary' : 'bg-muted-foreground/20'
                }`}
              />
            ))}
          </div>
        </div>

        {/* Slide Contents */}
        <div className="px-6 py-6 min-h-[380px] max-h-[65vh] overflow-y-auto">
          {step === 0 && (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <h2 className="text-2xl font-bold tracking-tight text-foreground flex items-center gap-2">
                  <Sparkles className="size-6 text-primary" />
                  Your Robot Diagnostics, Made Visual & Simple
                </h2>
                <p className="text-muted-foreground text-sm leading-relaxed">
                  Diagnosing FRC match problems used to require reading thousands of lines of raw telemetry code.
                  Debrief changes that: anyone on your team can pinpoint robot failures in 3D and VR with zero programming experience!
                </p>
              </div>

              <div className="grid sm:grid-cols-3 gap-3 pt-2">
                <Card className="border-border/80 bg-background/50 hover:bg-background/80 transition-colors">
                  <CardHeader className="p-4 pb-2">
                    <div className="size-8 rounded-md bg-info/15 text-info flex items-center justify-center mb-1">
                      <FileText className="size-4" />
                    </div>
                    <CardTitle className="text-sm font-semibold">1. Instant Parsing</CardTitle>
                  </CardHeader>
                  <CardContent className="p-4 pt-0 text-xs text-muted-foreground">
                    Drop your Driver Station or WPILib logs. Built-in rules and AI scan for CAN timeouts, brownouts, and voltage drops automatically.
                  </CardContent>
                </Card>

                <Card className="border-border/80 bg-background/50 hover:bg-background/80 transition-colors">
                  <CardHeader className="p-4 pb-2">
                    <div className="size-8 rounded-md bg-warning/15 text-warning flex items-center justify-center mb-1">
                      <Box className="size-4" />
                    </div>
                    <CardTitle className="text-sm font-semibold">2. 3D Augmentation</CardTitle>
                  </CardHeader>
                  <CardContent className="p-4 pt-0 text-xs text-muted-foreground">
                    Errors are placed right on your robot's 3D CAD model, showing you exactly which motor, sensor, or gearbox had an issue.
                  </CardContent>
                </Card>

                <Card className="border-border/80 bg-background/50 hover:bg-background/80 transition-colors">
                  <CardHeader className="p-4 pb-2">
                    <div className="size-8 rounded-md bg-success/15 text-success flex items-center justify-center mb-1">
                      <Glasses className="size-4" />
                    </div>
                    <CardTitle className="text-sm font-semibold">3. VR Pit Walkthrough</CardTitle>
                  </CardHeader>
                  <CardContent className="p-4 pt-0 text-xs text-muted-foreground">
                    Put on a Meta Quest headset to inspect a full-scale virtual robot in the pit, or explore using desktop 3D orbit controls.
                  </CardContent>
                </Card>
              </div>
            </div>
          )}

          {step === 1 && (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <h2 className="text-xl font-bold tracking-tight text-foreground flex items-center gap-2">
                  <Layers className="size-5 text-primary" />
                  The Organized 3-Step Pipeline
                </h2>
                <p className="text-muted-foreground text-sm">
                  Every log flows through an intuitive, organized pipeline so you always know what to do next:
                </p>
              </div>

              <div className="space-y-3 pt-1">
                <div className="flex items-start gap-3.5 p-3.5 rounded-lg border border-border bg-background/60">
                  <span className="size-7 rounded-full bg-primary text-primary-foreground text-xs font-bold flex items-center justify-center flex-none">
                    1
                  </span>
                  <div className="space-y-1">
                    <h3 className="text-sm font-semibold text-foreground">Upload Log & Parse Diagnostics</h3>
                    <p className="text-xs text-muted-foreground leading-relaxed">
                      Drop your WPILib <code className="text-[11px] bg-muted px-1 py-0.5 rounded">.wpilog</code> or Driver Station <code className="text-[11px] bg-muted px-1 py-0.5 rounded">.dsevents</code> file. Debrief automatically extracts the readings and fault events it records.
                    </p>
                  </div>
                </div>

                <div className="flex items-start gap-3.5 p-3.5 rounded-lg border border-border bg-background/60">
                  <span className="size-7 rounded-full bg-primary text-primary-foreground text-xs font-bold flex items-center justify-center flex-none">
                    2
                  </span>
                  <div className="space-y-1">
                    <h3 className="text-sm font-semibold text-foreground">Review & Edit Detected Errors</h3>
                    <p className="text-xs text-muted-foreground leading-relaxed">
                      View all identified errors in plain English. You have full control: mark false alarms as <strong className="text-foreground">"Not a problem"</strong>, verify real issues, and add repair notes for the pit crew.
                    </p>
                  </div>
                </div>

                <div className="flex items-start gap-3.5 p-3.5 rounded-lg border border-border bg-background/60">
                  <span className="size-7 rounded-full bg-primary text-primary-foreground text-xs font-bold flex items-center justify-center flex-none">
                    3
                  </span>
                  <div className="space-y-1">
                    <h3 className="text-sm font-semibold text-foreground">Augment on 3D Robot & View / Send to VR</h3>
                    <p className="text-xs text-muted-foreground leading-relaxed">
                      Confirmed errors are augmented onto your robot's 3D components. Inspect interactively on your laptop or click one button to beam it into a Meta Quest VR headset!
                    </p>
                  </div>
                </div>
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <h2 className="text-xl font-bold tracking-tight text-foreground flex items-center gap-2">
                  <Bot className="size-5 text-primary" />
                  AI & Rule-Based Diagnostics
                </h2>
                <p className="text-muted-foreground text-sm">
                  Debrief works out of the box with built-in rule checks, and can be supercharged with AI:
                </p>
              </div>

              <div className="grid sm:grid-cols-2 gap-3 pt-1">
                <div className="p-4 rounded-lg border border-border bg-background/60 space-y-2">
                  <div className="flex items-center gap-2">
                    <Cpu className="size-4 text-cyan" />
                    <h3 className="text-sm font-semibold text-foreground">Built-in Rule Checks</h3>
                    <Badge variant="outline" className="text-[10px] ml-auto">Always On</Badge>
                  </div>
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    100% offline and deterministic. Detects battery voltage drops, roboRIO brownouts, CAN communication timeouts, and excessive motor current without needing an internet connection.
                  </p>
                </div>

                <div className="p-4 rounded-lg border border-border bg-background/60 space-y-2">
                  <div className="flex items-center gap-2">
                    <Sparkles className="size-4 text-primary" />
                    <h3 className="text-sm font-semibold text-foreground">AI Root-Cause Engine</h3>
                    <Badge variant={aiReady ? 'default' : 'secondary'} className="text-[10px] ml-auto">
                      {aiReady ? 'Connected' : 'Optional'}
                    </Badge>
                  </div>
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    Install OpenCode, sign in to the AI account you already have, and choose a model. AI setup walks you through it. AI then explains possible causes, suggests checks, and suggests where to look on your robot.
                  </p>
                </div>
              </div>

              {/* Live AI Status Bar */}
              <div className="flex items-center justify-between p-3 rounded-lg border border-border bg-muted/30">
                <div className="flex items-center gap-2.5">
                  <span className={`size-2.5 rounded-full ${aiReady ? 'bg-success animate-pulse' : 'bg-muted-foreground/40'}`} />
                  <span className="text-xs text-foreground font-medium">
                    {aiReady ? `AI Ready: ${ai.data?.connection?.name ?? 'Connected'}` : 'AI Not Connected (Built-in rule checks active)'}
                  </span>
                </div>
                <Button size="sm" variant="outline" onClick={setup.open}>
                  {aiReady ? 'Change AI' : 'Configure AI (Optional)'}
                </Button>
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <h2 className="text-xl font-bold tracking-tight text-foreground flex items-center gap-2">
                  <Glasses className="size-5 text-primary" />
                  3D CAD Models & Meta Quest VR
                </h2>
                <p className="text-muted-foreground text-sm">
                  View your robot directly on your computer or step into virtual reality in the pit:
                </p>
              </div>

              <div className="grid sm:grid-cols-2 gap-3 pt-1">
                <div className="p-4 rounded-lg border border-border bg-background/60 space-y-2">
                  <div className="flex items-center gap-2 text-foreground font-semibold text-sm">
                    <Monitor className="size-4 text-primary" />
                    Desktop 3D Inspector
                  </div>
                  <ul className="text-xs text-muted-foreground space-y-1.5 list-disc list-inside">
                    <li>Orbit, rotate, and zoom into every subsystem</li>
                    <li>Scrub through match time to watch faults appear</li>
                    <li>Click any part to inspect sensor telemetry and health</li>
                    <li>Works in any standard web browser</li>
                  </ul>
                </div>

                <div className="p-4 rounded-lg border border-border bg-background/60 space-y-2">
                  <div className="flex items-center gap-2 text-foreground font-semibold text-sm">
                    <Glasses className="size-4 text-cyan" />
                    Meta Quest VR Headset
                  </div>
                  <ul className="text-xs text-muted-foreground space-y-1.5 list-disc list-inside">
                    <li>Open the Meta Quest Browser on your headset</li>
                    <li>Navigate to the local address over pit Wi-Fi</li>
                    <li>No app download or cable required</li>
                    <li>Inspect full-scale 3D robot with your pit crew</li>
                  </ul>
                </div>
              </div>

              <div className="p-3 rounded-lg border border-border/80 bg-background/40 flex items-center gap-3">
                <Box className="size-5 text-muted-foreground flex-none" />
                <p className="text-xs text-muted-foreground">
                  <strong className="text-foreground">Have your team's robot CAD?</strong> Upload your <code className="text-[11px] bg-muted px-1 py-0.5 rounded">.glb</code> or export folder once. If not, Debrief provides a pre-loaded FRC practice robot!
                </p>
              </div>
            </div>
          )}

          {step === 4 && (
            <div className="space-y-4 text-center py-2">
              <div className="size-12 rounded-full bg-success/15 text-success flex items-center justify-center mx-auto mb-2">
                <Check className="size-6" />
              </div>
              <div className="space-y-1.5 max-w-md mx-auto">
                <h2 className="text-2xl font-bold tracking-tight text-foreground">
                  You're Ready to Roll!
                </h2>
                <p className="text-muted-foreground text-sm leading-relaxed">
                  Start with a practice match log to experience the entire pipeline in seconds, or upload your own team's log right now.
                </p>
              </div>

              <div className="grid sm:grid-cols-2 gap-3 max-w-lg mx-auto pt-4 text-left">
                <button
                  type="button"
                  onClick={() => finish(true)}
                  className="p-4 rounded-xl border-2 border-primary/40 hover:border-primary bg-primary/5 hover:bg-primary/10 transition-[border-color,background-color] duration-150 text-left flex flex-col justify-between gap-3 group"
                >
                  <div className="flex items-center justify-between">
                    <FlaskConical className="size-6 text-primary" />
                    <Badge variant="default">Recommended</Badge>
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-foreground group-hover:text-primary transition-colors">
                      Try Sample Match Log
                    </h3>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Test drive error detection and 3D augmentation with realistic match data.
                    </p>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    finish(false);
                    onUploadLog?.();
                  }}
                  className="p-4 rounded-xl border border-border hover:border-foreground/30 bg-background/60 hover:bg-background transition-[border-color,background-color] duration-150 text-left flex flex-col justify-between gap-3 group"
                >
                  <div className="flex items-center justify-between">
                    <Upload className="size-6 text-muted-foreground group-hover:text-foreground" />
                    <Badge variant="outline">Your Logs</Badge>
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-foreground">
                      Upload Robot Log
                    </h3>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Open your .wpilog or .dsevents file directly.
                    </p>
                  </div>
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Footer with Back / Next navigation */}
        <div className="bg-muted/30 border-t border-border px-6 py-3.5 flex items-center justify-between">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => finish(false)}
            className="text-xs text-muted-foreground hover:text-foreground"
          >
            Skip tour
          </Button>

          <div className="flex items-center gap-2">
            {step > 0 && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setStep(current => current - 1)}
              >
                <ArrowLeft className="size-3.5" data-icon="inline-start" />
                Back
              </Button>
            )}

            {step < TOTAL_STEPS - 1 ? (
              <Button
                size="sm"
                onClick={() => setStep(current => current + 1)}
              >
                Next
                <ArrowRight className="size-3.5" data-icon="inline-end" />
              </Button>
            ) : (
              <Button
                size="sm"
                onClick={() => finish(false)}
              >
                Done
              </Button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
