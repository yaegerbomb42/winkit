#requires -Version 5.1
<#
.SYNOPSIS
  Winkit environment check and setup guide for Windows 10 and 11.

.DESCRIPTION
  Winkit's daemon and web app run on macOS and Linux. On Windows the supported
  path is WSL2 (Ubuntu or another distro) for the daemon plus Docker Desktop for
  the optional computer-use VM. This script checks the Windows side, reports
  what is present, and prints the exact Linux command to run inside WSL2.

  It never installs software, never changes system settings and never runs the
  Linux installer for you. Everything happens after you run the printed command
  yourself inside WSL2.

.PARAMETER DryRun
  Print the plan and the commands that would be used. Changes nothing.

.PARAMETER Check
  Report the environment only (Node, WSL2, Docker Desktop). Changes nothing.

.PARAMETER Help
  Show this help.

.PARAMETER Helper
  P0 helper parity: detect CPU/GPU/RAM/disk (CIM), recommend an Ollama model
  by RAM (thresholds mirror shared/ollama-catalog.mjs, the source of truth),
  install Ollama via winget if missing, pull the model, then print the WSL2
  command that finishes Winkit + VM + auto-pair. With -DryRun, changes nothing.

.EXAMPLE
  .\scripts\install.ps1 -Check

.EXAMPLE
  .\scripts\install.ps1 -DryRun
#>
[CmdletBinding()]
param(
    [switch]$DryRun,
    [switch]$Check,
    [switch]$Help,
    [switch]$Helper
)

$ErrorActionPreference = 'Stop'

$MinNodeMajor = 20
$RecommendedNodeMajor = 22
$NodeDownloadUrl = 'https://nodejs.org'
$InstallUrl = 'https://raw.githubusercontent.com/yaegerbomb42/yaegerbomb42.github.io/winkit-source/scripts/install.sh'

function Show-Help {
    @'
Winkit install helper (Windows 10 / 11)

Usage:
  .\scripts\install.ps1 [-Check] [-DryRun] [-Help] [-Helper]

Options:
  -Check    Report OS, Node.js, WSL2 and Docker Desktop. Changes nothing.
  -DryRun   Print the setup plan and exact commands. Changes nothing.
  -Helper   Detect hardware, install Ollama (winget) + pull the RAM-matched
            model, then hand off to WSL2 for Winkit + VM + auto-pair.
  -Help     Show this help.

Winkit's daemon runs on macOS and Linux. On Windows, install it inside WSL2:
  1. wsl --install -d Ubuntu           (once, then reboot if asked)
  2. wsl bash -lc "curl -fsSL <install.sh url> | bash"
  3. wsl bash -lc "~/.winkit/bin/winkit status"

Docker Desktop is optional: only the computer-use VM needs it. Enable its WSL2
integration under Settings > Resources > WSL Integration.

The Linux installer inside WSL2 also sets up local Ollama, pulls the model
your hardware tier recommends, and sizes the VM (skip with --byo-key).
Native Windows Ollama (https://ollama.com/download/windows) is optional;
the helper-managed WSL2 install is the supported one-command path.
Uninstall inside WSL2 by re-running install.sh with --uninstall.
'@
}

function Write-Section {
    param([Parameter(Mandatory)][string]$Text)
    Write-Host ''
    Write-Host $Text -ForegroundColor Cyan
}

function Write-Row {
    param(
        [Parameter(Mandatory)][string]$Label,
        [Parameter(Mandatory)][string]$Detail
    )
    Write-Host ('  {0,-8} {1}' -f $Label, $Detail)
}

function Get-NodeState {
    $result = [pscustomobject]@{
        Found   = $false
        Major   = 0
        Version = ''
    }
    $node = Get-Command node -ErrorAction SilentlyContinue
    if ($null -eq $node) {
        return $result
    }
    $raw = ''
    try {
        $raw = (& node --version 2>$null | Out-String).Trim()
    }
    catch {
        return $result
    }
    $result.Found = $true
    $result.Version = $raw
    if ($raw -match '^v?(\d+)') {
        $result.Major = [int]$Matches[1]
    }
    return $result
}

function Get-DockerState {
    $dockerCli = Get-Command docker -ErrorAction SilentlyContinue
    $desktopPath = $null
    if ($env:ProgramFiles) {
        $desktopPath = Join-Path $env:ProgramFiles 'Docker\Docker\Docker Desktop.exe'
    }
    return [pscustomobject]@{
        CliFound     = ($null -ne $dockerCli)
        DesktopFound = ($null -ne $desktopPath -and (Test-Path -LiteralPath $desktopPath))
    }
}

function Get-WslState {
    $wsl = Get-Command wsl.exe -ErrorAction SilentlyContinue
    return [pscustomobject]@{
        Found = ($null -ne $wsl)
    }
}

function Get-PlatformState {
    $os = [System.Environment]::OSVersion.Version
    $arch = $env:PROCESSOR_ARCHITECTURE
    if (-not $arch) { $arch = 'unknown' }
    return [pscustomobject]@{
        OsLabel = ('Windows {0}.{1}' -f $os.Major, $os.Minor)
        Arch    = $arch
        Node    = (Get-NodeState)
        Wsl     = (Get-WslState)
        Docker  = (Get-DockerState)
    }
}

function Write-Plan {
    param([Parameter(Mandatory)]$State)

    Write-Section 'Winkit on Windows (plan only: no changes)'
    Write-Row -Label 'os' -Detail ('{0} ({1})' -f $State.OsLabel, $State.Arch)
    Write-Row -Label 'wsl2' -Detail $(if ($State.Wsl.Found) { 'wsl.exe found' } else { 'not found (install with: wsl --install -d Ubuntu)' })
    Write-Row -Label 'docker' -Detail $(if ($State.Docker.DesktopFound) { 'Docker Desktop found (optional)' } elseif ($State.Docker.CliFound) { 'docker CLI found (optional)' } else { 'not found (optional)' })

    Write-Section 'Next steps'
    Write-Host '  1. Install or update WSL2 (once):'
    Write-Host '       wsl --install -d Ubuntu'
    Write-Host '  2. Run the Linux installer inside WSL2:'
    Write-Host ('       wsl bash -lc "curl -fsSL {0} | bash"' -f $InstallUrl)
    Write-Host '  3. Health check:'
    Write-Host '       wsl bash -lc "~/.winkit/bin/winkit status"'
    Write-Host ''
    Write-Host 'Docker Desktop is optional: only the computer-use VM needs it.'
    Write-Host 'Enable Settings > Resources > WSL Integration when you want it.'
    Write-Host ''
}

function Invoke-Check {
    param([Parameter(Mandatory)]$State)

    Write-Section 'Winkit platform check (Windows)'
    Write-Row -Label 'os' -Detail ('{0} ({1})' -f $State.OsLabel, $State.Arch)

    $nodeDetail = ''
    if (-not $State.Node.Found) {
        $nodeDetail = ('not found (install Node {0}+ from {1})' -f $MinNodeMajor, $NodeDownloadUrl)
    }
    elseif ($State.Node.Major -ge $MinNodeMajor) {
        $nodeDetail = ('{0} (>= {1})' -f $State.Node.Version, $MinNodeMajor)
        if ($State.Node.Major -lt $RecommendedNodeMajor) {
            $nodeDetail = ('{0}; Node {1} LTS recommended' -f $nodeDetail, $RecommendedNodeMajor)
        }
    }
    else {
        $nodeDetail = ('{0} is too old (need >= {1})' -f $State.Node.Version, $MinNodeMajor)
    }
    Write-Row -Label 'node' -Detail $nodeDetail

    if ($State.Wsl.Found) {
        Write-Row -Label 'wsl2' -Detail 'wsl.exe found (check distros with: wsl --status)'
    }
    else {
        Write-Row -Label 'wsl2' -Detail 'not found (install with: wsl --install -d Ubuntu)'
    }

    if ($State.Docker.DesktopFound) {
        Write-Row -Label 'docker' -Detail 'Docker Desktop found (optional)'
    }
    elseif ($State.Docker.CliFound) {
        Write-Row -Label 'docker' -Detail 'docker CLI found (optional)'
    }
    else {
        Write-Row -Label 'docker' -Detail 'not found (optional)'
    }

    Write-Host ''
    Write-Host 'Docker is optional: only the computer-use VM needs it. Runner mode never does.'

    $hasHardFailure = $false
    if (-not $State.Node.Found -or $State.Node.Major -lt $MinNodeMajor) {
        $hasHardFailure = $true
    }

    if ($hasHardFailure) {
        Write-Host ''
        Write-Host ('Install Node.js {0}+ from {1} and re-run -Check.' -f $MinNodeMajor, $NodeDownloadUrl)
        return 1
    }

    Write-Section 'Next steps'
    Write-Host '  wsl --install -d Ubuntu                                  # once, if WSL2 is missing'
    Write-Host ('  wsl bash -lc "curl -fsSL {0} | bash"' -f $InstallUrl)
    Write-Host '  wsl bash -lc "~/.winkit/bin/winkit status"              # health check'
    Write-Host '  wsl bash -lc "~/.winkit/bin/winkit doctor"              # deeper diagnostics'
    Write-Host ''
    return 0
}


# --- P0 helper parity -------------------------------------------------------
# RAM thresholds mirror shared/ollama-catalog.mjs minRamGb (source of truth;
# tests/helper-installer.test.mjs asserts these numbers cannot drift).
$CatalogRamThresholds = @(
    @{ MinRamGb = 64; Model = 'llama3.3:70b' },
    @{ MinRamGb = 32; Model = 'qwen2.5-coder:32b' },
    @{ MinRamGb = 18; Model = 'qwen2.5-coder:14b' },
    @{ MinRamGb = 10; Model = 'qwen2.5-coder:7b' },
    @{ MinRamGb = 6;  Model = 'qwen2.5-coder:3b' }
)

function Get-HardwareState {
    $cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
    $cs = Get-CimInstance Win32_ComputerSystem
    $gpus = @(Get-CimInstance Win32_VideoController | ForEach-Object {
        [pscustomobject]@{ Name = $_.Name; VramGb = [math]::Round([int64]$_.AdapterRAM / 1GB, 1) }
    })
    $disk = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='$($env:SystemDrive)'"
    return [pscustomobject]@{
        CpuModel   = $cpu.Name
        CpuCores   = $cpu.NumberOfLogicalProcessors
        RamGb      = [math]::Round([int64]$cs.TotalPhysicalMemory / 1GB, 1)
        Gpus       = $gpus
        DiskFreeGb = [math]::Round([int64]$disk.FreeSpace / 1GB, 1)
    }
}

function Get-RecommendedModel {
    param([Parameter(Mandatory)][double]$RamGb)
    foreach ($entry in $CatalogRamThresholds) {
        if ($RamGb -ge $entry.MinRamGb) { return $entry.Model }
    }
    return 'qwen2.5-coder:3b'
}

function Invoke-Helper {
    param([switch]$DryRun)
    $hw = Get-HardwareState
    $model = Get-RecommendedModel -RamGb $hw.RamGb
    Write-Section ('Winkit helper (Windows)' + $(if ($DryRun) { ' (dry run: no changes)' } else { '' }))
    Write-Row -Label 'cpu' -Detail ('{0} - {1} cores' -f $hw.CpuModel, $hw.CpuCores)
    Write-Row -Label 'ram' -Detail ('{0} GB' -f $hw.RamGb)
    foreach ($gpu in $hw.Gpus) { Write-Row -Label 'gpu' -Detail ('{0} - {1} GB VRAM (AdapterRAM can saturate near 4 GB)' -f $gpu.Name, $gpu.VramGb) }
    Write-Row -Label 'disk' -Detail ('{0} GB free' -f $hw.DiskFreeGb)
    Write-Row -Label 'model' -Detail ('{0} (recommended for {1} GB RAM)' -f $model, $hw.RamGb)

    $ollama = Get-Command ollama -ErrorAction SilentlyContinue
    $winget = Get-Command winget -ErrorAction SilentlyContinue
    if ($null -eq $ollama -and $null -eq $winget) {
        Write-Host ''
        Write-Host 'Ollama is not installed and winget was not found. Install Ollama from https://ollama.com/download/windows and re-run -Helper.'
        return 1
    }
    $wslCommand = 'wsl bash -lc "curl -fsSL {0} | bash -s -- --helper --model {1}"' -f $InstallUrl, $model
    if ($DryRun) {
        Write-Section 'Plan (nothing will be changed)'
        if ($null -eq $ollama) { Write-Host '  winget install --id Ollama.Ollama -e --accept-source-agreements --accept-package-agreements' }
        Write-Host ('  ollama pull {0}' -f $model)
        Write-Host ('  {0}' -f $wslCommand)
        Write-Host ''
        return 0
    }
    if ($null -eq $ollama) {
        Write-Host 'Installing Ollama via winget...'
        & winget install --id Ollama.Ollama -e --accept-source-agreements --accept-package-agreements
        if ($LASTEXITCODE -ne 0) { Write-Host 'winget install failed; install Ollama manually and re-run -Helper.'; return 1 }
    }
    Write-Host ('Downloading {0} (first run only)...' -f $model)
    & ollama pull $model
    if ($LASTEXITCODE -ne 0) { Write-Host 'ollama pull failed; check your connection and re-run -Helper (the pull resumes).'; return 1 }
    Write-Section 'Ollama + model ready. Finish in WSL2 (daemon, VM, auto-pair):'
    Write-Host ('  {0}' -f $wslCommand)
    Write-Host ''
    return 0
}

if ($Help) {
    Show-Help
    exit 0
}

if ($Helper) {
    exit (Invoke-Helper -DryRun:$DryRun)
}

$state = Get-PlatformState

if ($Check) {
    exit (Invoke-Check -State $state)
}

# Default and -DryRun are both read-only on Windows: the daemon cannot run
# natively here, so the script prepares nothing and prints the WSL2 path.
Write-Plan -State $state
if (-not $DryRun) {
    Write-Host 'Nothing was installed or changed. Run the command above inside WSL2.'
    Write-Host ''
}
exit 0
