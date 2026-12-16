/**
 * Environment for agent runs. Only named variables pass (an allow-list), so a
 * secret the agent does not need never reaches it. Cost rule: runs must bill to
 * the Claude plan, so an API key is never passed, not even through `keep`.
 */
const ALLOW = new Set([
  "PATH", "Path", "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP",
  "SystemRoot", "SYSTEMROOT", "ComSpec", "PATHEXT", "LANG", "TERM",
]);
const ALLOW_PREFIX = ["CLAUDE_CODE_", "GIT_"];
// A prefix match that looks like a secret still needs `keep`.
const SECRET_NAME = /TOKEN|SECRET|PASSWORD|KEY/;
// Never passed, even when kept: API billing, bare mode, and the runner's own token.
const NEVER = new Set(["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_SIMPLE", "FOREMAN_GITHUB_TOKEN", "FOREMAN_AGENT_TOKEN"]);
const NO_GIT_PROMPT = { GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" };

function allowed(name: string, keep: string[]): boolean {
  if (NEVER.has(name)) return false;
  if (ALLOW.has(name) || keep.includes(name)) return true;
  return ALLOW_PREFIX.some((p) => name.startsWith(p)) && !SECRET_NAME.test(name);
}

export function agentEnv(base: NodeJS.ProcessEnv = process.env, keep: string[] = []): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(base)) {
    if (allowed(k, keep)) env[k] = v;
  }
  // The agent's GitHub token is its own, under the name the skills use.
  if (base.FOREMAN_AGENT_TOKEN) env.FOREMAN_GITHUB_TOKEN = base.FOREMAN_AGENT_TOKEN;
  // Git must fail at once instead of waiting for a sign-in prompt no one can answer.
  Object.assign(env, NO_GIT_PROMPT);
  return env;
}
