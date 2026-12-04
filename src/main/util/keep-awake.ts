import type { ChildProcess } from "node:child_process";
import { powerSaveBlocker } from "electron";
import { logError } from "./error-log";
import { PLATFORM } from "./host-platform";
import { killProcessTree, runProcess } from "./process";

/** A hold ends this long after the last turn did, so turns following one another (a queued prompt)
 *  keep it rather than start another program (Platform.sleepHoldCommand). */
export const RELEASE_GRACE_MS = 60_000;

/** A hold on the computer's idle sleep. */
export interface SleepHold {
  release(): void;
}

/** Electron's blocker, or the platform's program where that holds none (Platform.sleepHoldCommand).
 *  "prevent-app-suspension" keeps the system running and lets the display turn off. */
export function holdSleep(): SleepHold {
  const command = PLATFORM.sleepHoldCommand(process.pid);
  if (command === undefined) {
    const id = powerSaveBlocker.start("prevent-app-suspension");
    return { release: () => powerSaveBlocker.stop(id) };
  }
  let child: ChildProcess | undefined;
  let released = false;
  void runProcess(command.executable, command.args, { onSpawn: (spawned) => (child = spawned) }).then(({ code, stderr, error }) => {
    // Not started again while the hold lasts: refused once (a policy), it would be again. A start
    // that failed runProcess logged itself.
    if (!released && error === undefined) {
      logError(`the computer could not be kept awake: ${command.executable} ended with ${code}`, stderr);
    }
  });
  return {
    release: () => {
      released = true;
      if (child) {
        killProcessTree(child);
      }
    },
  };
}

/**
 * Keeps the computer from going to sleep while a tab works a turn and the System tab wants it
 * (`GeneralSettings.keepAwake`), and for `RELEASE_GRACE_MS` after; switched off, it lets go at once.
 */
export class KeepAwake {
  private hold: SleepHold | undefined;
  private releasing: ReturnType<typeof setTimeout> | undefined;
  private working = false;

  constructor(
    private readonly wanted: () => boolean,
    private readonly startHold: () => SleepHold = holdSleep,
  ) {}

  /** Whether a tab works a turn now (`SessionRegistryCallbacks.onWorking`). */
  setWorking(working: boolean): void {
    this.working = working;
    this.update();
  }

  /** The setting was written. */
  settingChanged(): void {
    this.update();
  }

  private update(): void {
    if (!this.wanted()) {
      this.release();
    } else if (this.working) {
      clearTimeout(this.releasing);
      this.releasing = undefined;
      this.hold ??= this.startHold();
    } else if (this.hold && this.releasing === undefined) {
      this.releasing = setTimeout(() => this.release(), RELEASE_GRACE_MS);
    }
  }

  private release(): void {
    clearTimeout(this.releasing);
    this.releasing = undefined;
    this.hold?.release();
    this.hold = undefined;
  }
}
