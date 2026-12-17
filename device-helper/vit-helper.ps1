# Remote support helper for Windows. Runs as the signed-in person (scheduled task, about every minute).
# Calls out to the office only; no ports are opened. When a helpdesk agent requests a remote session,
# the person is asked first. If they accept, the agent can run commands and see the screen (screenshots need
# vit-drive.exe, the remote control add-on), as this person (not admin), for up to 30 minutes; an "End session"
# window stays on screen to disconnect. With a second OK ("Allow" when IT asks to control the mouse and keyboard)
# the agent can also click and type through vit-drive (device-helper/drive/): the person's own mouse or keyboard
# pauses it, Esc twice stops it, and anything risky gets a countdown with Cancel first.
# Installed by install-windows.ps1 (pushed by Intune or another MDM).
$ErrorActionPreference = 'Stop'
$Version = '2.1.1'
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
function Poll { Api '/device/poll' @{ id = $Dev.id; key = $Dev.key; version = $Version; user = $user; in_session = [string]$script:Sid } }
# a request that already expired or ended on the office side is not an error here
function Answer($sid, $action, $err = '') { try { Api '/device/answer' @{ id = $Dev.id; key = $Dev.key; session = $sid; action = $action; error = [string]$err } | Out-Null; $true } catch { $false } }
function Result($cid, $exit, $output, $image = $null) {
  $b = @{ id = $Dev.id; key = $Dev.key; session = $script:Sid; command = $cid; exit = $exit; output = [string]$output }
  if ($image) { $b.image = $image }
  Api '/device/result' $b | Out-Null
}

try { $r = Poll } catch {
  # the office doesn't know this computer (any more), e.g. it was set up with another office before: join again at the next check-in
  if ($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -eq 401) { Move-Item $DevFile "$DevFile.old" -Force; exit 0 }
  throw
}
# a small window with two buttons and a timer (WScript.Shell's Popup timeout isn't reliable from PowerShell).
# Returns 'yes', 'no' or 'timeout'; throws if it can't be shown.
function Ask($msg, $title, $noText, $yesText, $seconds) {
  Add-Type -AssemblyName System.Windows.Forms, System.Drawing
  $form = New-Object System.Windows.Forms.Form -Property @{ Text = $title; TopMost = $true; StartPosition = 'CenterScreen'; FormBorderStyle = 'FixedDialog'; MaximizeBox = $false; MinimizeBox = $false; AutoSize = $true; AutoSizeMode = 'GrowAndShrink'; Padding = 16 }
  $panel = New-Object System.Windows.Forms.FlowLayoutPanel -Property @{ FlowDirection = 'TopDown'; AutoSize = $true }
  $panel.Controls.Add((New-Object System.Windows.Forms.Label -Property @{ Text = $msg; AutoSize = $true; MaximumSize = New-Object System.Drawing.Size 460, 0 }))
  $buttons = New-Object System.Windows.Forms.FlowLayoutPanel -Property @{ AutoSize = $true; Anchor = 'Right' }
  $yes = New-Object System.Windows.Forms.Button -Property @{ Text = $yesText; DialogResult = 'Yes'; AutoSize = $true }
  $no = New-Object System.Windows.Forms.Button -Property @{ Text = $noText; DialogResult = 'No'; AutoSize = $true }
  $buttons.Controls.AddRange(@($no, $yes)); $panel.Controls.Add($buttons); $form.Controls.Add($panel)
  $form.AcceptButton = $yes; $form.CancelButton = $no
  $script:timedOut = $false
  $timer = New-Object System.Windows.Forms.Timer -Property @{ Interval = [int]$seconds * 1000 }
  $timer.Add_Tick({ $timer.Stop(); $script:timedOut = $true; $form.DialogResult = 'Abort' }); $timer.Start()
  $ans = $form.ShowDialog(); $timer.Stop(); $form.Dispose()
  if ($script:timedOut) { 'timeout' } elseif ($ans -eq [System.Windows.Forms.DialogResult]::Yes) { 'yes' } else { 'no' }
}

if ($r.ask) {
  $a = $r.ask
  $msg = "IT support ($($a.by)) wants to connect to your computer to help with ticket $($a.ticket).`n"
  if ($a.reason) { $msg += "`nWhy: $($a.reason)`n" }
  $msg += "`nWhile connected (up to 30 minutes), IT support can see your screen and run commands on your computer as you. You can end it at any time."
  # no answer in 10 minutes counts as decline. A pop-up that can't be shown is not a decline.
  try { $ans = Ask $msg 'IT support' 'Decline' 'Accept' 600 } catch { Answer $a.id 'failed' $_.Exception.Message; exit 0 }
  if ($ans -ne 'yes') { Answer $a.id 'decline'; exit 0 }
  if (-not (Answer $a.id 'accept')) { exit 0 }   # too late: the request expired while the pop-up was open
  $script:Sid = $a.id
} elseif ($r.session) { $script:Sid = $r.session.id }   # a session already open (the helper restarted)
else { exit 0 }

# the window the person uses to disconnect; clicking OK ends the session
$endCmd = "(New-Object -ComObject WScript.Shell).Popup('IT support is connected to your computer. Click OK to end the session at any time.', 1800, 'IT support: connected - End session', 48 + 4096) | Out-Null"
$PS = "$env:WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe"
$end = Start-Process $PS -ArgumentList '-NoProfile', '-WindowStyle', 'Hidden', '-Command', $endCmd -PassThru

# remote control: vit-drive.exe, installed next to this script when the office has it
$Drive = Join-Path $env:ProgramData 'VITHelper\vit-drive.exe'
$DS = Join-Path $State 'drive'
Remove-Item $DS -Recurse -Force -ErrorAction SilentlyContinue; New-Item -ItemType Directory -Force -Path $DS | Out-Null
$script:Watch = $null; $script:Ctl = $null; $script:AskP = $null
function AgentNow { Set-Content -Path (Join-Path $DS 'agent') -Value ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) -NoNewline }
function StopControl {
  foreach ($p in @($script:Watch, $script:Ctl, $script:AskP)) { if ($p -and -not $p.HasExited) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue } }
  $script:Watch = $null; $script:Ctl = $null; $script:AskP = $null
  Remove-Item (Join-Path $DS 'stop'), (Join-Path $DS 'user'), (Join-Path $DS 'resume') -ErrorAction SilentlyContinue
}
# a small window in its own process (so checking in carries on), started without quoting trouble
function Background($code) {
  # worked out first: written straight into -ArgumentList, Windows PowerShell 5.1 reads [Convert]::... as text and the bytes as a second argument
  $enc = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($code))
  Start-Process $PS -ArgumentList '-NoProfile', '-WindowStyle', 'Hidden', '-EncodedCommand', $enc -PassThru
}
function Shot($f) {
  if (-not (Test-Path $Drive)) { return 'Screenshots need the remote control add-on (vit-drive.exe), which this computer does not have yet.' }
  $o = & $Drive screenshot $f 1600 2>&1 | Out-String
  if ((Test-Path $f) -and $o -notmatch '"error"') { return $null }
  return "Screenshot failed: $o"
}
try {
  while ($true) {
    if ($end.HasExited) { Answer $script:Sid 'end'; break }
    try { $r = Poll } catch { Start-Sleep 5; continue }
    if (-not $r.session -or $r.session.id -ne $script:Sid) { break }   # the agent disconnected, or the time is up
    # remote control: Esc twice, or closing its window, takes it back
    if ($script:Watch -and ((Test-Path (Join-Path $DS 'stop')) -or ($script:Ctl -and $script:Ctl.HasExited))) { StopControl; Answer $script:Sid 'control_stop' | Out-Null }
    $rf = Join-Path $DS 'resume'
    if (Test-Path $rf) {
      if ((Get-Content $rf -Raw).Trim() -eq 'carry') { AgentNow; Answer $script:Sid 'control_resume' | Out-Null } else { StopControl; Answer $script:Sid 'control_stop' | Out-Null }
      Remove-Item $rf -ErrorAction SilentlyContinue; $script:AskP = $null
    }
    foreach ($c in @($r.commands)) {
      if ($c.type -eq 'screenshot') {
        $f = Join-Path $State 'screen.jpg'; Remove-Item $f -ErrorAction SilentlyContinue
        $fail = Shot $f
        if ($fail) { Result $c.id 1 $fail } else { Result $c.id 0 '' ([Convert]::ToBase64String([IO.File]::ReadAllBytes($f))) }
        Remove-Item $f -ErrorAction SilentlyContinue
        continue
      }
      if ($c.type -eq 'control') {
        if (-not (Test-Path $Drive)) { Answer $script:Sid 'control_failed' "remote control isn't installed on this computer (vit-drive.exe; see REMOTE-SUPPORT.md)" | Out-Null }
        else {
          $why = if ($c.payload.reason) { "`n`nWhy: $($c.payload.reason)" } else { '' }
          $msg = "IT support wants to control your mouse and keyboard.$why`n`nYou'll see the pointer move. Moving your own mouse or typing pauses IT support; press Esc twice to stop it. Anything that sends, deletes, pays, installs or restarts asks you first."
          try { $ans = Ask $msg 'IT support' 'Deny' 'Allow' 110 } catch { $ans = 'failed' }
          if ($ans -eq 'yes') {
            StopControl; AgentNow
            $script:Watch = Start-Process $Drive -ArgumentList 'watch', "`"$DS`"" -WindowStyle Hidden -PassThru
            Start-Sleep 1
            if ($script:Watch.HasExited) {
              # without the watcher the person's own mouse couldn't pause IT support: no control
              $script:Watch = $null; Answer $script:Sid 'control_failed' "couldn't watch the keyboard and mouse, so the person couldn't pause IT support" | Out-Null
              Result $c.id 0 'asked'; continue
            }
            $script:Ctl = Background "(New-Object -ComObject WScript.Shell).Popup('IT support is controlling your mouse and keyboard. Move your mouse to pause it, or click OK to stop remote control.', 1800, 'IT support: remote control - Stop control', 48 + 4096) | Out-Null"
            Answer $script:Sid 'control_allow' | Out-Null
          } elseif ($ans -eq 'failed') { Answer $script:Sid 'control_failed' "the question couldn't be shown on screen" | Out-Null }
          else { Answer $script:Sid 'control_decline' | Out-Null }
        }
        Result $c.id 0 'asked'
        continue
      }
      if ($c.type -eq 'action') {
        $jf = Join-Path $DS 'action.json'
        $c.payload | ConvertTo-Json -Compress -Depth 5 | Set-Content -Path $jf -Encoding UTF8
        if (-not $script:Watch) { $out = '{"stopped":true}' }
        else {
          $out = (& $Drive do "@$jf" --state $DS 2>&1 | Out-String).Trim()
          $o = try { $out | ConvertFrom-Json } catch { $null }
          if ($o.needs_ok) {
            # risky: a countdown with Cancel. No answer in 10 seconds lets it go ahead (the person is watching).
            $ans = try { Ask "IT support is about to $($o.why).`n`nIt goes ahead in 10 seconds unless you click Cancel." 'IT support' 'Cancel' 'Go ahead' 10 } catch { 'no' }
            AgentNow   # clicking in this window isn't taking over
            if ($ans -eq 'no') { $out = (@{ cancelled = $true; why = [string]$o.why } | ConvertTo-Json -Compress) }
            else { $out = (& $Drive do "@$jf" --state $DS --confirmed 2>&1 | Out-String).Trim() }
            $o = try { $out | ConvertFrom-Json } catch { $null }
          }
          if ($o.paused -and -not $script:AskP) {
            Answer $script:Sid 'control_pause' | Out-Null
            $rf = (Join-Path $DS 'resume') -replace "'", "''"
            $script:AskP = Background "`$a = (New-Object -ComObject WScript.Shell).Popup('You used your mouse or keyboard, so IT support paused. Let IT support carry on controlling your mouse and keyboard?', 600, 'IT support: paused', 4 + 32 + 4096); Set-Content -Path '$rf' -Value (`$(if (`$a -eq 6) { 'carry' } else { 'stop' }))"
          }
          if ($o.stopped) { StopControl; Answer $script:Sid 'control_stop' | Out-Null }
        }
        $img = $null
        if ($o.ok -and $c.payload.shot) {
          Start-Sleep -Milliseconds 600
          $f = Join-Path $State 'after.jpg'; Remove-Item $f -ErrorAction SilentlyContinue
          if (-not (Shot $f)) { $img = [Convert]::ToBase64String([IO.File]::ReadAllBytes($f)) }
          Remove-Item $f -ErrorAction SilentlyContinue
        }
        Result $c.id 0 $out $img
        Remove-Item $jf -ErrorAction SilentlyContinue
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
} finally { StopControl; if (-not $end.HasExited) { Stop-Process -Id $end.Id -Force -ErrorAction SilentlyContinue } }
