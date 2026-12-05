# Installs the Virtual IT Team device helper on Windows. Push from Intune (or any MDM) as SYSTEM:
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
# only admins and SYSTEM can change the helper; signed-in people can read and run it
icacls $Dir /inheritance:r /grant:r 'SYSTEM:(OI)(CI)F' 'Administrators:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' | Out-Null

# runs as whoever is signed in, every minute (one at a time)
$ps = "$env:WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe"
$act = New-ScheduledTaskAction -Execute $ps -Argument "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$Dir\vit-helper.ps1`""
# two triggers: every minute from now on (people already signed in when it's installed), and at each sign-in
$every = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 1)
$trg = @($every, (New-ScheduledTaskTrigger -AtLogOn)); $trg[1].Repetition = $every.Repetition
$set = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 30) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName 'VIT Helper' -Action $act -Trigger $trg -Settings $set -Principal (New-ScheduledTaskPrincipal -GroupId 'S-1-5-32-545' -RunLevel Limited) -Force | Out-Null

# Office quick repair needs admin rights: a SYSTEM task that runs only that, which signed-in people may start
$c2r = "$env:CommonProgramFiles\microsoft shared\ClickToRun\OfficeClickToRun.exe"
$rep = New-ScheduledTaskAction -Execute $c2r -Argument 'scenario=Repair platform=x64 culture=en-us RepairType=QuickRepair forceappshutdown=True DisplayLevel=False'
Register-ScheduledTask -TaskName 'VIT Helper Office Repair' -Action $rep -Principal (New-ScheduledTaskPrincipal -UserId 'SYSTEM' -RunLevel Highest) -Force | Out-Null
$svc = New-Object -ComObject Schedule.Service; $svc.Connect()
$svc.GetFolder('\').GetTask('VIT Helper Office Repair').SetSecurityDescriptor('D:(A;;FA;;;SY)(A;;FA;;;BA)(A;;GRGX;;;AU)', 0)
Start-ScheduledTask -TaskName 'VIT Helper' -ErrorAction SilentlyContinue
'Virtual IT Team device helper installed'
