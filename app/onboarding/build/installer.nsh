; AHI's own additions to electron-builder's NSIS installer (electron-builder includes build/installer.nsh by itself,
; BEFORE its own template: so everything here is a macro, expanded where the template inserts it).

; AHI's Start menu entry, on every install and update: it skips the entry on an update when an earlier one was
; removed, and the field report (Windows) found none at all.
!macro customInstall
  ${ifNot} ${FileExists} "$newStartMenuLink"
    CreateShortCut "$newStartMenuLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
    ClearErrors
    WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
  ${endIf}
!macroend

; ---------------------------------------------------------------------------------------------------------------
; The owner's AHI home must never be deleted with the app.
;
; electron-builder removes an install with RMDir /r on the whole install folder: the old version's uninstaller does
; it on every update, and so does uninstalling. Up to 0.2.5 the install folder could be chosen, and setup could put a
; home inside it ("Desktop\My AI" became "Desktop\My AI\AHI", or a home deeper down). From 0.2.6 the folder can no
; longer be chosen (package.json nsis.allowToChangeInstallationDirectory: false). For installs made before that:
; wherever an install folder holds a home at any depth (a setup marker, searched 5 folders deep), only the app's own
; files are removed, by name, never the folder. Checked at the moment of removal, in the installer and the
; uninstaller alike.
; ---------------------------------------------------------------------------------------------------------------

; The app's own files, by name (Electron's and AHI's). Nothing else is ever removed from such a folder.
!macro ahiRemoveAppFiles DIR
  RMDir /r "${DIR}\resources"
  RMDir /r "${DIR}\locales"
  Delete "${DIR}\AHI.exe"
  Delete "${DIR}\AHI Setup.exe"
  Delete "${DIR}\Uninstall AHI.exe"
  Delete "${DIR}\Uninstall AHI Setup.exe"
  Delete "${DIR}\uninstallerIcon.ico"
  Delete "${DIR}\*.pak"
  Delete "${DIR}\*.dll"
  Delete "${DIR}\icudtl.dat"
  Delete "${DIR}\snapshot_blob.bin"
  Delete "${DIR}\v8_context_snapshot.bin"
  Delete "${DIR}\vk_swiftshader_icd.json"
  Delete "${DIR}\LICENSE.electron.txt"
  Delete "${DIR}\LICENSES.chromium.html"
!macroend

; $R0 = "1" if any of the app's code is still there (a file in use): then nothing new is laid over the remains.
!macro ahiAppFilesLeft DIR
  StrCpy $R0 ""
  ${If} ${FileExists} "${DIR}\resources\*.*"
  ${OrIf} ${FileExists} "${DIR}\locales\*.*"
  ${OrIf} ${FileExists} "${DIR}\*.dll"
  ${OrIf} ${FileExists} "${DIR}\*.pak"
  ${OrIf} ${FileExists} "${DIR}\AHI.exe"
  ${OrIf} ${FileExists} "${DIR}\AHI Setup.exe"
    StrCpy $R0 "1"
  ${EndIf}
!macroend

; A file is in use: say so, in English and Hebrew.
!macro ahiFilesInUse DIR
  MessageBox MB_OK|MB_ICONSTOP "AHI could not remove its own files in ${DIR} because one is in use. Nothing of yours was touched. Quit AHI (right-click its icon by the clock, then Quit AHI) and run this again.$\r$\n$\r$\nAHI לא הצליחה להסיר את הקבצים שלה ב-${DIR} כי אחד מהם בשימוש. לא נגענו בשום דבר שלכם. צאו מ-AHI (לחיצה ימנית על הסמל שליד השעון, ואז יציאה) והפעילו את זה שוב." /SD IDOK
!macroend

; Push DIR, Push DEPTH, Call [un.]ahiHomeUnder: $R0 = "1" when an AHI home (setup's .ahi-setup-claim or
; AHI_OS\setup-owner.json) is in DIR or up to DEPTH folders below it. Other registers are kept.
!macro ahiHomeUnderFunction PREFIX
  Function ${PREFIX}ahiHomeUnder
    Exch $R1
    Exch
    Exch $R2
    Push $R3
    Push $R4
    Push $R5
    StrCpy $R0 ""
    ${If} ${FileExists} "$R2\.ahi-setup-claim"
    ${OrIf} ${FileExists} "$R2\AHI_OS\setup-owner.json"
      StrCpy $R0 "1"
    ${ElseIf} $R1 > 0
      IntOp $R5 $R1 - 1
      FindFirst $R3 $R4 "$R2\*.*"
      ${DoWhile} $R4 != ""
        ${If} $R4 != "."
        ${AndIf} $R4 != ".."
        ${AndIf} ${FileExists} "$R2\$R4\*.*"
          Push "$R2\$R4"
          Push $R5
          Call ${PREFIX}ahiHomeUnder
          ${If} $R0 == "1"
            ${ExitDo}
          ${EndIf}
        ${EndIf}
        FindNext $R3 $R4
      ${Loop}
      FindClose $R3
    ${EndIf}
    Pop $R5
    Pop $R4
    Pop $R3
    Pop $R2
    Pop $R1
  FunctionEnd
!macroend

; Installing over an earlier install (one registry hive): if its folder holds a home, remove only the app's own files
; there, before electron-builder's uninstallOldVersion could run the old uninstaller (whose RMDir /r would take the
; home), then drop that install's registration exactly as its uninstaller would. uninstallOldVersion then finds no
; UninstallString or QuietUninstallString and runs nothing; the new install writes its own registration. If a file
; is in use, stop with a message and change nothing in the registry: running it again finds the same folder.
!macro ahiKeepHomeIn ROOT
  ReadRegStr $R9 ${ROOT} "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${If} $R9 != ""
    Push $R9
    Push 5
    Call ahiHomeUnder
    ${If} $R0 == "1"
      DetailPrint `An AHI folder is inside $R9: removing only the app's own files there.`
      !insertmacro ahiRemoveAppFiles $R9
      !insertmacro ahiAppFilesLeft $R9
      ${If} $R0 == "1"
        !insertmacro ahiFilesInUse "$R9"
        SetErrorLevel 2
        Quit
      ${EndIf}
      DeleteRegKey ${ROOT} "${UNINSTALL_REGISTRY_KEY}"
      !ifdef UNINSTALL_REGISTRY_KEY_2
        DeleteRegKey ${ROOT} "${UNINSTALL_REGISTRY_KEY_2}"
      !endif
      DeleteRegKey ${ROOT} "${INSTALL_REGISTRY_KEY}"
    ${EndIf}
  ${EndIf}
!macroend

; Expanded by the template after its install-mode variables exist and before its "install" section, in both passes.
!macro customHeader
  !ifdef BUILD_UNINSTALLER
    !insertmacro ahiHomeUnderFunction "un."
  !else
    !insertmacro ahiHomeUnderFunction ""
    ; A section runs only once installing really proceeds (never on Cancel), and before the template's "install"
    ; section, which runs the old uninstaller. The same hives that section uninstalls: this install's, and the
    ; current user's too when installing for everyone.
    Section "-ahiKeepHomes"
      !ifndef INSTALL_MODE_PER_ALL_USERS
        ; A silent per-machine update elevates in the install section and quits: the elevated run does this.
        ${If} $hasPerMachineInstallation == "1"
        ${AndIf} ${Silent}
        ${AndIfNot} ${UAC_IsAdmin}
          Return
        ${EndIf}
      !endif
      !insertmacro ahiKeepHomeIn SHELL_CONTEXT
      ${If} $installMode == "all"
        !insertmacro ahiKeepHomeIn HKCU
      ${EndIf}
    SectionEnd
  !endif
!macroend

; Uninstalling (and an update by a later version, which runs this uninstaller): checked here, right before removal,
; with the final $INSTDIR (after the uninstall-mode page). A home anywhere below: only the app's own files go.
; Otherwise electron-builder's own removal, word for word (test/upgrade.test.cjs compares it with the template).
!macro customRemoveFiles
  Push $INSTDIR
  Push 5
  Call un.ahiHomeUnder
  ${if} $R0 == "1"
    DetailPrint `An AHI folder is inside $INSTDIR: removing only the app's own files.`
    SetOutPath $TEMP
    !insertmacro ahiRemoveAppFiles $INSTDIR
    !insertmacro ahiAppFilesLeft $INSTDIR
    ${if} $R0 == "1"
      !insertmacro ahiFilesInUse "$INSTDIR"
      SetErrorLevel 2
      Abort
    ${endif}
  ${else}
    ${if} ${isUpdated}
      CreateDirectory "$PLUGINSDIR\old-install"

      Push ""
      Call un.atomicRMDir
      Pop $R0

      ${if} $R0 != 0
        DetailPrint "File is busy, aborting: $R0"

        # Attempt to restore previous directory
        Push ""
        Call un.restoreFiles
        Pop $R0

        Abort `Can't rename "$INSTDIR" to "$PLUGINSDIR\old-install".`
      ${endif}

    ${endif}

    # Move out of $INSTDIR so it can be removed
    SetOutPath $TEMP
    # Remove all files (or remaining shallow directories from the block above)
    RMDir /r $INSTDIR
  ${endif}
!macroend
