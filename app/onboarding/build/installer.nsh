; AHI's Start menu entry, on every install and update (electron-builder includes build/installer.nsh by itself):
; it skips the entry on an update when an earlier one was removed, and the field report (Windows) found none at all.
!macro customInstall
  ${ifNot} ${FileExists} "$newStartMenuLink"
    CreateShortCut "$newStartMenuLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
    ClearErrors
    WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
  ${endIf}
!macroend

; The owner's AHI home must never be deleted with the app. An update runs the OLD version's uninstaller, and that
; deletes the whole install folder (RMDir /r). The folder page adds "\AHI" to whatever is picked, so an app installed
; into "Desktop\My AI" lives in "Desktop\My AI\AHI", which is exactly where setup puts the owner's home.
; Install or update (here $INSTDIR is the earlier install's folder): if the owner's home is that folder, never run
; the old uninstaller. The new files go in over the old ones; the app's file names never meet the home's
; (AHI_OS, Personal, Work), and nothing of the owner's is touched.
!macro customInit
  ${if} ${FileExists} "$INSTDIR\AHI_OS\setup-owner.json"
    DeleteRegValue SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" UninstallString
    !ifdef UNINSTALL_REGISTRY_KEY_2
      DeleteRegValue SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY_2}" UninstallString
    !endif
  ${endIf}
!macroend
; Uninstall from Settings: refuse rather than delete the owner's home with the app.
!macro customUnInit
  ${if} ${FileExists} "$INSTDIR\AHI_OS\setup-owner.json"
    MessageBox MB_OK|MB_ICONSTOP "Your AHI folder is inside the folder AHI is installed in ($INSTDIR), so removing AHI would delete your files. Nothing was removed. Move your AHI folder somewhere else first." /SD IDOK
    Quit
  ${endIf}
!macroend
