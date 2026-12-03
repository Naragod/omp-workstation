# OMP Workstation

Account switching, a usage-aware status line, a reply gate, and one-step setup for OMP.

## Install

Clone the repo and link it into OMP:

```sh
git clone https://github.com/Naragod/omp-workstation.git
omp plugin link /path/to/omp-workstation
```

Restart OMP. The first session asks to apply the packaged settings and skills. It writes `config.yml`, `account-switcher.json`, `reply-gate.json`, and `mcp.json` into `~/.omp/agent`. It copies the kit's skills and your Claude Code skills from `~/.claude/skills` into `~/.omp/agent/skills`. It backs up each file first. Restart OMP after it applies them.

Run `/workstation-setup` in OMP to apply the packaged settings.

## What it adds

- `/account` adds, edits, deletes, and switches accounts. `/account add litellm` adds LiteLLM with its first available model. `/account add litellm LiteLLM litellm/claude-opus-5-5` sets the model. It shows credits, plan usage, reset times, and login state.
- The status line shows the model, total account credit left, session spend, and account. All windows read one shared OpenRouter credits cache. It refreshes every 30 seconds and after each turn. Run `/account` to refresh it at once.
- A spent Claude plan opens a prompt to wait, switch account, or use OpenRouter. The prompt runs outside OMP's 30 second handler cap.
- The reply gate checks replies against `RULES.md` on every account. `/reply-gate` opens a menu for on/off, grade, language, and strictness. The same settings take arguments: `/reply-gate grade 1-16`, `/reply-gate language Spanish`, `/reply-gate strictness strict|standard|relaxed`.
- `config.yml` uses fullscreen screen mode, so terminal `Cmd+K` cannot desync the inline transcript.

## Move your setup

Run `/workstation-export` on the old Mac. It saves the four settings files into `templates/`. It copies your OMP skills, Claude skills, and managed skills into `skills/`. It writes `~/Desktop/omp-workstation-<version>.tgz`.

Add `--with-logins` for a separate `~/Desktop/omp-workstation-logins.json`. Keep that file secret. Delete it after import.

Publish from the package folder, then install it on the new Mac:

```sh
cd /path/to/omp-workstation
npm publish --access public
omp plugin install omp-workstation
```

`npm publish` runs the tests and the privacy check first.

For a local move, copy the package folder to the new Mac, then run:

```sh
omp plugin install /path/to/omp-workstation
```

Keep that folder in place. OMP links to it.

Restart OMP and accept the settings prompt. Then run `omp auth import ~/Desktop/omp-workstation-logins.json`, or log in again:

```sh
omp login anthropic
omp login openrouter
```

## Privacy

This package ships with no account bindings or personal paths. `/workstation-export` can copy your own settings and skills into the package. Review `templates/` and `skills/` before you publish.

## Develop

```sh
bun test tests
node scripts/check-privacy.mjs
```

## License

MIT
