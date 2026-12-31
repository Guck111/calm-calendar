; An .msi installed after the .exe goes to its own folder (src-tauri/wix/install-dir.wxs), so both copies can live side
; by side and share the autostart entry, the settings folders and, with an .msi of Tauri CLI 2.13.0 or earlier,
; HKCU\${MANUPRODUCTKEY}, where that .msi keeps its InstallDir (a later one keeps it in HKLM). Tauri's uninstaller of
; the .exe removes the autostart entry, and with "Delete the application data" ticked (or /DELETEAPPDATA) the whole key
; and the settings folders: the hooks keep what still belongs to the .msi copy.
; The autostart entry read before the uninstall. A Var, declared out here: the hooks go inside Section Uninstall, and the
; template's macros between the two hooks overwrite the registers
Var CalmAutostart

; Puts the folder of the .msi copy into $R0 if the InstallDir in this root names one with the app in it
!macro CALM_FIND_MSI_COPY ROOT
  ReadRegStr $R1 ${ROOT} "${MANUPRODUCTKEY}" "InstallDir"
  StrCpy $R2 $R1 "" -1
  ${If} $R2 == "\"
    StrCpy $R1 $R1 -1
  ${EndIf}
  ${If} $R1 != ""
  ${AndIf} ${FileExists} "$R1\${MAINBINARYNAME}.exe"
    StrCpy $R0 $R1
  ${EndIf}
!macroend

; While the .msi copy is installed, the shared data and the key stay. Its InstallDir alone is not enough: the value in
; HKCU stays there when another person of the computer updates or removes the .msi, installed for all of them. The
; checkbox is Tauri's and stays on its page, so a person who ticked it is told why nothing was deleted. In English, as
; the whole uninstaller: tauri.conf.json names no languages, and Tauri's default is English only
!macro NSIS_HOOK_PREUNINSTALL
  ReadRegStr $CalmAutostart HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCTNAME}"
  StrCpy $R0 ""
  !insertmacro CALM_FIND_MSI_COPY HKCU
  !insertmacro CALM_FIND_MSI_COPY HKLM
  ${If} $UpdateMode <> 1
  ${AndIf} $R0 != ""
    ${If} $DeleteAppDataCheckboxState = 1
    ${AndIf} $PassiveMode <> 1
      MessageBox MB_OK|MB_ICONINFORMATION "The application data were kept: ${PRODUCTNAME} is also installed in $R0 and uses them." /SD IDOK
    ${EndIf}
    StrCpy $DeleteAppDataCheckboxState 0
  ${EndIf}
!macroend

; Tauri's uninstaller keeps the install folder and the installer language in the registry unless the app data is
; deleted too, and an MSI installed later would take that folder. An update leaves them: the version it installs writes
; the folder there again, and finds its own by UninstallString (by this value before Tauri CLI 2.13.1).
; The key goes only when nothing else is left in it: an MSI of Tauri CLI 2.13.0 or earlier keeps its own values there.
; The link of the notifications goes when it starts this copy; the .msi copy has one of its own (src-tauri/src/link.rs).
; An autostart entry that starts another copy, not the one being removed, is put back. The path in it starts with a
; quote since 0.19.2 and without one before (auto-launch 0.6.0)
!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    DeleteRegValue SHCTX "${MANUPRODUCTKEY}" ""
    DeleteRegValue HKCU "${MANUPRODUCTKEY}" "Installer Language"
    DeleteRegKey /ifempty SHCTX "${MANUPRODUCTKEY}"
    DeleteRegKey /ifempty SHCTX "${MANUKEY}"

    ReadRegStr $R0 HKCU "Software\Classes\calmcalendar\shell\open\command" ""
    ${If} $R0 == '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'
      DeleteRegKey HKCU "Software\Classes\calmcalendar"
    ${EndIf}

    StrCpy $R0 '"$INSTDIR\'
    StrLen $R1 $R0
    StrCpy $R1 $CalmAutostart $R1
    StrCpy $R2 '$INSTDIR\'
    StrLen $R3 $R2
    StrCpy $R3 $CalmAutostart $R3
    ${If} $CalmAutostart != ""
    ${AndIf} $R1 != $R0
    ${AndIf} $R3 != $R2
      WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCTNAME}" $CalmAutostart
    ${EndIf}
  ${EndIf}
!macroend
