# Installs the Virtual IT Team remote support helper on Windows. Push from Intune (or any MDM) as SYSTEM:
#   $t='<enrolment token>'; $d='<email domain>'; iex ((iwr -UseBasicParsing '__VIT_URL__/device/install.ps1').Content)
$ErrorActionPreference = 'Stop'
if (-not $t) { throw 'Set $t to the enrolment token first' }
$Dir = "$env:ProgramData\VITHelper"
New-Item -ItemType Directory -Force -Path $Dir | Out-Null
$Helper = @'
__HELPER__
'@
Set-Content -Path "$Dir\vit-helper.ps1" -Value $Helper -Encoding UTF8
@{ url = '__VIT_URL__'; token = $t; domain = $d } | ConvertTo-Json | Set-Content -Path "$Dir\config.json" -Encoding UTF8
# the remote control add-on (screenshots, and clicks and typing once the person allows it), when the office has one
$arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
try {
  Invoke-WebRequest -UseBasicParsing "__VIT_URL__/device/drive/vit-drive-windows-$arch.exe" -OutFile "$Dir\vit-drive.exe.new"
  Move-Item "$Dir\vit-drive.exe.new" "$Dir\vit-drive.exe" -Force
  $sig = (Get-AuthenticodeSignature "$Dir\vit-drive.exe").Status
  if ($sig -ne 'Valid') { "Remote control add-on installed (not code-signed: sign vit-drive.exe with your certificate so antivirus trusts it, see REMOTE-SUPPORT.md)" }
} catch { Remove-Item "$Dir\vit-drive.exe.new" -ErrorAction SilentlyContinue; 'No remote control add-on on the office yet: remote sessions run commands only' }
# only admins and SYSTEM can change the helper; signed-in people can read and run it
icacls $Dir /inheritance:r /grant:r 'SYSTEM:(OI)(CI)F' 'Administrators:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' | Out-Null

# runs as whoever is signed in, every minute (one at a time)
$ps = "$env:WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe"
# started through a headless console host, so no window flashes on screen every minute
$act = New-ScheduledTaskAction -Execute "$env:WINDIR\System32\conhost.exe" -Argument "--headless `"$ps`" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$Dir\vit-helper.ps1`""
# two triggers: every minute from now on (people already signed in when it's installed), and at each sign-in
$every = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 1)
$trg = @($every, (New-ScheduledTaskTrigger -AtLogOn)); $trg[1].Repetition = $every.Repetition
$set = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 1) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName 'VIT Helper' -Action $act -Trigger $trg -Settings $set -Principal (New-ScheduledTaskPrincipal -GroupId 'S-1-5-32-545' -RunLevel Limited) -Force | Out-Null

Start-ScheduledTask -TaskName 'VIT Helper' -ErrorAction SilentlyContinue
'Virtual IT Team remote support helper installed'
