# Local OpenCode in Code – OSS

This branch runs an installed OpenCode CLI as a Local Agents harness. It does not install an extension into stock VS Code. Verified on macOS arm64 with OpenCode 2.4.6. Generic ACP peers can still start and restore sessions; they do not inherit OpenCode-specific history, fork or model-catalog capabilities.

## Launch on macOS

Run from the root of the feature branch in the existing checkout. Use the Node version in `.nvmrc` (24.22.3 on this revision) and pnpm 12.26.0. The CLI must already work in a terminal with the account and models you want to use.

```sh
source "$HOME/.nvm/nvm.sh"
nvm install
nvm use
pnpm install --frozen-lockfile
pnpm run build-fast
node build/lib/preLaunch.ts

scope=$(mktemp -d "${TMPDIR:-/tmp}/code-oss-opencode.XXXXXX")
mkdir -p "$scope/user/User" "$scope/extensions" "$scope/shared" "$scope/work"
node --input-type=module - "$scope/user/User/settings.json" "$(command -v opencode)" <<'JS'
import { writeFileSync } from 'node:fs';
const [, , output, command] = process.argv;
if (!command) throw Error('Install OpenCode or put it on PATH first');
const settings = {
  'chat.agentHost.acpAgent.enabled': true,
  'chat.agentHost.acpAgents': [{ id: 'opencode', displayName: 'OpenCode', command, args: ['acp'] }]
};
writeFileSync(output, JSON.stringify(settings, null, 2));
JS
echo "$scope"
VSCODE_SKIP_PRELAUNCH=1 scripts/code.sh --agents \
  --user-data-dir "$scope/user" --extensions-dir "$scope/extensions" --shared-data-dir "$scope/shared"
```

Save the printed directory. To restart, quit **Code – OSS** and repeat just the last command with that same `scope`. Choose **This Computer → OpenCode**, select a workspace folder and choose a named model in **Models** before sending. The session-specific catalog can supply friendlier names after connection. **Agent Default** uses the native session's starting model. If the CLI requires sign-in, finish its normal login in the terminal; this build does not supply a separate account. If an organization policy disables the harness, local settings do not override it.

The editor directories above are isolated; OpenCode deliberately uses its normal native history and credentials. **For smoke tests**, use a disposable OpenCode home with its own login and test directory. Forward that home's `HOME`, `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_STATE_HOME` and `XDG_CACHE_HOME` as absolute paths in the ACP entry's `env`, and use the same values for CLI probes. Do not point history tests at a personal conversation.

## Acceptance matrix

| Behavior | Evidence at the indicated layer | Reproduce |
|---|---|---|
| Local session, workspace and named model | **Electron + real CLI.** Two successive turns in the same chat used Claude Haiku 5.5, then Gemini 3.8 Flash. OpenCode's stored assistant records identified those actual models. Both historic model IDs and the active Gemini selection survived restart. A fresh editor profile with external discovery off offered six Claude/Gemini entries before its first turn. | Choose two available models. Run `opencode api --standalone session.message.list --param sessionID=<test-id> --param order=asc` from the test folder and inspect assistant `model` records, not their response text. |
| Fork the selected completed response, then restart | **Electron + real CLI.** After B existed, **Fork from Here** on response A opened a child. After stopping the app and agent and reopening, parent recalled **mango-3072 + plum-5983**, child **mango-3072 + guava-1834**. Neither recalled the other suffix. Separate native-history assertions checked the stored user turns. | Send two unique markers to the parent with “Remember …; reply only OK.” Fork the first response, send a third marker in the child, quit and reopen. Ask each branch to list the remembered markers without revealing them. Run the [restart probe](../../../src/vs/platform/agentHost/test/node/acp/fixtures/openCodeForkSmoke.ts) for independent process and backend assertions. |
| CLI → Agents, Agents → CLI, duplicates and restore failures | **Real CLI/provider**, both directions: the provider discovered a CLI-created conversation and recalled `HONEYDEW-691`; `opencode run --standalone --session <id>` continued an editor-started chat on the same ID. **Scripted ACP** also covers list pagination, host-ID deduplication, missing records and retry after failed restore. | Create a disposable CLI conversation, enable external sessions in the Agents session filter and open it; continue that ID in either surface. Run the ACP tests below for fault cases. |
| Phase 1 binding recovery | **Disposable SQLite fixture, not a migration of personal data.** Recovered the native ID from the gateway binding, read its native history twice and continued it from the CLI. The fixture SHA-256 was unchanged. No runtime gateway. | Populate the Phase 1 `chats(resource,session_uri,state_json,binding_json)` shape with a test binding `{"provider":"opencode","acpSessionId":"<test-id>","loadSupported":true}`. Use `sqlite3 -readonly fixture.db "select json_extract(binding_json,'$.acpSessionId') from chats"`; reopen that ID through discovery and compare `shasum -a 256 fixture.db` before/after. |
| Side chat | **Electron + native records.** `/btw` opened a separate panel with the parent prefix. Its native ID alone received `SIDE-784`; a subsequent parent-only CLI turn did not appear in the side session. | Send a unique marker via `/btw`, then continue the main chat. Compare user entries for both native IDs. |
| VS Code-only MCP server | **Electron + real CLI + real stdio MCP.** The enabled fixture added one tool-call receipt; the answer contained its token. Disabling the server in the Agents MCP view yielded `unavailable` and no additional receipt. **Real ACP denial:** rejecting an explicit native permission prompt also produced zero new tool calls. | Configure only the agent host with a stdio server named `vscode-fixture`: command = absolute Node executable, args = absolute path to the compiled `out/vs/platform/agentHost/test/node/acp/fixtures/openCodeMcpFixture.js` ([source](../../../src/vs/platform/agentHost/test/node/acp/fixtures/openCodeMcpFixture.ts)), disposable receipt-file path, and a fresh token. Ask for `fixture_token`. Toggle **Disable vscode-fixture**, ask again, and compare the receipt count. For a denial test, re-enable it and use the ask policy below. |
| Native PTY | **Real host/PTY.** A child observed resize to 73 columns × 19 rows and UTF-8 input arrived intact. Real zsh command detection identified `false`, matched its command-finished event with exit 1, then reported shell exit 7. | Run the terminal conformance tests below. For the shell-integration check open a native zsh terminal, enter `false`, inspect its command status and then enter `exit 7`. This is the existing host terminal, not an ACP terminal emulator. |
| Files and denial | **Host protocol + real filesystem:** create, write, copy, move and delete. **Real OpenCode/ACP:** with the native ask rule, reject an edit to a fresh path; one denied request, turn cancelled, file absent. **Client grant-service tests** independently cover read-only/no-grant and reject paths. | Run resource tests below. For the live test put `{"permissions":[{"action":"*","resource":"*","effect":"ask"}]}` in the disposable OpenCode 2.4.6 config and verify it with `opencode api --standalone config.get`. Request a new scratch file via the write tool, reject, then run `test ! -e <path>`. Without an ask rule the CLI may allow the write; that is not a denial test. |
| Streaming, cancel and errors | **Real Electron/CLI:** streamed a response. **Real provider/CLI:** aborted after the first response part and received `chat/turnCancelled`. Scripted peers cover failure recovery and auth-required hints. | Run the ACP suite. For manual cancellation, stop a long streaming answer. For an auth check use a separate empty test account/home, not a logout from a working account. |
| Other Local harnesses | **Deterministic SDK replay**, not real-account smoke: the client-selected model reached the turn on Claude, Codex and Copilot. Native fork and independent side-chat replay passed on all three; Copilot also stopped and restarted an MCP server. The session-filter suite passed 51 tests in Electron. | Run the cross-provider replay and focused suites below. |

### Commands from the compiled checkout

```sh
pnpm run typecheck-client
pnpm run build-fast --client-only
# Optional: set OPENCODE_SMOKE_MODEL_A and OPENCODE_SMOKE_MODEL_B to distinct available IDs
# to verify the actual native model on both parent turns after a process restart.
node out/vs/platform/agentHost/test/node/acp/fixtures/openCodeForkSmoke.js
pnpm run test-node --runGlob '**/agentHost/test/node/{acp/*.test,claudeModelSelection.test,codex/codexModelSelection.test,codex/codexAppServerClient.test,codex/codexForkPlan.test}.js'
pnpm run test-node --runGlob '**/e2e/providers/{claude,codex,copilot}AgentHostE2E.integrationTest.js' --grep 'client-selected model is used for the turn|forked peer chat inherits source history|side chat receives bounded source context|plugin MCP server can be stopped and restarted'
pnpm run test-node --runGlob '**/agentHost/test/node/copilotAgent.test.js' --grep 'harness policy|harness governance|managed harness'
pnpm run test-node --runGlob '**/agentHost/test/node/{protocol/resourceOperations.integrationTest,agentHostTerminalManager.test}.js'
pnpm run test-node --runGlob '**/e2e/conformance/agentHostConformance.integrationTest.js' --grep 'terminal resizing reaches|terminal input preserves|exit (code|status)'
pnpm run test-node --runGlob '**/services/agentHost/test/common/agentHostResourceService.test.js' --grep 'grant|deny|denies'
```

### Boundaries

- Native text history is not a gateway copy. OpenCode keeps the complete backend record, including tools. The editor's cold replay is not a lossless renderer of every native tool event or rich tool result. An old host turn with no provable native boundary fails closed rather than forking the tip.
- Host-configured stdio and advertised HTTP/SSE transports are forwarded. Configurations needing OAuth, special cwd, env-file or sandbox translation are not forwarded. ACP does not report MCP lifecycle readiness or expose an MCP Apps channel. Disabling a server applies before the next turn; it does not undo an action already in progress.
- Native OpenCode permissions govern its own tools; an editor file grant is not an OpenCode sandbox. Neither ACP client filesystem calls nor ACP terminal callbacks are advertised. Native host resources and PTYs are verified separately.
- Only macOS/OpenCode 2.4.6 was checked live. Desktop here means a session in the same native store; a separate OpenCode Desktop UI was not driven. Other providers were not tested with live accounts. The unrelated non-recursive filesystem watcher test was pending on macOS.

### Keeping the fork current

The draft targets the personal fork (`origin` = StyleT/vscode); `upstream` is microsoft/vscode. Its original Microsoft base is `21e3ba66f971`. The author-preserving ACP port ends at `e6505c58ad57` and corresponds to contributor PR #340863 at `0fe47b6a9699`. Discovery and native OpenCode integration follow that port. The draft PR description records the last tested branch head and rehearsed upstream revision.

From the feature branch, inspect incoming work **without changing the checkout**:

```sh
git fetch origin main feature/local-opencode-phase2
git fetch upstream main
git ls-remote upstream refs/pull/340863/head
git diff --stat origin/main...HEAD
git cherry -v upstream/main HEAD
git merge-tree --write-tree --name-only HEAD upstream/main
```

A nonzero merge-tree exit indicates a conflict or error; a clean result is not a build or behavioral test. If the contributor head changes, fetch both patch series and compare them with `git range-diff` before carrying or dropping an equivalent patch. Check shared startup/registration, policy, session discovery/filtering and workbench fork actions first; keep native-store and protocol decisions inside the ACP provider. Preserve the Codex transport contract when resolving client changes.

If the personal base lags Microsoft main, merging upstream into the feature alone can expose unrelated upstream commits in the draft. Coordinate the base update independently, then integrate additively on the published branch rather than routinely rebasing and force-pushing. Review the three-dot delta against the actual PR base again. Run the compiled checks above on the integrated revision. In a clean checkout of the PR head, also check the entire diff (not just the last commit) and exercise the workbench callers:

```sh
git diff --check origin/main...HEAD
git diff --name-only -z --diff-filter=ACMRT origin/main...HEAD | xargs -0 node build/hygiene.ts
pnpm run valid-layers-check
./scripts/test.sh --run src/vs/sessions/contrib/providers/agentHost/test/browser/agentHostForkActions.test.ts --run src/vs/sessions/contrib/providers/agentHost/test/browser/agentsWindowRegistrations.test.ts --run src/vs/workbench/contrib/sessions/test/browser/views/sessionsListFilters.test.ts --run src/vs/workbench/contrib/chat/test/browser/actions/chatForkActions.test.ts
```

Repeat the isolated two-model switch and selected-A-after-B restart checks after changes to those contracts.
