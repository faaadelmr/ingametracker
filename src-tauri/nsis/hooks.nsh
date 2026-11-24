; NSIS installer hooks for In Game Tracker

!macro NSIS_HOOK_PREINSTALL
  ; Stop running helper/background service before overwriting binaries during install/upgrade
  nsExec::Exec 'schtasks /End /TN "IGT Sensor Helper"'
  nsExec::Exec 'taskkill /F /IM igt-sensor.exe'
  nsExec::Exec 'taskkill /F /IM PresentMon.exe'
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; Install PawnIO (open-source, Microsoft WHQL-signed driver used by LibreHardwareMonitor 0.9.6+)
  ; silently while the perMachine installer already has Administrator elevation.
  ; Replaces legacy WinRing0 so Windows Defender does not flag the sensor helper.
  IfFileExists "$INSTDIR\binaries\PawnIO_setup.exe" 0 +2
    nsExec::Exec '"$INSTDIR\binaries\PawnIO_setup.exe" -install -silent'
  ; Automatically add the installing user to Performance Log Users (SID S-1-5-32-559, locale-independent).
  ; Uses net.exe (not Add-LocalGroupMember) because NSIS is 32-bit WOW64 where the 64-bit LocalAccounts module is unavailable.
  nsExec::Exec "powershell.exe -NoProfile -WindowStyle Hidden -Command $\"$$sid = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-32-559'); $$grp = $$sid.Translate([System.Security.Principal.NTAccount]).Value.Split('\')[-1]; & net.exe localgroup $$grp $$env:USERNAME /add 2>$$null; exit 0$\""
  ; Automatically register and start the read-only Named Pipe CPU Temp helper in Program Files
  ; so CPU temperatures work out-of-the-box without a second UAC prompt (user can disable anytime in Settings).
  IfFileExists "$INSTDIR\binaries\igt-sensor.exe" 0 +2
    nsExec::Exec "powershell.exe -NoProfile -WindowStyle Hidden -Command $\"$$a = New-ScheduledTaskAction -Execute '$INSTDIR\binaries\igt-sensor.exe' -Argument '--pipe'; $$t = New-ScheduledTaskTrigger -AtLogOn; $$p = New-ScheduledTaskPrincipal -UserId 'NT AUTHORITY\SYSTEM' -LogonType ServiceAccount -RunLevel Highest; $$s = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew; Register-ScheduledTask -TaskName 'IGT Sensor Helper' -Action $$a -Trigger $$t -Principal $$p -Settings $$s -Force | Out-Null; Start-ScheduledTask -TaskName 'IGT Sensor Helper' -ErrorAction SilentlyContinue; exit 0$\""
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; Clean up background helpers and any Scheduled Task on uninstall
  nsExec::Exec 'schtasks /End /TN "IGT Sensor Helper"'
  nsExec::Exec 'schtasks /Delete /TN "IGT Sensor Helper" /F'
  nsExec::Exec 'taskkill /F /IM igt-sensor.exe'
  nsExec::Exec 'taskkill /F /IM PresentMon.exe'
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "In Game Tracker"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "IGT - In Game Tracker"
!macroend
