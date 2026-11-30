; NSIS installer hooks for In Game Tracker
; Included before MUI_PAGE_WELCOME in Tauri v2's NSIS template.

Var IgtCpuHelperCheckbox
Var IgtInstallCpuHelper

!define IGT_REG_KEY "Software\igt\In Game Tracker"
!define MUI_HEADERIMAGE_RIGHT

; Attach an explicit opt-in/opt-out checkbox (checked by default) onto the Welcome page
; so gamers playing strict kernel anti-cheat titles (e.g. Valorant / Riot Vanguard)
; can opt out of PawnIO + CPU Temperature Helper right during setup.
!define MUI_PAGE_CUSTOMFUNCTION_SHOW IgtWelcomeShow
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE IgtWelcomeLeave

Function IgtWelcomeShow
  ${NSD_CreateCheckbox} 120u 138u 195u 44u "Install CPU Temperature Helper && PawnIO driver (uncheck if using strict kernel anti-cheat like Valorant)"
  Pop $IgtCpuHelperCheckbox
  ${NSD_AddStyle} $IgtCpuHelperCheckbox ${BS_MULTILINE}
  ; Explicit Welcome-page colors: hooks.nsh is included before MUI_PAGE_WELCOME defines MUI_TEXTCOLOR/MUI_BGCOLOR,
  ; so referencing those macros here expands to undefined strings (parsed as 0x000000 black-on-black).
  SetCtlColors $IgtCpuHelperCheckbox "000000" "FFFFFF"

  ; Respect previous choice on reinstall/upgrade; default to checked on fresh install
  ReadRegStr $0 HKLM "${IGT_REG_KEY}" "InstallCpuHelper"
  ${If} $0 == "0"
    ${NSD_Uncheck} $IgtCpuHelperCheckbox
    StrCpy $IgtInstallCpuHelper "0"
  ${Else}
    ${NSD_Check} $IgtCpuHelperCheckbox
    StrCpy $IgtInstallCpuHelper "1"
  ${EndIf}
FunctionEnd

Function IgtWelcomeLeave
  ${NSD_GetState} $IgtCpuHelperCheckbox $0
  ${If} $0 == ${BST_CHECKED}
    StrCpy $IgtInstallCpuHelper "1"
  ${Else}
    StrCpy $IgtInstallCpuHelper "0"
  ${EndIf}
FunctionEnd

!macro NSIS_HOOK_PREINSTALL
  ; Resolve choice during passive/silent auto-updates when the Welcome page is skipped
  ${If} $IgtInstallCpuHelper == ""
    ReadRegStr $0 HKLM "${IGT_REG_KEY}" "InstallCpuHelper"
    ${If} $0 == "0"
      StrCpy $IgtInstallCpuHelper "0"
    ${Else}
      StrCpy $IgtInstallCpuHelper "1"
    ${EndIf}
  ${EndIf}

  ; Stop running helper/background service before overwriting binaries during install/upgrade
  nsExec::Exec 'schtasks /End /TN "IGT Sensor Helper"'
  nsExec::Exec 'taskkill /F /IM igt-sensor.exe'
  nsExec::Exec 'taskkill /F /IM PresentMon.exe'
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; Persist user's CPU Helper preference so the app & future upgrades respect it
  WriteRegStr HKLM "${IGT_REG_KEY}" "InstallCpuHelper" "$IgtInstallCpuHelper"

  ; Add the interactive desktop user (not just the UAC admin account) to Performance Log Users
  ; (SID S-1-5-32-559, locale-independent). Uses 64-bit PowerShell via sysnative when available
  ; so Add-LocalGroupMember works even for >20-char or Microsoft account usernames.
  nsExec::Exec "powershell.exe -NoProfile -WindowStyle Hidden -Command $\"$$ps64 = Join-Path $$env:SystemRoot 'sysnative\WindowsPowerShell\v1.0\powershell.exe'; $$exe = if (Test-Path $$ps64) { $$ps64 } else { 'powershell.exe' }; & $$exe -NoProfile -WindowStyle Hidden -Command { $$sid = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-32-559'); $$grp = $$sid.Translate([System.Security.Principal.NTAccount]).Value.Split('\')[-1]; $$target = (Get-CimInstance Win32_ComputerSystem -ErrorAction SilentlyContinue).UserName; if (-not $$target) { $$target = $$env:USERNAME }; try { Add-LocalGroupMember -Group $$grp -Member $$target -ErrorAction Stop } catch { $$short = $$target.Split('\')[-1]; & net.exe localgroup $$grp $$short /add 2>$$null }; exit 0 }; exit 0$\""

  ${If} $IgtInstallCpuHelper == "1"
    ; Detect whether PawnIO was already installed prior to IGT so uninstall only removes it if IGT installed it
    SetRegView 64
    ReadRegStr $1 HKLM "SYSTEM\CurrentControlSet\Services\PawnIO" "ImagePath"
    SetRegView lastused

    ${If} ${FileExists} "$INSTDIR\binaries\PawnIO_setup.exe"
      nsExec::Exec '"$INSTDIR\binaries\PawnIO_setup.exe" -install -silent'
      ${If} $1 == ""
        WriteRegStr HKLM "${IGT_REG_KEY}" "PawnIOInstalledByIGT" "1"
      ${EndIf}
    ${EndIf}

    ; Register and start the read-only Named Pipe CPU Temp helper ONLY when $INSTDIR resolves
    ; strictly inside 64-bit Program Files (admin-only write ACL), preventing Local Privilege Escalation
    ; if a user selects a custom user-writable directory. Pass $INSTDIR via environment variable to
    ; eliminate all PowerShell quoting/escaping issues.
    ${If} ${FileExists} "$INSTDIR\binaries\igt-sensor.exe"
      System::Call 'Kernel32::SetEnvironmentVariable(t, t) i ("IGT_INSTDIR", "$INSTDIR")'
      nsExec::Exec "powershell.exe -NoProfile -WindowStyle Hidden -Command $\"$$pfRoot = if ($$env:ProgramW6432) { $$env:ProgramW6432 } else { $$env:ProgramFiles }; $$pf = [System.IO.Path]::GetFullPath($$pfRoot).TrimEnd('\') + '\'; $$exe = [System.IO.Path]::GetFullPath((Join-Path $$env:IGT_INSTDIR 'binaries\igt-sensor.exe')); if ($$exe.StartsWith($$pf, [System.StringComparison]::OrdinalIgnoreCase) -and (Test-Path -LiteralPath $$exe)) { $$a = New-ScheduledTaskAction -Execute $$exe -Argument '--pipe'; $$t = New-ScheduledTaskTrigger -AtLogOn; $$p = New-ScheduledTaskPrincipal -UserId 'NT AUTHORITY\SYSTEM' -LogonType ServiceAccount -RunLevel Highest; $$s = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew; Register-ScheduledTask -TaskName 'IGT Sensor Helper' -Action $$a -Trigger $$t -Principal $$p -Settings $$s -Force | Out-Null; Start-ScheduledTask -TaskName 'IGT Sensor Helper' -ErrorAction SilentlyContinue } else { Unregister-ScheduledTask -TaskName 'IGT Sensor Helper' -Confirm:$$false -ErrorAction SilentlyContinue }; exit 0$\""
    ${EndIf}
  ${Else}
    ; User opted out: ensure no IGT Sensor Helper Scheduled Task remains active
    nsExec::Exec 'schtasks /End /TN "IGT Sensor Helper"'
    nsExec::Exec 'schtasks /Delete /TN "IGT Sensor Helper" /F'
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; Clean up background helpers and any Scheduled Task on uninstall
  nsExec::Exec 'schtasks /End /TN "IGT Sensor Helper"'
  nsExec::Exec 'schtasks /Delete /TN "IGT Sensor Helper" /F'
  nsExec::Exec 'taskkill /F /IM igt-sensor.exe'
  nsExec::Exec 'taskkill /F /IM PresentMon.exe'

  ; Uninstall PawnIO kernel driver cleanly ONLY if IGT was the installer that added it
  ReadRegStr $0 HKLM "${IGT_REG_KEY}" "PawnIOInstalledByIGT"
  ${If} $0 == "1"
    ${If} ${FileExists} "$INSTDIR\binaries\PawnIO_setup.exe"
      nsExec::Exec '"$INSTDIR\binaries\PawnIO_setup.exe" -uninstall -silent'
    ${EndIf}
  ${EndIf}

  DeleteRegValue HKLM "${IGT_REG_KEY}" "PawnIOInstalledByIGT"
  DeleteRegValue HKLM "${IGT_REG_KEY}" "InstallCpuHelper"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "In Game Tracker"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "IGT - In Game Tracker"
!macroend
