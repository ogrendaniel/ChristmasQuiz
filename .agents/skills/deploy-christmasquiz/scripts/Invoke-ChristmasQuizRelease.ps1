[CmdletBinding()]
param(
    [ValidateSet('Preflight', 'Deploy', 'Verify')]
    [string] $Mode = 'Preflight',
    [ValidatePattern('^[0-9a-fA-F]{40}$')]
    [string] $Commit,
    [switch] $UseTrustedTailnetIpKey
)

$ErrorActionPreference = 'Stop'
if ($Commit) {
    $Commit = $Commit.ToLowerInvariant()
} elseif ($Mode -ne 'Preflight') {
    throw 'Deploy and Verify require the full expected commit SHA.'
}

if ($Mode -eq 'Preflight') {
    # Match the observed prepare.py replacements. With no SHA, read the index.
    $rules = @(
        @{
            Path = 'frontend/src/config.js'
            Before = "export const API_URL = 'http://13.53.35.42';"
            After = "export const API_URL = '';"
        },
        @{
            Path = 'backend/main.py'
            Before = 'DB_PATH = "quiz_database.db"'
            After = 'DB_PATH = os.getenv("QUIZ_DB_PATH", "quiz_database.db")'
        },
        @{
            Path = 'backend/main.py'
            Before = 'load_dotenv()'
            After = 'if not os.getenv("QUIZ_DB_PATH"):' + [char]10 + '    load_dotenv()'
        },
        @{
            Path = 'backend/main.py'
            Before = 'allow_origins=["*"]'
            After = 'allow_origins=[FRONTEND_URL]'
        }
    )
    $sources = @{}
    $problems = foreach ($rule in $rules) {
        if (-not $sources.ContainsKey($rule.Path)) {
            $lines = & git show ('{0}:{1}' -f $Commit, $rule.Path)
            if ($LASTEXITCODE -ne 0) {
                throw "Cannot read candidate file $($rule.Path) from Git."
            }
            $sources[$rule.Path] = $lines -join [char]10
        }
        $source = $sources[$rule.Path]
        $oldCount = [regex]::Matches($source, [regex]::Escape($rule.Before)).Count
        if (-not $source.Contains($rule.After) -and $oldCount -ne 1) {
            "$($rule.Path) does not match prepare.py rule for $($rule.Before)"
        }
    }
    if ($problems) {
        throw ("Production prepare.py would reject the candidate. " + ($problems -join ' | '))
    }
    Write-Output 'Candidate matches the documented production prepare.py rules.'
    return
}

$sshOptions = @('-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=12')
if ($UseTrustedTailnetIpKey) {
    & ssh-keygen -F 100.73.231.30 | Out-Null
    if ($LASTEXITCODE -ne 0) {
        throw 'The Tailscale IP has no trusted SSH host key in known_hosts.'
    }
    $sshOptions += @('-o', 'HostKeyAlias=100.73.231.30')
}

if ($Mode -eq 'Deploy') {
    $main = & git ls-remote --exit-code https://github.com/ogrendaniel/ChristmasQuiz.git refs/heads/main
    if ($LASTEXITCODE -ne 0 -or $main -notmatch '^([0-9a-f]{40})\s+refs/heads/main$') {
        throw 'Could not read the production GitHub main SHA.'
    }
    if ($Matches[1] -cne $Commit) {
        throw "GitHub main points to $($Matches[1]), expected $Commit. Deployment stopped."
    }

    & ssh @sshOptions ubuntu@ubuntu-web deploy-christmasquiz
    if ($LASTEXITCODE -ne 0) {
        throw "The existing deploy command exited with $LASTEXITCODE. Inspect the server state before taking further action."
    }
}

$verification = @'
import json
import re
import subprocess
import sys
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import ProxyHandler, build_opener

expected = "christmasquiz:" + sys.argv[1]
active = Path("/home/ubuntu/christmasquiz-deploy/active-image").read_text().strip()
running = subprocess.check_output(
    ["sudo", "-n", "docker", "inspect", "--type", "container", "--format",
     "{{.State.Running}} {{.Config.Image}}", "christmasquiz-web-1"], text=True
).strip()
if active != expected or running != "true " + expected:
    raise SystemExit(f"Expected {expected}, active marker {active}, container {running}")

loopback = build_opener(ProxyHandler({}))

def get(path):
    with loopback.open("http://127.0.0.1:8000" + path, timeout=8) as response:
        if response.status != 200:
            raise SystemExit(f"Loopback {path}: HTTP {response.status}")
        return response.read()

def bundle(path):
    match = re.search(rb"""/static/js/[^"'\s<>]+\.js""", get(path))
    if not match:
        raise SystemExit(f"Loopback {path} did not serve the frontend bundle")
    return match.group().decode("ascii")

root_bundle = bundle("/")
if any(bundle(path) != root_bundle for path in ("/join/example", "/host/example/control")) or not get(root_bundle):
    raise SystemExit("Loopback frontend routes returned inconsistent bundles")
if not isinstance(json.loads(get("/api/images")).get("images"), list):
    raise SystemExit("Loopback /api/images did not return an images array")

value = subprocess.check_output(
    ["sudo", "-n", "sed", "-n", "s/^FRONTEND_URL=//p", "/etc/christmasquiz.env"], text=True
).strip().strip("\"'")
origin = urlsplit(value)
if (origin.scheme != "https" or not origin.hostname or origin.username or origin.password
        or origin.path not in ("", "/") or origin.query or origin.fragment):
    raise SystemExit("The configured FRONTEND_URL is not an HTTPS origin")
print(json.dumps({"origin": f"{origin.scheme}://{origin.netloc}", "bundle": root_bundle}))
'@

$serverResult = $verification | & ssh @sshOptions ubuntu@ubuntu-web ('python3 - ' + $Commit)
if ($LASTEXITCODE -ne 0) {
    throw "Ubuntu release verification failed with SSH exit code $LASTEXITCODE."
}
$release = ($serverResult -join [char]10) | ConvertFrom-Json
Write-Output "Ubuntu is serving commit $Commit on 127.0.0.1:8000."

try {
    $requestOptions = @{ TimeoutSec = 12; MaximumRedirection = 0; UseBasicParsing = $true }
    foreach ($path in '/', '/join/example', '/host/example/control') {
        $page = Invoke-WebRequest @requestOptions -Uri ($release.origin + $path)
        if ($page.StatusCode -ne 200 -or -not $page.Content.Contains($release.bundle)) {
            throw "Public route $path did not serve the expected bundle $($release.bundle)."
        }
    }
    $javascript = Invoke-WebRequest @requestOptions -Uri ($release.origin + $release.bundle)
    if ($javascript.StatusCode -ne 200 -or $javascript.Headers['Content-Type'] -notmatch 'javascript') {
        throw "Public asset $($release.bundle) did not serve JavaScript."
    }
    $api = Invoke-WebRequest @requestOptions -Uri ($release.origin + '/api/images')
    $payload = $api.Content | ConvertFrom-Json
    if ($api.StatusCode -ne 200 -or $payload.images -isnot [array]) {
        throw 'Public /api/images did not return an images array.'
    }
} catch {
    throw "Public verification failed at $($release.origin). $($_.Exception.Message)"
}
Write-Output "Verified public frontend, join route, host controls, and backend at $($release.origin) for $Commit."
