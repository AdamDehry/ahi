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

; One registry hive (HKCU = installed for this user, HKLM = for everyone): if its earlier install's folder holds an
; AHI home, drop that install's UninstallString, so electron-builder's uninstallOldVersion finds no old uninstaller
; to run (it returns early when the value is empty). Read from the registry, not $INSTDIR: the install-mode page
; that comes after .onInit can switch hives, and the uninstaller that runs is the final hive's.
!macro ahiKeepHomeIn ROOT
  ReadRegStr $R9 ${ROOT} "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${if} $R9 != ""
  ${andIf} ${FileExists} "$R9\AHI_OS\setup-owner.json"
    DeleteRegValue ${ROOT} "${UNINSTALL_REGISTRY_KEY}" UninstallString
    !ifdef UNINSTALL_REGISTRY_KEY_2
      DeleteRegValue ${ROOT} "${UNINSTALL_REGISTRY_KEY_2}" UninstallString
    !endif
  ${endIf}
!macroend
!macro customInit
  Push $R9
  !insertmacro ahiKeepHomeIn HKCU
  !insertmacro ahiKeepHomeIn HKLM
  Pop $R9
!macroend

; Runs where electron-builder checks the old uninstaller's result: after the app (and its server) were closed, before
; the new files are copied. Defining this macro replaces electron-builder's own check, so that check comes first,
; word for word (test/upgrade.test.cjs compares it with the installed template). Then, when the old uninstaller was
; skipped because the owner's home is the install folder, the app's own code folders are emptied so no file the new
; version dropped can load (resources holds app.asar, app.asar.unpacked, the server, the seed and the bundled Node).
; Only folders the app made: never AHI_OS, Personal, Work or anything else the owner keeps there.
!macro customUnInstallCheck
  IfErrors 0 +3
  DetailPrint `Uninstall was not successful. Not able to launch uninstaller!`
  Return

  ${if} $R0 != 0
    MessageBox MB_OK|MB_ICONEXCLAMATION "$(uninstallFailed): $R0"
    DetailPrint `Uninstall was not successful. Uninstaller error code: $R0.`
    SetErrorLevel 2
    Quit
  ${endif}

  ${if} ${FileExists} "$INSTDIR\AHI_OS\setup-owner.json"
  ${andIf} ${FileExists} "$INSTDIR\resources\app.asar"
    DetailPrint `Your AHI folder is here: replacing only the app's own files.`
    RMDir /r "$INSTDIR\resources"
    RMDir /r "$INSTDIR\locales"
  ${endIf}
!macroend

; Uninstall from Settings: refuse rather than delete the owner's home with the app.
!macro customUnInit
  ${if} ${FileExists} "$INSTDIR\AHI_OS\setup-owner.json"
    MessageBox MB_OK|MB_ICONSTOP "Your AHI folder is inside the folder AHI is installed in ($INSTDIR), so removing AHI would delete your files. Nothing was removed. Move your AHI folder somewhere else first.$\r$\n$\r$\nתיקיית ה-AHI שלכם נמצאת בתוך התיקייה שבה AHI מותקנת ($INSTDIR), ולכן הסרת AHI הייתה מוחקת את הקבצים שלכם. שום דבר לא הוסר. העבירו קודם את תיקיית ה-AHI שלכם למקום אחר." /SD IDOK
    Quit
  ${endIf}
!macroend
