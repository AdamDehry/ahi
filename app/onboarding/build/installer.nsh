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
; The owner's AHI home is never in a deletion path.
;
; electron-builder removes an install with RMDir /r on its whole folder: the old version's uninstaller on every
; update, and uninstalling. Up to 0.2.5 that folder could be chosen and setup could put a home inside it, at any
; depth. From 0.2.6 the folder cannot be chosen (package.json nsis.allowToChangeInstallationDirectory: false).
;
; LEGACY = an earlier install's folder holds a setup marker (setup-owner.json or .ahi-setup-claim) at any depth.
;   Installing over it deletes NOTHING: the old uninstaller never runs, no file of the old app is removed. This
;   version goes into the fixed per-user folder instead (a different path), both hives' old registrations are
;   dropped, the shortcuts and the login item point at the new app. The old app's files stay behind, unused; their
;   folder is recorded as OldAppFolder in this app's registry key.
; Uninstalling: a marker anywhere under the folder, or under the app-data folders --delete-app-data would remove,
;   and nothing is removed at all.
; No marker anywhere: electron-builder's normal path, unchanged.
; ---------------------------------------------------------------------------------------------------------------

; Push DIR, Call [un.]ahiHomeUnder: $R0 = "1" when setup-owner.json or .ahi-setup-claim is in DIR or anywhere below
; it, with no depth limit. Links and junctions (reparse points) are not followed, so it cannot loop. A folder that
; exists but cannot be looked into counts as holding a home: never assume there is none. Other registers are kept.
!macro ahiHomeUnderFunction PREFIX
  Function ${PREFIX}ahiHomeUnder
    Exch $R2
    Push $R3
    Push $R4
    Push $R5
    Push $R6
    StrCpy $R0 ""
    ${IfNot} ${FileExists} "$R2\*"
      ; Nothing there (a folder not made yet): no home.
    ${ElseIf} ${FileExists} "$R2\setup-owner.json"
    ${OrIf} ${FileExists} "$R2\.ahi-setup-claim"
      StrCpy $R0 "1"
    ${Else}
      ClearErrors
      FindFirst $R3 $R4 "$R2\*"
      ${If} ${Errors}
        StrCpy $R0 "1"
      ${EndIf}
      ${DoWhile} $R4 != ""
        ${If} $R4 != "."
        ${AndIf} $R4 != ".."
          System::Call 'kernel32::GetFileAttributesW(w "$R2\$R4") i .R5'
          ${If} $R5 != -1
            ; FILE_ATTRIBUTE_DIRECTORY 0x10, FILE_ATTRIBUTE_REPARSE_POINT 0x400: a real folder only
            IntOp $R6 $R5 & 0x410
            ${If} $R6 == 16
              Push "$R2\$R4"
              Call ${PREFIX}ahiHomeUnder
              ${If} $R0 == "1"
                ${ExitDo}
              ${EndIf}
            ${EndIf}
          ${EndIf}
        ${EndIf}
        FindNext $R3 $R4
      ${Loop}
      FindClose $R3
    ${EndIf}
    Pop $R6
    Pop $R5
    Pop $R4
    Pop $R3
    Pop $R2
  FunctionEnd
!macroend

; Push an UninstallString, Call ahiProgramPath, Pop: the program in its quotes (the part electron-builder runs).
!macro ahiProgramPathFunction
  Function ahiProgramPath
    Exch $R2
    Push $R3
    Push $R4
    StrCpy $R3 $R2 1
    ${If} $R3 == '"'
      StrCpy $R2 $R2 "" 1
      StrCpy $R4 0
      ${Do}
        StrCpy $R3 $R2 1 $R4
        ${If} $R3 == '"'
        ${OrIf} $R3 == ""
          ${ExitDo}
        ${EndIf}
        IntOp $R4 $R4 + 1
      ${Loop}
      StrCpy $R2 $R2 $R4
    ${EndIf}
    Pop $R4
    Pop $R3
    Exch $R2
  FunctionEnd
!macroend

; VAR = the earlier install's folder in hive ROOT when it is LEGACY, else "". The folder electron-builder's
; uninstallOldVersion would remove: InstallLocation, or when that is empty the parent of the UninstallString's
; program (UNINSTALL_REGISTRY_KEY, then UNINSTALL_REGISTRY_KEY_2), exactly as it falls back.
!macro ahiLegacyIn ROOT VAR
  StrCpy ${VAR} ""
  ReadRegStr $R9 ${ROOT} "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${If} $R9 == ""
    ReadRegStr $R8 ${ROOT} "${UNINSTALL_REGISTRY_KEY}" UninstallString
    !ifdef UNINSTALL_REGISTRY_KEY_2
      ${If} $R8 == ""
        ReadRegStr $R8 ${ROOT} "${UNINSTALL_REGISTRY_KEY_2}" UninstallString
      ${EndIf}
    !endif
    ${If} $R8 != ""
      Push $R8
      Call ahiProgramPath
      Pop $R8
      ${GetParent} $R8 $R9
    ${EndIf}
  ${EndIf}
  ${If} $R9 != ""
  ${AndIf} ${FileExists} "$R9\*"
    Push $R9
    Call ahiHomeUnder
    ${If} $R0 == "1"
      StrCpy ${VAR} $R9
    ${EndIf}
  ${EndIf}
!macroend

; Forget an earlier LEGACY install in hive ROOT, as its uninstaller would, minus every file removal: its uninstall
; registration (UninstallString and QuietUninstallString go with the key) and its install key, so neither this
; installer nor Settings can ever run its uninstaller again. Its shortcuts go; this install makes new ones.
!macro ahiForget ROOT CONTEXT LEGACY
  DetailPrint `Your AHI folder is inside the earlier install in ${LEGACY}: leaving every file there and installing to $INSTDIR.`
  DeleteRegKey ${ROOT} "${UNINSTALL_REGISTRY_KEY}"
  !ifdef UNINSTALL_REGISTRY_KEY_2
    DeleteRegKey ${ROOT} "${UNINSTALL_REGISTRY_KEY_2}"
  !endif
  DeleteRegKey ${ROOT} "${INSTALL_REGISTRY_KEY}"
  SetShellVarContext ${CONTEXT}
  Delete "$SMPROGRAMS\AHI.lnk"
  Delete "$SMPROGRAMS\AHI Setup.lnk"
  Delete "$DESKTOP\AHI.lnk"
  Delete "$DESKTOP\AHI Setup.lnk"
!macroend

; The login item (Electron writes it under HKCU ...\Run): a value that starts the old app now starts this one.
!macro ahiRepointLoginItem LEGACY
  ${If} ${LEGACY} != ""
    StrCpy $R7 0
    ${Do}
      EnumRegValue $R6 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" $R7
      ${If} $R6 == ""
        ${ExitDo}
      ${EndIf}
      ReadRegStr $R5 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" $R6
      StrCpy $R4 '"${LEGACY}\'
      StrLen $R3 $R4
      StrCpy $R2 $R5 $R3
      ${If} $R2 == $R4
        WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" $R6 '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --hidden'
        DetailPrint `Login item $R6 now starts $INSTDIR\${APP_EXECUTABLE_FILENAME}.`
      ${EndIf}
      IntOp $R7 $R7 + 1
    ${Loop}
  ${EndIf}
!macroend

; A message in English and Hebrew, then stop (silent too) before anything is changed.
!macro ahiStop EN HE
  MessageBox MB_OK|MB_ICONSTOP "${EN}$\r$\n$\r$\n${HE}" /SD IDOK
  SetErrorLevel 2
  Quit
!macroend

; Expanded by the template after its install-mode variables exist and before its "install" section, in both passes.
!macro customHeader
  !ifdef BUILD_UNINSTALLER
    !insertmacro ahiHomeUnderFunction "un."
  !else
    !insertmacro ahiHomeUnderFunction ""
    !insertmacro ahiProgramPathFunction
    Var ahiLegacyCU
    Var ahiLegacyLM
    ; A section runs only once installing proceeds (never on Cancel), and before the template's "install" section,
    ; whose uninstallOldVersion is the one thing that would run an old uninstaller.
    Section "-ahiKeepHomes"
      !ifndef INSTALL_MODE_PER_ALL_USERS
        !ifndef ONE_CLICK
          ; A silent per-machine update elevates in the install section and quits: the elevated run does this.
          ${If} $hasPerMachineInstallation == "1"
          ${AndIf} ${Silent}
          ${AndIfNot} ${UAC_IsAdmin}
            Return
          ${EndIf}
        !endif
      !endif
      !insertmacro ahiLegacyIn HKCU $ahiLegacyCU
      !insertmacro ahiLegacyIn HKLM $ahiLegacyLM
      ${If} $ahiLegacyCU != ""
      ${OrIf} $ahiLegacyLM != ""
        ${If} $ahiLegacyLM != ""
        ${AndIfNot} ${UAC_IsAdmin}
          !insertmacro ahiStop "An earlier AHI, installed for everyone, holds your AHI folder in $ahiLegacyLM. Run this installer as administrator so it can be set aside safely. Nothing was changed." "גרסה קודמת של AHI, שהותקנה לכל המשתמשים, מכילה את תיקיית ה-AHI שלכם ב-$ahiLegacyLM. הפעילו את ההתקנה כמנהל מערכת כדי שאפשר יהיה להניח אותה בצד בבטחה. שום דבר לא שונה."
        ${EndIf}
        ; The new folder: the fixed per-user one, or beside it if that one holds a home too. Never a legacy folder.
        SetShellVarContext current
        StrCpy $R7 "$LOCALAPPDATA\Programs\${APP_FILENAME}"
        Push $R7
        Call ahiHomeUnder
        ${If} $R0 == "1"
          StrCpy $R7 "$LOCALAPPDATA\Programs\${APP_FILENAME} app"
          Push $R7
          Call ahiHomeUnder
          ${If} $R0 == "1"
            !insertmacro ahiStop "AHI found your AHI folder where it installs ($R7) and will not install over it. Nothing was changed." "AHI מצאה את תיקיית ה-AHI שלכם במקום שבו היא מותקנת ($R7) ולא תותקן מעליה. שום דבר לא שונה."
          ${EndIf}
        ${EndIf}
        StrCpy $INSTDIR $R7
        ${If} $ahiLegacyLM != ""
          !insertmacro ahiForget HKLM all $ahiLegacyLM
        ${EndIf}
        ${If} $ahiLegacyCU != ""
          !insertmacro ahiForget HKCU current $ahiLegacyCU
        ${EndIf}
        ; This install: for the current user, in the new folder (the template's own per-user mode).
        StrCpy $installMode CurrentUser
        SetShellVarContext current
        !insertmacro ahiRepointLoginItem $ahiLegacyCU
        !insertmacro ahiRepointLoginItem $ahiLegacyLM
        ${If} $ahiLegacyCU != ""
          WriteRegStr HKCU "${INSTALL_REGISTRY_KEY}" OldAppFolder $ahiLegacyCU
        ${EndIf}
        ${If} $ahiLegacyLM != ""
          WriteRegStr HKCU "${INSTALL_REGISTRY_KEY}" OldAppFolderAllUsers $ahiLegacyLM
        ${EndIf}
      ${EndIf}
    SectionEnd
  !endif
!macroend

; Uninstalling (and an update by a later version, which runs this uninstaller): checked here, right before any
; removal, with the final $INSTDIR (after the uninstall-mode page). A home under the install folder, or under an
; app-data folder that --delete-app-data would remove after this: refuse, and remove nothing. Otherwise
; electron-builder's own removal, word for word (test/upgrade.test.cjs compares it with the template).
!macro customRemoveFiles
  StrCpy $R1 ""
  Push $INSTDIR
  Call un.ahiHomeUnder
  ${if} $R0 == "1"
    StrCpy $R1 $INSTDIR
  ${endif}
  StrCpy $R3 ""
  ${GetParameters} $R2
  ClearErrors
  ${GetOptions} $R2 "--delete-app-data" $R4
  ${ifNot} ${Errors}
    StrCpy $R3 "1"
  ${endif}
  !ifdef DELETE_APP_DATA_ON_UNINSTALL
    ${ifNot} ${isUpdated}
      StrCpy $R3 "1"
    ${endif}
  !endif
  ${if} $R3 == "1"
  ${andIf} $R1 == ""
    ; The same folders, in the same (current user's) context, as the template's app-data removal.
    ${if} $installMode == "all"
      SetShellVarContext current
    ${endif}
    !insertmacro ahiAppDataHome "$APPDATA\${APP_FILENAME}"
    !ifdef APP_PRODUCT_FILENAME
      !insertmacro ahiAppDataHome "$APPDATA\${APP_PRODUCT_FILENAME}"
    !endif
    !ifdef APP_PACKAGE_NAME
      !insertmacro ahiAppDataHome "$APPDATA\${APP_PACKAGE_NAME}"
    !endif
    ${if} $installMode == "all"
      SetShellVarContext all
    ${endif}
  ${endif}
  ${if} $R1 != ""
    !insertmacro ahiStop "Your AHI folder is inside $R1, which uninstalling would delete. Nothing was removed. Move your AHI folder somewhere else first." "תיקיית ה-AHI שלכם נמצאת בתוך $R1, שהסרת ההתקנה הייתה מוחקת. שום דבר לא הוסר. העבירו קודם את תיקיית ה-AHI שלכם למקום אחר."
  ${endif}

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
!macroend

; $R1 = DIR when DIR exists and holds a home (used by customRemoveFiles for the app-data folders).
!macro ahiAppDataHome DIR
  ${if} $R1 == ""
  ${andIf} ${FileExists} "${DIR}\*"
    Push "${DIR}"
    Call un.ahiHomeUnder
    ${if} $R0 == "1"
      StrCpy $R1 "${DIR}"
    ${endif}
  ${endif}
!macroend
