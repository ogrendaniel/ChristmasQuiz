---
name: deploy-christmasquiz
description: Deploy Christmas Quiz releases from GitHub main to its production Ubuntu VM over Tailscale, or troubleshoot and recover the host when requested. Use for explicit live deployments and production connectivity or recovery requests.
---

# Deploy Christmas Quiz

An explicit live release request authorizes the release sequence. Use the recovery steps if Ubuntu is unreachable during an authorized release or when the user requests production recovery.

## Release sequence

1. On Windows from the repository root, inspect `git status --short --branch`, the current branch, staged files, and the configured `origin`. Verify it is `ogrendaniel/ChristmasQuiz` on GitHub, fetch `origin`, and review the full outgoing change relative to `origin/main`, including existing outgoing commits. Stage only approved paths or hunks with `git add --`. Keep unrelated staged and working changes out of the candidate, using an isolated checkout when needed.
2. Review the staged and outgoing filenames and diff before committing. Check `git diff --cached --check` and scan outgoing changes for credentials, private keys, tokens, private data, and accidental artifacts. Report suspect paths without printing secret values. The repository already tracks `backend/.env`, `backend/quiz_database.db`, and some `backend/__pycache__` files. Exclude their local changes, runtime data, and unapproved images or uploads.
3. Test the exact candidate. Production builds with Node 22 and runs Python 3.12. In `frontend/` run `npm ci` when installing dependencies, `npm test -- --watchAll=false --runInBand`, and `npm run build`. From the root run `python -B -X utf8 backend/test_validator.py` and relevant API smoke or regression checks against an isolated test database. Run relevant security checks, including dependency audits when dependency changes warrant them. Stop on failing tests, unexpected errors, or unresolved release-blocking findings.
4. Run the release helper's `Preflight` against the index. It checks the exact substitutions observed in the server's `prepare.py`. Verify the current server rules if those files or the deployment configuration have changed. The prepared frontend must use the public site's same origin. The prepared backend must use `QUIZ_DB_PATH`, skip local dotenv loading in production, and restrict CORS to `FRONTEND_URL`. Compare the candidate against these requirements even if the exact-line preflight passes.
5. Commit the intended changes with a descriptive message. Review `origin/main..HEAD` and the diff again. Use the repository's normal fast-forward push to GitHub `main`, or its required PR workflow if direct pushes are restricted. Never force-push or bypass branch protection. If the approved SHA is already on `main`, run the checks on that SHA, pass `-Commit` to `Preflight`, and skip staging, committing, and pushing. Recheck after integration changes. Record the full approved GitHub `main` SHA and the server's current `active-image` value and health for rollback verification.
6. Run the release helper in `Deploy` mode. It checks GitHub `main`, runs `ssh ubuntu@ubuntu-web deploy-christmasquiz` with host-key verification, and verifies the result. If Ubuntu is unreachable, follow [Connectivity and recovery](#connectivity-and-recovery). If SSH disconnects after deployment starts, follow [Failure and rollback](#failure-and-rollback) before retrying.
7. Inspect the deployment output and exit code. Confirm the approved SHA matches both the active image marker and the running Compose container. Follow [Verification and reporting](#verification-and-reporting). The server fetches `main` when it starts and accepts no SHA argument. Coordinate the release to avoid concurrent pushes. If `main` changes or the actual SHA differs, stop and report it.

## Windows commands

```powershell
$release = '.\.agents\skills\deploy-christmasquiz\scripts\Invoke-ChristmasQuizRelease.ps1'

# Read the staged candidate. Optionally pass -Commit with a full SHA.
& $release -Mode Preflight

# Read-only verification for a known full SHA. Use this after an ambiguous run.
& $release -Mode Verify -Commit $commit -UseTrustedTailnetIpKey

# Run only after the explicit release request and the checks and push above.
& $release -Mode Deploy -Commit $commit -UseTrustedTailnetIpKey
```

`$commit` is the full SHA to verify or deploy. `-UseTrustedTailnetIpKey` uses the trusted entry for the Ubuntu Tailscale IP when connecting to `ubuntu-web`. Omit it when the hostname already has its own trusted entry.

## Production infrastructure

- The main Windows computer is for development. The physical server is a Windows laptop running the VirtualBox VM `Codex-Ubuntu-Web`. The guest hostname is `ubuntu-web`. The Windows host and Ubuntu guest use private Tailscale SSH.

- `/home/ubuntu/ChristmasQuiz` is the app checkout used by the old, inactive `christmasquiz.service`. It has local edits. Leave it alone during the Docker release.
- `/home/ubuntu/christmasquiz-deploy` runs production. `/usr/local/bin/deploy-christmasquiz` links to its `deploy` script. That script locks the release, fetches GitHub `main` into the bare `source.git` repository, prepares a Git archive, and builds `christmasquiz:<SHA>`. It health-checks a candidate with scratch data on loopback port 8001 before changing live Compose on `127.0.0.1:8000`.
- Compose project `christmasquiz` runs `christmasquiz-web-1`. Its `/data` bind mount points to `/var/lib/christmasquiz` and contains the production SQLite database `quiz_database.db`. Compose reads `/etc/christmasquiz.env`. The image packages the repository's `backend/images/`. Before replacing the container, inspect `sudo -n docker diff christmasquiz-web-1` for runtime changes under `/app/backend/images/`. Stop if uploads exist only in the container layer and their preservation is unresolved.
- `christmasquiz-tunnel.service` runs a Cloudflare Quick Tunnel. Its public URL can change when the tunnel restarts.

## Connectivity and recovery

1. Probe Ubuntu directly with `ssh ubuntu@100.73.231.30 "hostname; uptime; sudo docker ps"`. Treat an authentication prompt as a request for user input. If SSH connects and Docker is the failing part, diagnose on Ubuntu.
2. If Ubuntu is unreachable, connect to the physical laptop with `ssh danie@100.100.172.22`. Windows recovery SSH is configured and awaiting verification. Verify the host key and confirm shell access to the intended Windows laptop before operating the VM.
3. On the laptop, locate `VBoxManage.exe` in the VirtualBox installation if needed. Inspect the VM with `VBoxManage showvminfo "Codex-Ubuntu-Web" --machinereadable`. If it is stopped, start it with `VBoxManage startvm "Codex-Ubuntu-Web" --type headless`. If it is running and unresponsive, use the guest console for a graceful shutdown when available or send an ACPI shutdown with `VBoxManage controlvm "Codex-Ubuntu-Web" acpipowerbutton`. Wait for a clean stop before starting it again. Get explicit approval before any forced shutdown or reset. [VirtualBox command reference](https://docs.oracle.com/en/virtualization/virtualbox/7.2/user/vboxmanage.html)
4. Retry the Ubuntu probe and follow [Verification and reporting](#verification-and-reporting). If a release was interrupted, verify its outcome before retrying.

## Verification and reporting

- Confirm the Compose container is running and `systemctl is-active christmasquiz-tunnel.service` returns `active` on Ubuntu. Use the release helper in `Verify` mode for a known commit. Check the frontend, JavaScript bundle, and `/api/images` on loopback and the public URL, and check the public `/join/example` route.
- Read only `FRONTEND_URL` from the production environment file. If the tunnel restarted or the public check fails, compare it with the URL from the active tunnel's logs and test the active public URL. Report any mismatch, including its effect on join links. Public availability remains unverified until the live frontend and API respond.
- Report the release or recovery result, container and tunnel health, the current verified public URL or its failure, and any blockers. For a release, include the expected and running commits, test and security check results, and any rollback.

## Failure and rollback

The deploy script leaves the live container in place if the candidate fails its port 8001 check. If live startup or health fails, it restores the previous image from `active-image` with the same data mount and exits nonzero. If there is no previous Docker image and the previous systemd service was active, it restores that service. Check the previous SHA, running container, and health after any failure. If SSH output was lost, use read-only `Verify` for the expected SHA, inspect the deployment lock with `sudo -n lslocks --noheadings --output PID,COMMAND,MODE,PATH` filtered to `/home/ubuntu/christmasquiz-deploy/deploy.lock`, and check for a running deploy process. If the previous release is active, verify that SHA too. An old image alone cannot distinguish a deployment still in progress from a rollback. Retry only after establishing the first attempt ended and resolving the cause. An automatic code rollback reuses the database and does not undo database changes. The `backups/` folder contains a pre-Docker snapshot. Leave it untouched.

No standalone rollback command was found. For a regression after a successful release, stop and report the active and previous SHAs. With explicit rollback approval, a reviewed Git revert to `main` followed by the existing deployment workflow provides a code-level recovery path. Do not retry blindly or improvise a Compose, storage, or infrastructure change.

## Access and safety

Use an interactive terminal for SSH. If authentication is required, ask the user to complete it directly in the terminal and keep the session available. Stop on an unknown or mismatched host key until the host identity is verified.

Preserve the production SQLite database, signing key, uploaded files, and secrets. Never delete or reset the database, copy local database or environment files to production, use destructive Docker volume commands, or expose SSH or the database publicly. Make only the changes needed for the requested work. Destructive operations and infrastructure configuration changes require explicit approval. Keep the legacy AWS files as backups and leave them out of deployment and recovery.
