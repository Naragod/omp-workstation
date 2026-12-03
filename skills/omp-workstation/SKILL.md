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

Restart OMP. The first session asks to apply the packaged settings. It writes `config.yml`, `account-switcher.json`, `reply-gate.json`, and `mcp.json` into `~/.omp/agent`. It backs up each file first. Restart OMP after it applies them.

For a local checkout:

```sh
omp plugin link /path/to/omp-workstation
```

Run `/workstation-setup` in OMP to apply the packaged settings.

## Move to another workstation

On the old Mac, run `/workstation-export`. It saves the four settings files into `templates/`. It copies managed skills into `skills/`. It writes `~/Desktop/omp-workstation-<version>.tgz`.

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

The public package ships with no account bindings. `/workstation-export` can copy your own settings and managed skills into the package. Review `templates/` and `skills/` before you publish.

## What it sets

- `/account` switches OpenRouter, Personal, and Work. It shows credits, plan usage, reset times, and login state.
- The status line shows the model, total account credit left, session spend, and account. All windows read one shared OpenRouter credits cache for the amount left.
- A spent Claude plan opens a prompt to wait, switch account, or use OpenRouter. The prompt runs outside OMP's 30 second handler cap.
- The reply gate checks replies against `RULES.md`.
- `config.yml` uses the fullscreen screen mode, so terminal `Cmd+K` cannot desync the inline transcript.

## Files

- `account-switcher.ts`: `/account`, the limit prompt, and session account holds.
- `footer.ts`: the status line text.
- `openrouter-credits.ts`: the shared credits cache.
- `account-usage.ts` and `claude-usage.ts`: usage reads shared by `/account`, the prompt, and the footer.
- `reply-gate.ts`, `reply_rules.py`, `RULES.md`: the reply gate.
- `setup.ts`: `/workstation-setup`, `/workstation-export`, and the first-run settings prompt.
- `templates/`: the settings each workstation receives.
- `skills/`: the skills each workstation receives.
