# CLI reference (`ai-thing`)

The `ai-thing` command runs and manages AI Thing servers, background services, remote access, threads, workflows, and diagnostics. Run `ai-thing --help` or `ai-thing <command> --help` for full flags.

See [Install AI Thing](./install.md#command-line) for setup.

## Running and connecting

| Command                              | Description                                                                                                                 |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| `ai-thing [path]` / `ai-thing start` | Start a foreground server and open the web app (optionally in a project directory).                                         |
| `ai-thing serve`                     | Start the server without opening a browser (`--lan`, `--tailscale-serve`, `--host`, `--port`, `--base-dir`).                |
| `ai-thing app [path]`                | Open a directory as a project/thread in the running desktop app.                                                            |
| `ai-thing up`                        | Interactive setup for remote access (Relay and/or LAN) plus background service (`--connect`, `--lan`, `--no-lan`, `--yes`). |
| `ai-thing connect`                   | Manage Relay (`ai-thing connect`, `--for <email>`, `request`, `status`, `login`, `logout`, `link`, `unlink`).               |
| `ai-thing status`                    | Show how other devices can reach this host (`--json`).                                                                      |
| `ai-thing pair`                      | Generate a one-time pairing URL / QR code (`--tailscale`, `--scope <scope>`).                                               |

## Background service and updates

| Command                     | Description                                                                                                                                         |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ai-thing service`          | Manage the background service (`install`, `status`, `restart`, `uninstall`, `protect [--undo]`). See [Background service](./background-service.md). |
| `ai-thing update [version]` | Update `ai-thing` and the service (`--channel nightly`, `--allow-downgrade`, `--yes`).                                                              |
| `ai-thing install`          | Install this version as the `ai-thing` command. To install the background service, run `ai-thing service install`.                                  |
| `ai-thing uninstall`        | Remove the launcher, background service, and downloaded versions (keeps `~/.ai-thing/userdata` and `service.env`).                                  |

## Threads, projects, and workflows

| Command             | Description                                                                                                                                                                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ai-thing thread`   | Script threads on the host (`start`, `send`, `show`, `configure`, `settle`, `unsettle`, `list`; supports `--wait`, `--json`, `--worktree`, `--provider`, `--model`, `--option`). See [Host scripts](./outside-agents.md#host-scripts-t3-thread). |
| `ai-thing project`  | Manage projects on the host (e.g. `ai-thing project add <path> --track <folder>`).                                                                                                                                                               |
| `ai-thing workflow` | Start and steer durable workflows (`start`, `list`, `show`, `resume`, `cancel`, `questions`, `signal`, `withdraw`, `hooks`, `store`). See [Workflows](./workflows.md).                                                                           |

## Environments, auth, themes, and policy

| Command                | Description                                                                                                                                                                                 |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ai-thing environment` | Name this environment on every device (`ai-thing environment name "Big Box"`, `--reset`), or link peer environments (`link <addr> --pairing-code <code> --access <mode>`, `--from <file>`). |
| `ai-thing auth`        | Manage pairing codes, sessions, and Relay device approvals (`pairing create`, `session list/revoke/issue`, `connect-device list/approve/revoke`).                                           |
| `ai-thing theme`       | Manage server-published themes (`set <id>`, `clear`, `show`). See [Appearance](./appearance.md#environment-themes).                                                                         |
| `ai-thing policy`      | Validate, inspect, sign, and generate MDM/GPO templates for [managed policies](./managed-policy.md) (`check`, `show`, `settings`, `templates`, `sign`).                                     |

## Diagnostics and maintenance

| Command                  | Description                                                                                                |
| ------------------------ | ---------------------------------------------------------------------------------------------------------- |
| `ai-thing doctor`        | Inspect database size and reclaim disk space (`--dry-run`, `--fix`); names a settings file it cannot read. |
| `ai-thing browser setup` | One-time Linux host setup (AppArmor sandbox profile, libraries, fonts) for the headless preview browser.   |
| `ai-thing browser open`  | Open a URL in the thread's built-in browser or the default browser; Linux terminals use it as `BROWSER`.   |
| `ai-thing trace summary` | Summarize local server trace latency and errors (`--since 30m`, `--limit 50`).                             |
| `ai-thing feedback`      | Send or inspect agent feedback reports (`list [--json]`, `--kind`, `--subject`, `--expected`, `--actual`). |
