; An .msi installed after the .exe goes to its own folder (src-tauri/wix/install-dir.wxs), so both copies can live side
; by side and share the autostart entry, the settings folders and HKCU\${MANUPRODUCTKEY}, where the .msi keeps its
; InstallDir. Tauri's uninstaller of the .exe removes the autostart entry, and with "Delete the application data" ticked
; (or /DELETEAPPDATA) the whole key and the settings folders: the hooks keep what still belongs to the .msi copy.
; The autostart entry read before the uninstall. A Var, declared out here: the hooks go inside Section Uninstall, and the
; template's macros between the two hooks overwrite the registers
Var CalmAutostart

; While the .msi copy is installed (its InstallDir is in the key), the shared data and the key stay
!macro NSIS_HOOK_PREUNINSTALL
  ReadRegStr $CalmAutostart HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCTNAME}"
  ReadRegStr $R0 HKCU "${MANUPRODUCTKEY}" "InstallDir"
  ${If} $UpdateMode <> 1
  ${AndIf} $R0 != ""
    StrCpy $DeleteAppDataCheckboxState 0
  ${EndIf}
!macroend

; Tauri's uninstaller keeps the install folder and the installer language in the registry unless the app data is
; deleted too, and an MSI installed later would take that folder. An update keeps them for the version it installs.
; The key goes only when nothing else is left in it: the MSI keeps its own values there.
; An autostart entry that starts another copy, not the one being removed, is put back
!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    DeleteRegValue SHCTX "${MANUPRODUCTKEY}" ""
    DeleteRegValue HKCU "${MANUPRODUCTKEY}" "Installer Language"
    DeleteRegKey /ifempty SHCTX "${MANUPRODUCTKEY}"
    DeleteRegKey /ifempty SHCTX "${MANUKEY}"

    StrCpy $R0 '"$INSTDIR\'
    StrLen $R1 $R0
    StrCpy $R1 $CalmAutostart $R1
    ${If} $CalmAutostart != ""
    ${AndIf} $R1 != $R0
      WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCTNAME}" $CalmAutostart
    ${EndIf}
  ${EndIf}
!macroend
