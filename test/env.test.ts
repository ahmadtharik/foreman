import { test } from "node:test";
import assert from "node:assert/strict";
import { agentEnv } from "../src/agent/env.ts";
import { DEFAULTS, DEFAULT_STAGES, validate } from "../src/config.ts";

test("agent env never carries an API key", () => {
  const env = agentEnv({ ANTHROPIC_API_KEY: "x", PATH: "/bin", GITHUB_TOKEN: "t", CLAUDE_CODE_SIMPLE: "1" });
  assert.deepEqual(env, { PATH: "/bin", GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" });
});

test("a scoped token can be kept on purpose, the API key cannot be re-added by accident", () => {
  const env = agentEnv({ ANTHROPIC_API_KEY: "x", FOREMAN_REPO_TOKEN: "t" }, ["FOREMAN_REPO_TOKEN"]);
  assert.deepEqual(env, { FOREMAN_REPO_TOKEN: "t", GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" });
  assert.equal(agentEnv({ ANTHROPIC_API_KEY: "x" }, ["ANTHROPIC_API_KEY"]).ANTHROPIC_API_KEY, undefined);
});

test("keepEnv keeps a named extra variable", () => {
  assert.equal(agentEnv({ PATH: "/bin", HTTPS_PROXY: "http://proxy" }, ["HTTPS_PROXY"]).HTTPS_PROXY, "http://proxy");
});

test("an unknown variable is dropped", () => {
  const env = agentEnv({ PATH: "/bin", STRIPE_KEY: "x", OPENAI_API_KEY: "y", AWS_ACCESS_KEY_ID: "a", GITHUB_PAT: "g", DATABASE_URL: "d" });
  assert.deepEqual(env, { PATH: "/bin", GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" });
});

test("allow-listed names and CLAUDE_CODE_ and GIT_ variables pass, unless the name looks like a secret", () => {
  const env = agentEnv({ Path: "p", USERPROFILE: "u", TEMP: "t", CLAUDE_CODE_GIT_BASH_PATH: "b", GIT_SSH_COMMAND: "s", GIT_TOKEN: "x", CLAUDE_CODE_OAUTH_TOKEN: "o" });
  assert.deepEqual(Object.keys(env).sort(), ["CLAUDE_CODE_GIT_BASH_PATH", "GCM_INTERACTIVE", "GIT_SSH_COMMAND", "GIT_TERMINAL_PROMPT", "Path", "TEMP", "USERPROFILE"]);
});

test("a prefixed name containing PASSWORD is dropped like TOKEN, SECRET and KEY", () => {
  const env = agentEnv({ GIT_PASSWORD: "p", CLAUDE_CODE_PASSWORD: "p", GIT_TOKEN: "t", GIT_SECRET: "s", GIT_API_KEY: "k", GIT_EXEC_PATH: "e" });
  assert.deepEqual(Object.keys(env).sort(), ["GCM_INTERACTIVE", "GIT_EXEC_PATH", "GIT_TERMINAL_PROMPT"]);
});

test("the agent gets the agent token as FOREMAN_GITHUB_TOKEN, never the runner's token", () => {
  const env = agentEnv({ PATH: "/bin", FOREMAN_AGENT_TOKEN: "agenttok123", FOREMAN_GITHUB_TOKEN: "runnertok" }, ["FOREMAN_GITHUB_TOKEN"]);
  assert.equal(env.FOREMAN_GITHUB_TOKEN, "agenttok123");
  assert.equal(env.FOREMAN_AGENT_TOKEN, undefined);
});

test("without an agent token the agent gets no GitHub token", () => {
  assert.equal(agentEnv({ PATH: "/bin", FOREMAN_GITHUB_TOKEN: "runnertok" }, ["FOREMAN_GITHUB_TOKEN"]).FOREMAN_GITHUB_TOKEN, undefined);
});

test("git never waits for a sign-in prompt, even when the base env asks for one", () => {
  const env = agentEnv({ PATH: "/bin", GIT_TERMINAL_PROMPT: "1", GCM_INTERACTIVE: "always" }, ["GIT_TERMINAL_PROMPT", "GCM_INTERACTIVE"]);
  assert.equal(env.GIT_TERMINAL_PROMPT, "0");
  assert.equal(env.GCM_INTERACTIVE, "never");
});

test("default settings validate", () => {
  validate({ ...DEFAULTS, targetRepo: "a/b", targetPath: "../b", board: { kind: "github", projectNumber: 1 }, testStartCommand: "npm start" });
});

test("default stages cover every result their stage can produce", () => {
  assert.deepEqual(Object.keys(DEFAULT_STAGES[0]!.on).sort(), ["blocked", "built"]);
  assert.deepEqual(Object.keys(DEFAULT_STAGES[1]!.on).sort(), ["environment", "fail", "pass", "test-case-wrong"]);
});
