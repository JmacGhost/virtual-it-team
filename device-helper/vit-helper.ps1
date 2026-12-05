# Virtual IT Team device helper for Windows. Runs as the signed-in person (scheduled task, about every minute).
# Calls out to the office only; no ports are opened. It can run only the fixed fixes below, by id,
# and asks the person before each one. Installed by install-windows.ps1 (pushed by Intune or another MDM).
$ErrorActionPreference = 'Stop'
$Version = '1.0.0'
$Conf = Get-Content "$env:ProgramData\VITHelper\config.json" -Raw | ConvertFrom-Json
$State = Join-Path $env:LOCALAPPDATA 'VITHelper'
$Backup = Join-Path $env:USERPROFILE ("VITHelper-backups\" + (Get-Date -Format 'yyyy-MM-dd-HHmmss'))
New-Item -ItemType Directory -Force -Path $State | Out-Null
function Api($path, $body) { Invoke-RestMethod -Method Post -Uri ($Conf.url + $path) -Body ($body | ConvertTo-Json -Compress) -ContentType 'application/json' -TimeoutSec 30 -UseBasicParsing }

# first run for this person: enrol with the MDM token, keep the device's own key
# the person's real sign-in (UPN) when Windows has one (work account); a local account only has USERNAME, cut to 20 characters
$upn = try { (whoami /upn 2>$null) } catch { $null }
$user = if ($upn -match '@') { $upn.Trim() } elseif ($Conf.domain) { "$env:USERNAME@$($Conf.domain)" } else { $env:USERNAME }
$DevFile = Join-Path $State 'device.json'
if (-not (Test-Path $DevFile)) {
  $r = Api '/device/enrol' @{ token = $Conf.token; name = $env:COMPUTERNAME; user = $user; platform = 'windows'; version = $Version }
  @{ id = $r.id; key = $r.key } | ConvertTo-Json | Set-Content -Path $DevFile -Encoding UTF8
}
$Dev = Get-Content $DevFile -Raw | ConvertFrom-Json
$r = Api '/device/poll' @{ id = $Dev.id; key = $Dev.key; version = $Version; user = $user }
if (-not $r.job) { exit 0 }
$Job = $r.job
function Report($status, $output) { Api '/device/result' @{ id = $Dev.id; key = $Dev.key; job = $Job.id; status = $status; output = [string]$output } | Out-Null }

# the person decides: no answer in 10 minutes counts as no (6 = Yes)
$msg = "IT support ($($Job.ticket)) would like to run this on your PC:`n`n$($Job.name)`n$($Job.what)"
if ($Job.reason) { $msg += "`n`nWhy: $($Job.reason)" }
# a pop-up that couldn't be shown is not the person saying no
try { $answer = (New-Object -ComObject WScript.Shell).Popup($msg, 600, 'IT support', 4 + 32 + 4096) }
catch { Report 'failed' "The pop-up could not be shown, so nothing was run: $($_.Exception.Message)"; exit 0 }
if ($answer -ne 6) { Report 'declined' ''; exit 0 }

function Stop-App($names) { foreach ($n in $names) { Get-Process -Name $n -ErrorAction SilentlyContinue | Stop-Process -Force } ; Start-Sleep 3 }
function Move-ToBackup($path) {
  if (-not (Test-Path $path)) { return "Nothing at $path" }
  New-Item -ItemType Directory -Force -Path $Backup | Out-Null
  Move-Item -Path $path -Destination $Backup -Force
  "Moved $path to $Backup"
}
function OneDriveExe { @("$env:LOCALAPPDATA\Microsoft\OneDrive\OneDrive.exe", "$env:ProgramFiles\Microsoft OneDrive\OneDrive.exe", "${env:ProgramFiles(x86)}\Microsoft OneDrive\OneDrive.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1 }

# the only things the helper can do
function Run-Fix($fix) {
  switch ($fix) {
    'collect-diagnostics' {
      $os = Get-CimInstance Win32_OperatingSystem
      "$($os.Caption) $($os.Version)"
      "Free disk C: {0:N1} GB" -f ((Get-PSDrive C).Free / 1GB)
      $office = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Office\ClickToRun\Configuration' -ErrorAction SilentlyContinue).VersionToReport
      "Office: " + $(if ($office) { $office } else { 'not installed' })
      $od = OneDriveExe; "OneDrive: " + $(if ($od) { (Get-Item $od).VersionInfo.ProductVersion } else { 'not installed' })
      "Teams: " + (Get-AppxPackage -Name MSTeams -ErrorAction SilentlyContinue).Version
    }
    'office-quick-repair' {
      # needs admin rights, so it runs from the helper's own system task, which can do only this
      Start-ScheduledTask -TaskName 'VIT Helper Office Repair'
      'Office quick repair started. Office apps close while it runs (a few minutes).'
    }
    'excel-clear-cache' { Stop-App @('EXCEL'); Move-ToBackup "$env:LOCALAPPDATA\Microsoft\Office\16.0\OfficeFileCache" }
    'excel-disable-addins' {
      Stop-App @('EXCEL')
      $x = "$env:APPDATA\Microsoft\Excel\XLSTART"
      if (Test-Path $x) { Get-ChildItem $x | ForEach-Object { Move-ToBackup $_.FullName } } else { "Nothing at $x" }
    }
    'excel-open-repair' {
      Start-Process 'excel.exe' '/safe'
      (New-Object -ComObject WScript.Shell).Popup("Excel is open in safe mode. To repair your file: File > Open > Browse, pick the file, click the arrow next to Open and choose Open and Repair.", 600, 'IT support', 64 + 4096) | Out-Null
      'Excel opened in safe mode and the Open and Repair steps shown'
    }
    'onedrive-reset' {
      $od = OneDriveExe; if (-not $od) { throw 'OneDrive is not installed' }
      Start-Process $od '/reset' -Wait; Start-Sleep 10; Start-Process $od
      'OneDrive reset and started again'
    }
    'teams-reset' {
      Stop-App @('ms-teams', 'Teams')
      Move-ToBackup "$env:LOCALAPPDATA\Packages\MSTeams_8wekyb3d8bbwe\LocalCache\Microsoft\MSTeams"
      Start-Process 'ms-teams:'; 'Teams started again'
    }
    default { throw "This helper doesn't know the fix $fix" }
  }
}
try { $out = (Run-Fix $Job.fix | Out-String); Report 'done' $out }
catch { Report 'failed' $_.Exception.Message }
