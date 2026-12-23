import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

/** How long the guard may take to answer. Its own waits add up to 12 seconds. */
const ANSWER_MS = 30_000;

/** Stops whatever an agent leaves running, such as a test server, even when the program that started it is gone. */
export interface Guard {
  /** Call before the agent can start anything. What it starts from then on is covered. */
  attach(pid: number): Promise<void>;
  /** Stops everything still running. True when there was something to stop. */
  stop(): Promise<boolean>;
}

export const startGuard = (): Promise<Guard> => (process.platform === "win32" ? windowsGuard() : Promise.resolve(groupGuard()));

/** The work is in guard.ps1: Node cannot create a Windows job itself. */
async function windowsGuard(): Promise<Guard> {
  const script = fileURLToPath(new URL("guard.ps1", import.meta.url));
  const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (d) => (stderr += d));
  child.on("error", (e) => (stderr += e.message));
  // A guard that has died is reported by `expect`.
  child.stdin.on("error", () => {});
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const expect = async (word: string): Promise<string> => {
    const timer = setTimeout(() => child.kill(), ANSWER_MS);
    const { value } = await lines.next();
    clearTimeout(timer);
    if (typeof value === "string" && value.startsWith(word)) return value.slice(word.length);
    // Ending the guard closes the job, which stops everything in it.
    child.kill();
    throw new Error(`agent guard failed before "${word.trim()}": ${stderr.trim() || "no output"}`);
  };
  await expect("ready");
  let attached = false;
  return {
    async attach(pid) {
      child.stdin.write(`${pid}\n`);
      await expect("attached");
      attached = true;
    },
    async stop() {
      child.stdin.end();
      return attached && Number(await expect("left ")) > 0;
    },
  };
}

/** The agent must be started with `detached`, so that it leads its own process group. */
function groupGuard(): Guard {
  let group: number | undefined;
  const kill = (): boolean => {
    if (group === undefined) return false;
    try {
      return process.kill(-group, "SIGKILL");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ESRCH") return false;
      throw e;
    }
  };
  return {
    async attach(pid) {
      group = pid;
      process.on("exit", kill);
    },
    async stop() {
      process.off("exit", kill);
      return kill();
    },
  };
}
