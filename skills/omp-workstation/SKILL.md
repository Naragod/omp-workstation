---
name: omp-workstation
description: Install, export, and move an OMP workstation setup: account switching, usage status line, reply gate, and settings.
---

# OMP Workstation

This package holds the whole OMP setup. Code, settings, and skills live in the package. A change to the setup belongs here, so the next package carries it to the next workstation.

## Install

```sh
omp plugin install omp-workstation
```

Restart OMP. The first session asks to apply the packaged settings and skills. It writes `config.yml`, `account-switcher.json`, `reply-gate.json`, and `mcp.json` into `~/.omp/agent`. It copies the kit's skills and your Claude Code skills from `~/.claude/skills` into `~/.omp/agent/skills`. It backs up each file first. Restart OMP after it applies them.

For a local checkout:

```sh
omp plugin link /path/to/omp-workstation
```

Run `/workstation-setup` in OMP to apply the packaged settings.

## Move to another workstation

On the old Mac, run `/workstation-export`. It saves the four settings files into `templates/`. It copies your OMP skills, Claude skills, and managed skills into `skills/`. It writes `~/Desktop/omp-workstation-<version>.tgz`.

Add `--with-logins` for a separate `~/Desktop/omp-workstation-logins.json`. Keep that file secret. Delete it after import.

To move through npm, publish from the package folder, then install it on the new Mac:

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

The saved account bindings match by email and org.

The public package ships with no account bindings. `/workstation-export` can copy your own settings and skills into the package. Review `templates/` and `skills/` before you publish.

## What it sets

- `/account` adds, edits, deletes, and switches accounts. `/account add litellm` adds LiteLLM with its first available model. It shows credits, plan usage, reset times, and login state.
- The status line shows the model, total account credit left, session spend, and account. All windows read one shared OpenRouter credits cache. It refreshes every 30 seconds and after each turn. Run `/account` to refresh it at once.
- A spent Claude plan opens a prompt to wait, switch account, or use OpenRouter. The prompt runs outside OMP's 30 second handler cap.
- The reply gate checks replies against `RULES.md` on every account. `/reply-gate` opens a menu for on/off, grade, language, and strictness. `/reply-gate grade` sets the reading ceiling. `/reply-gate language` sets the reply language. `/reply-gate strictness` sets how much blocks.
- `config.yml` uses the fullscreen screen mode, so terminal `Cmd+K` cannot desync the inline transcript.

## Files

- `accounts.ts`: the shared account list, read and written by `/account`, the footer, and the reply gate.
- `account-switcher.ts`: `/account`, the limit prompt, and session account holds.
- `footer.ts`: the status line text.
- `openrouter-credits.ts`: the shared credits cache.
- `account-usage.ts` and `claude-usage.ts`: usage reads shared by `/account`, the prompt, and the footer.
- `reply-gate.ts`, `reply_rules.py`, `RULES.md`: the reply gate.
- `setup.ts`: `/workstation-setup`, `/workstation-export`, the first-run settings prompt, and skill import.
- `templates/`: the settings each workstation receives.
- `skills/`: the skills each workstation receives.
