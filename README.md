# Ephemeral Build Kit (ebk)

CI-style disposable VM testing for **Windows** and **Linux** via docker-compose.
Spin up a fresh OS, run your tests inside it, capture screenshots + a screen
recording, collect logs, then tear everything down — like a GitHub Actions
runner that disappears after the job.

- **Windows** images: [`dockurr/windows`](https://github.com/dockur/windows)
- **Linux** images: [`qemux/qemu`](https://github.com/qemux/qemu)
- Screen capture: Playwright driving the built-in noVNC web viewer on port `8006`

## Requirements

- Node.js ≥ 18
- Docker (or Podman) on a Linux host with KVM support
- `/dev/kvm` and `/dev/net/tun` available (check with `ebk probe`)
- Playwright Chromium for screen capture: `npx playwright install chromium`

## Install

```bash
npm install
npx playwright install chromium
```

## Quick start

```bash
# Check the environment
node src/index.js probe

# List supported operating systems
node src/index.js list

# Only generate the compose file (no VM, no network)
node src/index.js generate --os win10 --run-id demo \
  --test-dir ./tests --package-dir ./packages --debug

# Full CI-style run
node src/index.js run --os ubuntu --run-id build \
  --ram 6G --cpu 4 --disk 128G \
  --test-dir ./tests \
  --screenshot-every 30 --web-port 8066 --keep
```

## Image reuse (default: reuse before downloading)

Runs are disposable, but the install media and a prepared disk do not have to
be. `ebk` automatically reuses local images before touching the network:

1. **Golden disk** — a prepared storage dir (`data.img` + `windows.boot`, or a
   Linux `<selector>/data.img`). It is cloned with `cp --reflink=auto
   --sparse=always`, so the guest boots the already-installed OS.
2. **Install ISO** — mounted at `/custom.iso` (Windows) or `/boot.iso` (Linux),
   so dockur/qemu never re-downloads it.
3. **Container image** — if `docker image inspect <image>` succeeds, compose
   starts with `--pull never`; only a missing image is pulled.

Search order: explicit `--golden/--iso/--image` → `~/.cache/ebk/images/<key>`
→ `$EBK_IMAGE_DIRS` → `--search <dir>` → `<workdir>/storage` →
`<repo>/storage`.

```bash
# 1) discover reusable images (golden first)
node src/index.js images list --search /srv/ebk --search ./storage

# 2) see what a run would reuse (no VM started)
node src/index.js images plan --os win10
node src/index.js images plan --os win10 --disk 128G --image storage/win10-golden

# 3) run with an explicit image, or let the defaults auto-pick one
node src/index.js run --os win10 --image storage/win10-golden --test-dir ./tests
node src/index.js run --os win10 --iso /srv/ebk/dshnt-m0/storage/custom.iso --test-dir ./tests

# 4) first full install: save the disk once for instant future starts
node src/index.js run --os win10 --fresh --save-image --test-dir ./tests
```

Image-reuse options (on `generate`, `run` and `images plan`):

| Option | Meaning |
|---|---|
| `--image <path>` | Golden storage dir or ISO file/dir. |
| `--golden <dir>` | Reuse a prepared storage dir (`data.img` + `windows.boot`). |
| `--iso <file>` | Reuse an install ISO instead of downloading it. |
| `--search <dir>` | Extra dir to scan for images (repeatable). |
| `--fresh` | Ignore all cached/reusable images. |
| `--save-image` | After the run, save the disk as a reusable golden image. |
| `--cache-dir <dir>` | Image cache dir (default `~/.cache/ebk/images`). |
| `--refresh-images` | Force pulling the container image. |

Environment: `EBK_IMAGE_CACHE` (cache dir), `EBK_IMAGE_DIRS` (extra scan dirs,
`:`/`,` separated). Explicit `--version-url`/`--boot-url` or Windows
`--language`/`--username`/`--password` disables automatic reuse so the
requested install options are honoured.

## Commands

| Command | Description |
|---|---|
| `list` | Print the table of supported OS ids and images. |
| `probe` | Verify Docker daemon, `/dev/kvm` and `/dev/net/tun`. |
| `images list` | Scan dirs for golden disks and install ISOs. |
| `images plan` | Show which image a run would reuse (no VM started). |
| `generate` | Generate `compose/<os>-<runId>/docker-compose.yml` only. |
| `run` | Generate → up → wait → test → capture → collect → cleanup. |
| `browser up` | Start a disposable Selenium Chrome container and stay running. |
| `browser run` | Start → wait WebDriver/noVNC → capture → cleanup. |
| `browser status` | Show whether a browser container is running. |
| `browser down` | Stop and remove the browser container. |

## Browser container (`ebk browser`)

Spin up **one** Selenium Standalone Chrome container (Chrome + WebDriver + XFCE
desktop + VNC + noVNC) instead of a full VM, for when the AI / task only needs
browser operations (web tests, scraping, UI acceptance). The build context ships
inside this repo (`./browser/Dockerfile`), so it does **not** depend on any
external project. It is built once under a stable tag
(`ebk-browser:<dockerfile-hash>`) and reused on later runs; a local container
image is never pulled again (`--pull never`).

```bash
# Start a browser container and keep it running
node src/index.js browser up
# -> browser: browser-<runId>
#    selenium: http://127.0.0.1:4444/wd/hub
#    noVNC:    http://127.0.0.1:7900
#    vnc:      127.0.0.1:5900  (password: secret)

# Drive it from Selenium (host)
curl http://127.0.0.1:4444/wd/hub/status   # -> {"value":{"ready":true,...}}

# Visual / manual access via the browser: http://127.0.0.1:7900

# Stop it when done
node src/index.js browser down

# Full pipeline: up -> wait -> capture screenshots/video -> cleanup
node src/index.js browser run --duration 60 --screenshot-every 10
```

### `ebk browser` options

```
--build-dir <dir>       Build context dir (default <repo>/browser)
--browser-image <tag>   Use a prebuilt image (skip build)
--selenium-port <port>  Host port for WebDriver (default 4444)
--vnc-port <port>       Host port for VNC (default 5900)
--no-vnc-port <port>    Host port for noVNC (default 7900)
--shm-size <size>       Shared memory size (default 2gb)
--vnc-password <pass>   VNC password (default secret)
--keep                  Keep the container / compose / state after stopping
```

`browser run` adds: `--duration <sec>`, `--test-dir <dir>` (wait for a
`RESULT_<runId>.*` marker), `--screenshot-every <sec>`, `--no-video`,
`--test-timeout <min>`. Artifacts (screenshots + video + container logs) are
written under `artifacts/browser-<runId>/`.

## Common options

```
--ram <size>            RAM (default 4G)
--cpu <n>               CPU cores (default 2)
--disk <size>           Disk size (default 64G)
--test-dir <dir>        Host dir mounted as the shared/test folder
--package-dir <dir>     Host dir mounted as package/oem folder
--oem-dir <dir>         Host dir mounted to /oem (Windows install.bat)
--web-port <port>       Host port for the 8006 viewer (default 8006)
--vnc-port <port>       Host port for the native 5900 VNC server (default 5900)
--ssh-port <port>       Guest SSH port (Linux)
--rdp-port <port>       Guest RDP port (Windows)
--username/--password   Windows credentials
--language <lang>       Windows display language
--version-url <url>     Custom Windows ISO/version
--boot-url <url>        Custom Linux image
--image <path>          Reuse a golden storage dir or ISO
--golden <dir>          Reuse a prepared storage dir (data.img + windows.boot)
--iso <file>            Reuse an install ISO (no download)
--search <dir>          Extra dir to scan for reusable images (repeatable)
--fresh                 Ignore cached/reusable images
--save-image            Save the disk as a golden image after the run
--cache-dir <dir>       Image cache dir (default ~/.cache/ebk/images)
--refresh-images        Force pulling the container image
--debug                 Enable DEBUG/TRACE in the guest
```

`run` adds: `--screenshot-every <sec>`, `--no-video`, `--test-timeout <min>`,
`--wait-timeout <min>`, `--boot-settle <sec>`, `--keep`.

## Port mapping & auto-shift

Every host port `ebk` publishes (VM `web`/`vnc`/`rdp`/`ssh` and browser
`selenium`/`vnc`/`noVnc`) is resolved before the service starts. If the
requested port is already in use on the host, `ebk` automatically **shifts
("后延") it to the next free port** (e.g. `8006` → `8007`) instead of failing.

The resolved mapping is printed before startup and is the one actually used for
`wait`, `capture` and the persisted browser state, so later pipeline stages
always connect to the correct (possibly shifted) port.

```
# e.g. port 8006 is occupied
$ ebk generate --os ubuntu --run-id demo --web-port 8006
Ports shifted (occupied): web 8006 -> 8007
Ports: web=8007 vnc=5900
Generated: .../compose/ubuntu-demo/docker-compose.yml
```

Within a single run, the logical ports are also guaranteed not to collide with
each other. `generate` reports the mapping up front; `run` and `browser up`
resolve it atomically at start time.

## Supported operating systems

**Windows** (`VERSION`):

| id | VERSION | OS |
|---|---|---|
| `win7` | `7u` | Windows 7 Ultimate |
| `win10` | `10` | Windows 10 Pro |
| `win11` | `11` | Windows 11 Pro |
| `win8` | `8e` | Windows 8.1 Enterprise |
| `winxp` | `xp` | Windows XP Professional |
| `win2019` / `win2022` / `win2025` | `2019`/`2022`/`2025` | Windows Server |
| `tiny10` / `tiny11` | `tiny10`/`tiny11` | Tiny |

**Linux** (`BOOT`): `ubuntu`, `ubuntus`, `arch`, `debian`, `fedora`, `centos`,
`kali`, `alpine`, `mint`, `manjaro`, `rocky`, `kubuntu`, `xubuntu`, and more.

Run `node src/index.js list` for the complete table.

## How a run works

1. **Generate** a `docker-compose.yml` with the selected OS and resource settings.
2. **Up** — `docker compose up -d`.
3. **Wait** for the VM to become ready by polling the container logs for a ready
   marker and/or the web viewer port (see wait tuning below).
4. **Test** — your scripts run inside the guest and write a `RESULT_<runId>.*`
   marker (+ logs) back to the shared folder. On Linux this is `/shared`; on
   Windows it is the dockur Samba share, exposed at the **UNC `\\host.lan\Data`**
   and mapped to drive `Z:`. Note the share name is `Data` (not `Shared`); see
   the recipe below for why the SMB channel is not always usable. The kit polls
   for that marker.
5. **Capture** — Playwright opens the web viewer, takes periodic PNGs and records
   a video (`.webm`) to `artifacts/<os>-<runId>/`.
6. **Collect** — container logs and guest result/log files are copied into the
   artifact folder.
7. **Cleanup** — `docker compose down -v` and remove the compose + storage
   dirs (GitHub-Actions style). Use `--keep` to retain them for debugging.

### Wait tuning

Readiness is detected when the container is running, the viewer port accepts
connections, **and** a ready marker matches the logs (or an optional probe
passes, or a `--boot-settle` window elapses). Default markers include install
finished / OS ready phrases. For custom guests you can add a probe later; the
kit proceeds once the viewer is reachable, so a missed marker just means it
moves to the test step earlier/later.

### Writing test results

Create a `RESULT_<runId>.log` or `RESULT_<runId>.json` file in the shared folder
(the folder you pass as `--test-dir`). On Windows the guest should write it to
`\\host.lan\Data` (the Samba share mapped to `Z:`). The kit treats the run as
**success** when the content matches `pass|success|ok|0`; otherwise it is a
failure. Any `.log`, `.json` or `.txt` files in the shared folder are collected
as artifacts.

## Artifacts

```
artifacts/<os>-<runId>/
├── screenshots/shot-0000.png ...
├── final.png
├── page@<hash>.webm        # session recording
├── container.log           # docker logs
├── RESULT_<runId>.log      # your guest result marker
└── <other guest logs>
```

Disabled by default: change `--no-video` / `--screenshot-every`. Cleanup removes
the container, the generated compose and the VM storage unless `--keep` is set.

## Custom images

Use `--version-url <iso-url>` (Windows) or `--boot-url <image-url>` (Linux) to
bootstrap an image not in the catalog.

## Full Windows in-guest toolchain build (recipe)

The web viewer / SMB channel is enough for basic capture, but to run a **full
Windows build** (e.g. MSYS2 + wxWidgets + Go, like a CI `windows-2022` job) you
need the toolchain installed *inside* the guest. The SMB channel is also a poor
carrier for a build: dockur exposes the shared folder as the Samba share `Data`
(UNC `\\host.lan\Data`, mapped to `Z:`), but under user-mode networking Samba
binds only to loopback and skips discovery, so the guest often cannot reach it
at all (and non-writable mounts are exported read-only). This
environment-validated recipe works even when the guest cannot reach the SMB
`host.lan` share and large downloads stall:

1. **Inject onto the disk instead of `/oem`.** `dockur/windows` caches the
   install media per ISO, so changes to `/oem` are ignored. Mount the guest disk
   `data.img` read-write with ntfs-3g and write your scripts + repo directly
   (e.g. into `C:\OEM`).
2. **Make it reusable.** Put a `.cmd` in
   `C:\Users\<user>\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup`
   (or register `schtasks /sc onlogon`) so the build auto-runs at logon. A
   properly prepared `data.img` becomes a golden image → no reinstall per run.
3. **Deliver the toolchain without guest network.** If guest downloads stall,
   download/extract on the host and copy the resulting tree onto the disk
   (MSYS2 base + Go). MSYS2 packages (gcc/cmake/ninja/wxWidgets/freexl) can then
   be pulled by `pacman` inside the guest.
4. **Watch the git worktree:** NTFS does not store the exec bit and re-writes
   line endings, so set `git config core.autocrlf false` and
   `git config core.filemode false`, then re-checkout before the release gate.
5. **Retrieve outputs without SMB.** Have the guest write results to the disk
   and then perform a graceful `shutdown /s`; when the container exits, mount
   `data.img` read-only with ntfs-3g to copy out the artifacts.

## Agent skills

For LLM agents that want to drive `ebk`, the CLI is exposed as a set of
structured tool-calling (function-calling) definitions in
[`skills/ebk.skills.json`](skills/ebk.skills.json). Each entry has the standard
`name` / `description` / `parameters` (JSON Schema) shape covering `list`,
`probe`, `generate`, `run` and the `browser` subcommands — see
[`skills/README.md`](skills/README.md).

### Skill package (Anthropic Skill)

You can also package `ebk` as a self-contained Anthropic Skill
(`SKILL.md`-based)
[`skills/ebk/`](skills/ebk/) bundle that ships the runnable CLI (`src/` plus
`browser/` and `package*.json`) and the schemas, but **not** `node_modules`:

```bash
tools/package-skill.sh --project . -o ebk.skill.zip   # self-contained zip
tools/package-skill.sh --check skills/ebk             # validate only
```

After installing the zip, run `npm install` in the skill folder (it is the
project root), then drive the CLI as `node src/index.js ...`. See
[`skills/ebk/SKILL.md`](skills/ebk/SKILL.md) and
[`skills/README.md`](skills/README.md).

## Notes

- Both image families share the **same web viewer on port 8006**, which is why
  Playwright capture is uniform across every OS. They also expose a **native VNC
  server on port 5900** (`--vnc-port`, default `5900`) so you can connect with a
  VNC client in addition to the browser viewer.
- Screen capture requires Chromium; install it with `npx playwright install chromium`.
- The kit does not distribute Windows itself; you are responsible for licensing
  your use.
