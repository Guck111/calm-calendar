; Tauri's uninstaller keeps the install folder and the installer language in the registry unless the app data is
; deleted too, and an MSI installed later would take that folder. An update keeps them for the version it installs.
; The key goes only when nothing else is left in it: the MSI keeps its own values there.
!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    DeleteRegValue SHCTX "${MANUPRODUCTKEY}" ""
    DeleteRegValue HKCU "${MANUPRODUCTKEY}" "Installer Language"
    DeleteRegKey /ifempty SHCTX "${MANUPRODUCTKEY}"
    DeleteRegKey /ifempty SHCTX "${MANUKEY}"
  ${EndIf}
!macroend
