# Remote support helper for Windows. Runs as the signed-in person (scheduled task, about every minute).
# Calls out to the office only; no ports are opened. When a help desk agent requests a remote session,
# the person is asked first. If they accept, the agent can run commands and see the screen, as this
# person (not admin), for up to 30 minutes; an "End session" window stays on screen to disconnect.
# Installed by install-windows.ps1 (pushed by Intune or another MDM).
$ErrorActionPreference = 'Stop'
$Version = '2.0.1'
# any error is written to %LOCALAPPDATA%\VITHelper\helper.log (last 200 lines), so a failing check-in can be traced
trap { $l = Join-Path $env:LOCALAPPDATA 'VITHelper\helper.log'; "$(Get-Date -Format s) $($_.InvocationInfo.ScriptLineNumber): $($_.Exception.Message)" | Add-Content $l -ErrorAction SilentlyContinue; if (Test-Path $l) { Get-Content $l -Tail 200 | Set-Content "$l.tmp"; Move-Item "$l.tmp" $l -Force }; exit 1 }
$Conf = Get-Content "$env:ProgramData\VITHelper\config.json" -Raw | ConvertFrom-Json
$State = Join-Path $env:LOCALAPPDATA 'VITHelper'
New-Item -ItemType Directory -Force -Path $State | Out-Null
function Api($path, $body) { Invoke-RestMethod -Method Post -Uri ($Conf.url + $path) -Body ($body | ConvertTo-Json -Compress) -ContentType 'application/json' -TimeoutSec 60 -UseBasicParsing }

# the person's real sign-in (UPN) when Windows has one (work account); a local account only has USERNAME, cut to 20 characters
$upn = try { (whoami /upn 2>$null) } catch { $null }
$user = if ($upn -match '@') { $upn.Trim() } elseif ($Conf.domain) { "$env:USERNAME@$($Conf.domain)" } else { $env:USERNAME }
$DevFile = Join-Path $State 'device.json'
if (-not (Test-Path $DevFile)) {
  $r = Api '/device/enrol' @{ token = $Conf.token; name = $env:COMPUTERNAME; user = $user; platform = 'windows'; version = $Version }
  @{ id = $r.id; key = $r.key } | ConvertTo-Json | Set-Content -Path $DevFile -Encoding UTF8
}
$Dev = Get-Content $DevFile -Raw | ConvertFrom-Json
function Poll { Api '/device/poll' @{ id = $Dev.id; key = $Dev.key; version = $Version; user = $user } }
# a request that already expired or ended on the office side is not an error here
function Answer($sid, $action, $err = '') { try { Api '/device/answer' @{ id = $Dev.id; key = $Dev.key; session = $sid; action = $action; error = [string]$err } | Out-Null; $true } catch { $false } }
function Result($cid, $exit, $output, $image = $null) {
  $b = @{ id = $Dev.id; key = $Dev.key; session = $script:Sid; command = $cid; exit = $exit; output = [string]$output }
  if ($image) { $b.image = $image }
  Api '/device/result' $b | Out-Null
}
function Screenshot {
  # with display scaling (e.g. 200%) Windows reports a smaller screen unless the process says it handles scaling
  if (-not ('VitDpi' -as [type])) { Add-Type -Name VitDpi -Namespace '' -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();' }
  [VitDpi]::SetProcessDPIAware() | Out-Null
  Add-Type -AssemblyName System.Windows.Forms, System.Drawing
  $v = [System.Windows.Forms.SystemInformation]::VirtualScreen
  $bmp = New-Object System.Drawing.Bitmap $v.Width, $v.Height
  [System.Drawing.Graphics]::FromImage($bmp).CopyFromScreen($v.Left, $v.Top, 0, 0, $bmp.Size)
  # at most 1600 pixels wide, as JPEG: small enough to send quickly, still easy to read
  $scale = [Math]::Min(1.0, 1600 / $v.Width)
  $out = New-Object System.Drawing.Bitmap ([int]($v.Width * $scale)), ([int]($v.Height * $scale))
  $g = [System.Drawing.Graphics]::FromImage($out); $g.InterpolationMode = 'HighQualityBicubic'; $g.DrawImage($bmp, 0, 0, $out.Width, $out.Height)
  $jpg = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
  $ep = New-Object System.Drawing.Imaging.EncoderParameters 1
  $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality), 75L
  $ms = New-Object IO.MemoryStream; $out.Save($ms, $jpg, $ep)
  [Convert]::ToBase64String($ms.ToArray())
}

$r = Poll
if ($r.ask) {
  $a = $r.ask
  $msg = "IT support ($($a.by)) wants to connect to your computer to help with ticket $($a.ticket).`n"
  if ($a.reason) { $msg += "`nWhy: $($a.reason)`n" }
  $msg += "`nWhile connected (up to 30 minutes), IT support can see your screen and run commands as you. You can end it at any time.`n`nAccept?"
  # no answer in 10 minutes counts as decline (6 = Yes). A pop-up that can't be shown is not a decline.
  try { $ans = (New-Object -ComObject WScript.Shell).Popup($msg, 600, 'IT support', 4 + 32 + 4096) }
  catch { Answer $a.id 'failed' $_.Exception.Message; exit 0 }
  if ($ans -ne 6) { Answer $a.id 'decline'; exit 0 }
  if (-not (Answer $a.id 'accept')) { exit 0 }   # too late: the request expired while the pop-up was open
  $script:Sid = $a.id
} elseif ($r.session) { $script:Sid = $r.session.id }   # a session already open (the helper restarted)
else { exit 0 }

# the window the person uses to disconnect; clicking OK ends the session
$endCmd = "(New-Object -ComObject WScript.Shell).Popup('IT support is connected to your computer. Click OK to end the session at any time.', 1800, 'IT support: connected - End session', 48 + 4096) | Out-Null"
$end = Start-Process "$env:WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe" -ArgumentList '-NoProfile', '-WindowStyle', 'Hidden', '-Command', $endCmd -PassThru
try {
  while ($true) {
    if ($end.HasExited) { Answer $script:Sid 'end'; break }
    try { $r = Poll } catch { Start-Sleep 5; continue }
    if (-not $r.session -or $r.session.id -ne $script:Sid) { break }   # the agent disconnected, or the time is up
    foreach ($c in @($r.commands)) {
      if ($c.type -eq 'screenshot') {
        try { Result $c.id 0 '' (Screenshot) } catch { Result $c.id 1 "Screenshot failed: $($_.Exception.Message)" }
        continue
      }
      $job = Start-Job -ScriptBlock { param($cmd) Set-Location $env:USERPROFILE; Invoke-Expression $cmd 2>&1 | Out-String -Width 200 } -ArgumentList $c.command
      if (Wait-Job $job -Timeout 120) { $out = (Receive-Job $job 2>&1 | Out-String); $code = if ($job.State -eq 'Failed') { 1 } else { 0 } }
      else { Stop-Job $job; $out = (Receive-Job $job 2>&1 | Out-String) + "`n(stopped after 2 minutes)"; $code = 124 }
      Remove-Job $job -Force
      if ($out.Length -gt 20000) { $out = $out.Substring(0, 20000) }
      Result $c.id $code $out
    }
    Start-Sleep 3
  }
} finally { if (-not $end.HasExited) { Stop-Process -Id $end.Id -Force -ErrorAction SilentlyContinue } }
