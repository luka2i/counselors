import { type ChildProcess, execFileSync } from 'node:child_process';

const WINDOWS_TASKKILL_TIMEOUT_MS = 1500;

/** Kill an entire process group, falling back to just the child. */
export function killProcessGroup(
  child: ChildProcess,
  signal: NodeJS.Signals,
): void {
  const exited = child.exitCode !== null || child.signalCode !== null;
  if (exited && process.platform === 'win32') return;
  if (process.platform === 'win32') {
    try {
      if (child.pid) {
        const taskkillArgs = ['/PID', String(child.pid), '/T'];
        if (signal === 'SIGKILL') {
          taskkillArgs.push('/F');
        }

        // Windows has no POSIX process groups; kill the full process tree.
        execFileSync('taskkill', taskkillArgs, {
          stdio: 'ignore',
          windowsHide: true,
          timeout: WINDOWS_TASKKILL_TIMEOUT_MS,
        });
        return;
      }
    } catch {
      // Fall through to direct child kill.
    }
  } else if (child.pid) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      // Fall through to direct child kill.
    }
  }

  try {
    if (!exited) child.kill(signal);
  } catch {
    /* already dead */
  }
}
