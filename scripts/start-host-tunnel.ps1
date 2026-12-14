# Auto-start iHatePDF Host Pro Docker + free Cloudflare HTTPS Tunnel + publish live URL to GitHub `host-endpoint` branch.
$ErrorActionPreference = 'Continue'
$ProjectDir = Split-Path -Parent $PSScriptRoot
$ComposeFile = Join-Path $ProjectDir 'compose.host.yaml'
$SyncDir = Join-Path (Split-Path -Parent $ProjectDir) '.host-sync'
$LogFile = Join-Path $SyncDir 'startup.log'
$RepoUrl = 'https://github.com/TheGoodOfficeBoy/iHatePDF.git'

New-Item -ItemType Directory -Force -Path $SyncDir | Out-Null
function Log($msg) {
    $line = "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] $msg"
    Add-Content -Path $LogFile -Value $line -Encoding UTF8
    Write-Output $line
}

Log "=== Starting iHatePDF Host Pro + Tunnel ==="

# 1. Start Docker Desktop if Docker Engine is not responding
$ready = $false
for ($i = 0; $i -lt 2; $i++) {
    docker info --format '{{.ServerVersion}}' 2>$null | Out-Null
    if ($LASTEXITCODE -eq 0) { $ready = $true; break }
    if ($i -eq 0) {
        $dd1 = 'C:\Program Files\Docker\Docker\Docker Desktop.exe'
        $dd2 = "$env:LOCALAPPDATA\Programs\DockerDesktop\Docker Desktop.exe"
        if (Test-Path $dd1) { Start-Process $dd1 }
        elseif (Test-Path $dd2) { Start-Process $dd2 }
        Log "Launched Docker Desktop, waiting for engine..."
    }
    for ($w = 0; $w -lt 45; $w++) {
        Start-Sleep -Seconds 2
        docker info --format '{{.ServerVersion}}' 2>$null | Out-Null
        if ($LASTEXITCODE -eq 0) { $ready = $true; break }
    }
}

if (-not $ready) {
    Log "ERROR: Docker Engine did not become ready in time."
    exit 1
}
Log "Docker Engine is ready."

# 2. Start Host Pro container + Cloudflare Tunnel container
docker compose -f $ComposeFile --profile tunnel up -d 2>&1 | ForEach-Object { Log $_ }

# 3. Extract the live https://*.trycloudflare.com URL from cloudflared logs
$tunnelUrl = $null
for ($attempt = 0; $attempt -lt 30; $attempt++) {
    $logs = docker compose -f $ComposeFile --profile tunnel logs cloudflared --tail 100 2>&1 | Out-String
    $matches = [regex]::Matches($logs, 'https://[a-z0-9-]+\.trycloudflare\.com')
    if ($matches.Count -gt 0) {
        $tunnelUrl = $matches[$matches.Count - 1].Value
        break
    }
    Start-Sleep -Seconds 2
}

if (-not $tunnelUrl) {
    Log "ERROR: Could not detect trycloudflare.com URL from logs."
    exit 1
}
Log "Detected tunnel URL: $tunnelUrl"

# 4. Wait until the tunnel responds healthy on /api/health
$healthy = $false
for ($k = 0; $k -lt 20; $k++) {
    try {
        $resp = Invoke-RestMethod -Uri "$tunnelUrl/api/health" -TimeoutSec 8
        if ($resp.service -eq 'iHatePDF') { $healthy = $true; break }
    } catch {}
    Start-Sleep -Seconds 2
}
Log "Tunnel health check: $healthy"

# 5. Publish host.json to dedicated orphan branch `host-endpoint` (does NOT trigger Render or Pages rebuilds)
$gitDir = Join-Path $SyncDir 'repo'
if (-not (Test-Path (Join-Path $gitDir '.git'))) {
    New-Item -ItemType Directory -Force -Path $gitDir | Out-Null
    git -C $gitDir init -b host-endpoint | Out-Null
    git -C $gitDir remote add origin $RepoUrl | Out-Null
    git -C $gitDir config user.name "TheGoodOfficeBoy"
    git -C $gitDir config user.email "153488402+TheGoodOfficeBoy@users.noreply.github.com"
}

$payload = @{
    url = $tunnelUrl
    tier = 'host-pro'
    updated = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
} | ConvertTo-Json -Compress

[System.IO.File]::WriteAllText((Join-Path $gitDir 'host.json'), $payload, (New-Object System.Text.UTF8Encoding($false)))
git -C $gitDir add host.json | Out-Null
git -C $gitDir commit --amend -m "Update live Host Pro tunnel URL" 2>$null | Out-Null
if ($LASTEXITCODE -ne 0) {
    git -C $gitDir commit -m "Update live Host Pro tunnel URL" | Out-Null
}
git -C $gitDir push -f origin host-endpoint 2>&1 | ForEach-Object { Log $_ }
Log "Published $tunnelUrl to host-endpoint/host.json successfully."
