# Auto-start & Watchdog for iHatePDF Host Pro Docker + free Cloudflare HTTPS Tunnel.
# Keeps Host Docker + Tunnel online whenever the PC is ON, and syncs live URL to GitHub `host-endpoint/host.json`.
param([switch]$Watchdog)
$ErrorActionPreference = 'Continue'
$ProjectDir = Split-Path -Parent $PSScriptRoot
$ComposeFile = Join-Path $ProjectDir 'compose.host.yaml'
$SyncDir = Join-Path (Split-Path -Parent $ProjectDir) '.host-sync'
$GitDir = Join-Path $SyncDir 'repo'
$LogFile = Join-Path $SyncDir 'startup.log'
$LockFile = Join-Path $SyncDir 'sync.lock'
$RepoUrl = 'https://github.com/TheGoodOfficeBoy/iHatePDF.git'

New-Item -ItemType Directory -Force -Path $SyncDir | Out-Null
function Log($msg) {
    $line = "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] $msg"
    Add-Content -Path $LogFile -Value $line -Encoding UTF8
    Write-Output $line
}

function Test-Health($url, $sec = 6) {
    try {
        $resp = Invoke-RestMethod -Uri "$url/api/health" -TimeoutSec $sec
        return ($resp.service -eq 'iHatePDF')
    } catch { return $false }
}

# Prevent overlapping runs (ignore stale locks older than 5 minutes)
if (Test-Path $LockFile) {
    $age = (Get-Date) - (Get-Item $LockFile).LastWriteTime
    if ($age.TotalMinutes -lt 5) { exit 0 }
}
Set-Content -Path $LockFile -Value $PID -Encoding ASCII

try {
    # Fast-path in Watchdog mode: if both local container AND published tunnel are healthy, exit immediately.
    if ($Watchdog) {
        $localOk = Test-Health 'http://127.0.0.1:8000' 4
        $hostJsonPath = Join-Path $GitDir 'host.json'
        $tunnelOk = $false
        if ($localOk -and (Test-Path $hostJsonPath)) {
            try {
                $hj = Get-Content $hostJsonPath -Raw | ConvertFrom-Json
                if ($hj.url) { $tunnelOk = Test-Health $hj.url 8 }
            } catch {}
        }
        if ($localOk -and $tunnelOk) { exit 0 }
        Log "Watchdog detected outage (local=$localOk, tunnel=$tunnelOk) -> recovering..."
    } else {
        Log "=== Starting iHatePDF Host Pro + Tunnel ==="
    }

    # 1. Ensure Docker Desktop engine is running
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

    # 2. Bring up Host Pro + Cloudflare Tunnel (restart cloudflared if local is up but tunnel died)
    docker compose -f $ComposeFile --profile tunnel up -d 2>&1 | ForEach-Object { Log $_ }

    # Wait briefly for local container health
    for ($k = 0; $k -lt 15; $k++) {
        if (Test-Health 'http://127.0.0.1:8000' 3) { break }
        Start-Sleep -Seconds 2
    }

    # Check if current tunnel URL in logs is healthy; if not, restart cloudflared for a fresh tunnel
    function Get-TunnelUrl {
        $logs = docker compose -f $ComposeFile --profile tunnel logs cloudflared --tail 120 2>&1 | Out-String
        $m = [regex]::Matches($logs, 'https://[a-z0-9-]+\.trycloudflare\.com')
        if ($m.Count -gt 0) { return $m[$m.Count - 1].Value }
        return $null
    }

    $tunnelUrl = Get-TunnelUrl
    $healthy = $false
    if ($tunnelUrl) { $healthy = Test-Health $tunnelUrl 6 }
    if (-not $healthy) {
        Log "Tunnel unhealthy or missing ($tunnelUrl) -> restarting cloudflared..."
        docker compose -f $ComposeFile --profile tunnel restart cloudflared 2>&1 | ForEach-Object { Log $_ }
        $tunnelUrl = $null
        for ($attempt = 0; $attempt -lt 30; $attempt++) {
            Start-Sleep -Seconds 2
            $cand = Get-TunnelUrl
            if ($cand -and (Test-Health $cand 6)) {
                $tunnelUrl = $cand
                $healthy = $true
                break
            }
        }
    }

    if (-not $tunnelUrl -or -not $healthy) {
        Log "ERROR: Tunnel did not become healthy ($tunnelUrl)."
        exit 1
    }
    Log "Live healthy tunnel URL: $tunnelUrl"

    # 3. Publish host.json to dedicated orphan branch `host-endpoint`
    if (-not (Test-Path (Join-Path $GitDir '.git'))) {
        New-Item -ItemType Directory -Force -Path $GitDir | Out-Null
        git -C $GitDir init -b host-endpoint | Out-Null
        git -C $GitDir remote add origin $RepoUrl | Out-Null
        git -C $GitDir config user.name "TheGoodOfficeBoy"
        git -C $GitDir config user.email "153488402+TheGoodOfficeBoy@users.noreply.github.com"
    }

    $payload = @{
        url = $tunnelUrl
        tier = 'host-pro'
        updated = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
    } | ConvertTo-Json -Compress

    [System.IO.File]::WriteAllText((Join-Path $GitDir 'host.json'), $payload, (New-Object System.Text.UTF8Encoding($false)))
    git -C $GitDir add host.json | Out-Null
    git -C $GitDir commit --amend -m "Update live Host Pro tunnel URL" 2>$null | Out-Null
    if ($LASTEXITCODE -ne 0) {
        git -C $GitDir commit -m "Update live Host Pro tunnel URL" | Out-Null
    }
    git -C $GitDir push -f origin host-endpoint 2>&1 | ForEach-Object { Log $_ }
    Log "Published $tunnelUrl to host-endpoint/host.json successfully."
} finally {
    Remove-Item -Path $LockFile -Force -ErrorAction SilentlyContinue
}
