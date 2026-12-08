; An .msi installed after the .exe goes to its own folder (src-tauri/wix/install-dir.wxs), so both copies can live side
; by side and share the autostart entry, the settings folders and HKCU\${MANUPRODUCTKEY}, where the .msi keeps its
; InstallDir. Tauri's uninstaller of the .exe removes the autostart entry, and with "Delete the application data" ticked
; (or /DELETEAPPDATA) the whole key and the settings folders: the hooks keep what still belongs to the .msi copy.
; The autostart entry read before the uninstall. A Var, declared out here: the hooks go inside Section Uninstall, and the
; template's macros between the two hooks overwrite the registers
Var CalmAutostart

; While the .msi copy is installed, the shared data and the key stay. Its InstallDir alone is not enough: the value stays
; in the HKCU of this person when another person of the computer removes the .msi, installed for all of them. The
; checkbox is Tauri's and stays on its page, so a person who ticked it is told why nothing was deleted. In English, as
; the whole uninstaller: tauri.conf.json names no languages, and Tauri's default is English only
!macro NSIS_HOOK_PREUNINSTALL
  ReadRegStr $CalmAutostart HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCTNAME}"
  ReadRegStr $R0 HKCU "${MANUPRODUCTKEY}" "InstallDir"
  StrCpy $R1 $R0 "" -1
  ${If} $R1 == "\"
    StrCpy $R0 $R0 -1
  ${EndIf}
  ${If} $UpdateMode <> 1
  ${AndIf} $R0 != ""
  ${AndIf} ${FileExists} "$R0\${MAINBINARYNAME}.exe"
    ${If} $DeleteAppDataCheckboxState = 1
    ${AndIf} $PassiveMode <> 1
      MessageBox MB_OK|MB_ICONINFORMATION "The application data were kept: ${PRODUCTNAME} is also installed in $R0 and uses them." /SD IDOK
    ${EndIf}
    StrCpy $DeleteAppDataCheckboxState 0
  ${EndIf}
!macroend

; Tauri's uninstaller keeps the install folder and the installer language in the registry unless the app data is
; deleted too, and an MSI installed later would take that folder. An update keeps them for the version it installs.
; The key goes only when nothing else is left in it: the MSI keeps its own values there.
; An autostart entry that starts another copy, not the one being removed, is put back. The path in it starts with a
; quote since 0.19.2 and without one before (auto-launch 0.6.0)
!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    DeleteRegValue SHCTX "${MANUPRODUCTKEY}" ""
    DeleteRegValue HKCU "${MANUPRODUCTKEY}" "Installer Language"
    DeleteRegKey /ifempty SHCTX "${MANUPRODUCTKEY}"
    DeleteRegKey /ifempty SHCTX "${MANUKEY}"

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
