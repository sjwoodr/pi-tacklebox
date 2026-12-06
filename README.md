# pi-tacklebox

A box of extensions for [pi](https://pi.dev), mostly for running local models on Ollama. The
parts aren't related; each one fixes one thing and can be switched off on its own.

| Extension | What it does | Default |
|---|---|---|
| think-budget | Caps thinking tokens on servers that have no thinking budget (Ollama): stops the reasoning at the cap and asks for the answer, with the reasoning so far as notes. [docs/think-budget.md](docs/think-budget.md) | on for Gemma on Ollama (`gemma*`), or the models in your rules |
| turn-timer | How long each turn took, in the status bar: `⏱ 45.6s · first 0.7s · read 10k @ 310/s · wrote 375 @ 60/s · 13k cached · 3 reqs` (prompt reading and writing timed apart, per request) | on |
| outline-reads | A whole-file read of a large file returns its first 80 lines and an outline of definitions with line numbers, so a slow machine doesn't spend a minute reading 100 KB; reads with `offset`/`limit` are untouched | off |
| search | `web_search` and `web_fetch` tools, through a SearXNG instance or Ollama's web search, with prompt guidance that includes today's date | off |
| nudge | When a run is about to end on a reply that can't be what the model meant (a tool call written out as text, an empty reply, or "let me update `x.ts`:" with no call), sends one short message saying what went wrong and asks for one more request; at most `maxPerPrompt` per prompt | on |
| edit-assist | Keeps a small model using `edit` instead of rewriting whole files. A failed edit whose `oldText` isn't in the file gets the closest stretch of the file as it is now and the lines that differ (usually text copied from an earlier version), and a note when its `newText` is already there; an edit that changed nothing is told why (the same text in `oldText` and `newText`, or the change already made). An `edit` or `write` rejected for missing arguments gets the exact call shape. A `write` that would keep under half of an existing file is refused once, saying what it would lose; the same write sent again goes through | on |
| repeat-guard | Breaks a loop of the same tool call. The 3rd identical call in a row (same arguments, same output as the last ones) gets a note that running it again will only show the same thing and asks for a different next step; after 5, the same call is refused without running until the model makes a different one. A call whose output changes (a log that grows, tests after an edit) never counts | on |
| verify-done | When a run that edited files is about to end, runs the project's tests; if they fail, sends the model the end of the output and one more request, up to `maxRounds`. Tests are also run before the first edit, and a suite that already failed isn't blamed on the change | on |
| jobs | `job_start`, `job_status` and `job_kill` tools: a long command (watching a deploy or CI run, a build, a dev server) runs in the background, and its exit code and last lines reach the model as a message when it ends, starting a turn if pi is idle. A bash call that would block for minutes (`gh run watch`, `kubectl rollout status`, `tail -f`, a shell polling loop, a long `sleep`) is refused with a pointer to `job_start` and a one-shot way to check the same thing | on |
| bang | `!command` gets an answer straight away: the model reads the output and responds, with no need to send another message. `!!command` stays private | on |
| session-search | `session_search` tool and `/recall <regex>` command: search past pi sessions for what you said and the commands that ran, newest first. Tool output, thinking, replies and `!!` commands are never searched or shown. Refuses to run on a model that isn't local (cloud models behind local Ollama count as remote), unless `allowNonLocal` is set | on |
| loop | `/loop <task>`: one model implements, another reviews a throwaway copy, the first fixes, until the review passes, with turn and time limits on every step and the project's tests run between steps. Other workflows (parallel steps, own workspaces, checks, repeats) can be named in tacklebox.json, or drafted for one run with `/flow <what you want>` and approved before they run. [docs/loop.md](docs/loop.md) | on (`/loop` needs its two models named) |
| sandbox | Runs every bash command inside Anthropic's sandbox-runtime (`srt`): writes only where allowed, network only to allowed hosts, denied folders hidden, variables named like secrets removed. read/write/edit/grep/find/ls are checked against the same rules, and `job_start`, verify-done and the loop's gates run through it too. pi, its model calls and your `!` commands stay outside. [docs/sandbox.md](docs/sandbox.md) | off (needs `srt`) |
| slot | Pins each request to one of Ollama's parallel slots (`id_slot`), so a session keeps the slot that holds its cache. Without it Ollama can move a session to another slot, and on Gemma 4 or Qwen4 every move re-reads the whole prompt. The footer shows the slot; `/slot N` moves this session (two sessions, two slots), `/slot off` stops pinning, `/slot reset` goes back to the configured one. Local models only, never `*-cloud` | off (needs an Ollama that forwards `id_slot`) |

## Install

From npm, for released versions:

```bash
pi install npm:pi-tacklebox
```

Or from GitHub, to follow `main` between releases:

```bash
pi install git:https://github.com/sjwoodr/pi-tacklebox
```

If you used the standalone `pi-think-budget` before, remove
`git:https://github.com/sjwoodr/pi-think-budget` from `~/.pi/agent/settings.json`, or the budget
loads twice. Its configuration (`~/.pi/agent/think-budget.json`) is still read.
Likewise remove any loose copies of these extensions from `~/.pi/agent/extensions/` (a second
`web_search` tool stops pi from starting).

## Configure

`~/.pi/agent/tacklebox.json` (or `$PI_CODING_AGENT_DIR/tacklebox.json`); every setting is optional,
and no file means the defaults below. A misspelt setting is an error at startup, not ignored.

```json
{
  "turnTimer": { "enabled": true },
  "outlineReads": { "enabled": false, "maxChars": 20000 },
  "search": {
    "backend": "off",
    "searxngUrl": "http://127.0.0.1:8888",
    "ollamaUrl": "http://127.0.0.1:11434"
  },
  "nudge": { "enabled": true, "maxPerPrompt": 2 },
  "editAssist": {
    "enabled": true,
    "closestMatch": true,
    "argumentHints": true,
    "writeGuard": true,
    "writeGuardMinKept": 0.5
  },
  "repeatGuard": { "enabled": true, "noteAt": 3, "blockAt": 5 },
  "verifyDone": { "enabled": true, "command": "", "maxRounds": 2, "timeoutSeconds": 120 },
  "jobs": { "enabled": true, "blockLong": true, "waitSeconds": 900 },
  "bang": { "enabled": true },
  "sessionSearch": { "enabled": true, "allowNonLocal": false },
  "sandbox": { "enabled": false, "srt": "srt", "settings": "srt-settings.json" },
  "slot": { "enabled": false, "id": 2, "providers": ["ollama"] },
  "loop": { "enabled": true }
}
```

- `search.backend`: `"off"`, `"searxng"` (needs a SearXNG with the JSON format enabled; pages are
  fetched from your machine, never from local or private addresses) or `"ollama"` (Ollama's web
  search through your local Ollama; needs `ollama signin`, and queries and fetched URLs go to
  ollama.com).
- `outlineReads.maxChars`: a whole-file read returning more text than this gets the outline.
- `editAssist`: `closestMatch`, `argumentHints` and `writeGuard` switch its three parts. The guard
  refuses a `write` over an existing file of 20 or more non-blank lines when the new content keeps
  less than `writeGuardMinKept` (a share, default `0.5`) of them, then lets the identical write
  through if it is sent again, so a deliberate rewrite costs one extra call. A `write` it lets through
  that changed only a few lines of a whole file gets a note that `edit` sends less.
- `repeatGuard`: `noteAt` is the identical call in a row whose result gets the note (2 or more), and
  every identical result after it gets it too; once `blockAt` identical results have come back, the
  same call is refused until a different one is made (`0` never refuses). Identical means the same
  tool, the same arguments and the same output, so polling something that changes is never caught.
- `verifyDone`: on by default, so it **runs the project's tests on its own** after any edit. In a repo
  whose tests are slow or touch real services (a database, an API, a deploy), turn it off or set a
  safe `command`.
- `verifyDone.command`: the test command; empty means detect it (`npm`/`pnpm`/`yarn test` from
  `package.json`, `cargo test`, `go test ./...`, pytest, or a Makefile's `test` target). A run
  is killed after `timeoutSeconds`. It can't catch a change that passes the tests but isn't what
  was asked.
- `jobs`: output goes to a log file under the system temp dir; jobs still running are killed when
  pi exits. `blockLong: false` lets blocking bash calls through. In print mode (`pi -p`), a run
  that would end with a job still running waits up to `waitSeconds` for it, then carries on with
  the result, so it isn't lost when pi exits.
- `bang`: every `!` becomes a model call, so use `!!` for commands that don't need an answer, or set
  `enabled` to `false` to get pi's own behavior back. A `!` run while the model is busy waits for your
  next message, as it does without this.

- `sandbox`: needs `srt` (`npm install -g @anthropic-ai/sandbox-runtime`) and, on Linux, bubblewrap,
  socat and ripgrep. `settings` is srt's own settings file, in pi's agent directory unless absolute.
  When it is on but unusable, commands and file tools are refused. See [docs/sandbox.md](docs/sandbox.md).
- `slot`: `id` is the slot requests go to, 0 to `OLLAMA_NUM_PARALLEL`-1; `providers` are the
  pi providers whose local models are pinned. Ollama must forward `id_slot` to llama-server: stock
  Ollama drops it ([ollama#20227](https://github.com/ollama/ollama/issues/20227)), so this needs a
  build that has it. A slot Ollama doesn't have fails the request, so keep `id` and `/slot N` below
  `OLLAMA_NUM_PARALLEL`. Another client on the same model (an app with its own slots) should pin its
  requests too, to slots other than pi's, or it can still land on pi's slot.
- `loop`: `/flow` works as is, since each workflow names its models. `/loop` (the built-in review loop) also
  needs `loop.implementer.model` and `loop.reviewer.model`; limits, rounds, checks and time all have
  defaults. `enabled: false` removes both commands. See [docs/loop.md](docs/loop.md).

think-budget's rules go in a `thinkBudget` section of the same file, or, without one, in the older
`think-budget.json`: see [docs/think-budget.md](docs/think-budget.md).

To leave an extension out entirely, filter it in pi's settings:

```json
{ "source": "git:https://github.com/sjwoodr/pi-tacklebox", "extensions": ["!src/think-budget/**"] }
```

## Development

```bash
npm install
npm test        # node --test
npm run check   # tsc
```

## Release

Releases are published to npm by hand. Pick the version by [semver](https://semver.org) from
what changed since the last tag (`git log --oneline $(git describe --tags --abbrev=0)..`):

- **major**: a change that breaks someone's setup, such as a `tacklebox.json` key renamed or
  removed, or a tool or command renamed
- **minor**: a new extension, option, tool or command
- **patch**: fixes and docs

Then, from a clean, up-to-date `main`:

```bash
git pull --ff-only
npm test && npm run check
npm version minor -m "chore(release): %s"   # or patch / major: bumps package.json and the lockfile, commits, tags vX.Y.Z
npm publish                                 # opens the browser: approve with your passkey
npm view pi-tacklebox version --prefer-online   # the new version; the registry can lag a minute or two
git push origin main --follow-tags
```

Nothing reaches GitHub until the last line. If `npm publish` fails, fix the cause and run it
again: the version commit and tag stay valid. The package page on npmjs.com can show the old
version for a while after the registry has the new one.

## See also

- [pi-pane](https://github.com/sjwoodr/pi-pane): a Claude Code skill that runs pi in a named tmux
  session, so you and Claude share one pi session. You attach and type as usual; Claude sends prompts
  and reads the replies. It reads turn-timer's footer to tell when a turn is done.

## License

MIT
