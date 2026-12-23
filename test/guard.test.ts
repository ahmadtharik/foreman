import { test } from "node:test";
import assert from "node:assert/strict";
import { execGuarded } from "../src/agent/claude-code.ts";

const node = (code: string, timeoutMs = 60_000, stdin?: string) =>
  execGuarded(process.execPath, ["-e", code], process.cwd(), timeoutMs, [], stdin);

// Prints the pid of a program that outlives the one that started it and holds its output open.
// On Windows, Node stops a child that is not detached. Elsewhere, detached would leave the process group.
const LEAVE_ONE = `
  require("node:fs").readFileSync(0); // the guard is on once stdin ends
  const child = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"],
    { detached: process.platform === "win32", stdio: "inherit" });
  child.unref();
  console.log(child.pid);`;

/** A stopped program can stay listed for a moment outside Windows. */
async function gone(pid: number): Promise<boolean> {
  for (let i = 0; i < 50; i++) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

test("guard: a program left running is stopped and reported, and the output is kept", async () => {
  const r = await node(`${LEAVE_ONE} process.exitCode = 3;`);
  assert.equal(r.code, 3);
  assert.equal(r.leftovers, "the agent had left programs running");
  assert.ok(await gone(Number(r.stdout)), `pid ${r.stdout.trim()} is still running`);
});

test("guard: a timeout stops the command and what it started", async () => {
  const r = await node(`${LEAVE_ONE} setInterval(() => {}, 1000);`, 3_000);
  assert.notEqual(r.code, 0);
  assert.ok(await gone(Number(r.stdout)), `pid ${r.stdout.trim()} is still running`);
});

test("guard: a clean run gets its prompt and reports nothing left", async () => {
  const r = await node(`process.stdin.pipe(process.stdout);`, 60_000, "the prompt");
  assert.deepEqual(r, { code: 0, stdout: "the prompt", stderr: "" });
});

test("guard: a guard that fails at the end is reported, and the result is kept", async () => {
  const broken = async () => ({ attach: async () => {}, stop: () => Promise.reject(new Error("guard broke")) });
  const r = await execGuarded(process.execPath, ["-e", "console.log(1)"], process.cwd(), 60_000, [], "", broken);
  assert.deepEqual(r, { code: 0, stdout: "1\n", stderr: "", leftovers: "guard broke" });
});

test("guard: a command that cannot start rejects", async () => {
  await assert.rejects(execGuarded("no-such-command-foreman", [], process.cwd(), 5_000), /ENOENT/);
});
