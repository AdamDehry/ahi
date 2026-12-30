; AHI's own additions to electron-builder's NSIS installer (electron-builder includes build/installer.nsh by itself,
; BEFORE its own template: so everything here is a macro, expanded where the template inserts it).
;
; ---------------------------------------------------------------------------------------------------------------
; The owner's AHI home is never in a deletion path.
;
; electron-builder removes an install with RMDir /r on its whole folder: the OLD version's uninstaller on every
; update (with --delete-app-data also its app-data folders), and uninstalling. Up to 0.2.5 the install folder could
; be chosen and setup could put a home inside it, at any depth, or in AppData\Roaming\AHI. From 0.2.7 the folder
; cannot be chosen (package.json nsis.allowToChangeInstallationDirectory: false), but /D= still sets it.
;
; ONE rule, computed in customInit: PROTECTED = setup's marker (setup-owner.json or .ahi-setup-claim) at any depth,
; or any reparse point (a link or junction we cannot see through), under any registered old folder (both hives:
; InstallLocation, and the folder of the UninstallString's program) or under an app-data folder the old uninstaller
; could delete. When PROTECTED, the old uninstaller never runs, in any mode, with any flags, and nothing is changed
; before the new files are in: electron-builder's uninstallOldVersion looks for it in the SHELL_CONTEXT hive, and
; for that one step SHELL_CONTEXT is everyone's hive, where (for a protected update) no AHI is registered. Until then
; $INSTDIR stays the OLD folder, so electron-builder's own running-app check finds and closes an old AHI still
; running from it (the tray). Right before extraction the destination becomes the fixed per-user folder (never a
; registered old folder) and the context the current user's again. Nothing is deleted. An install for everyone is
; not migrated (stop, with a message). Only after the new files, registration and shortcuts are in (customInstall)
; is the old install repointed, and its uninstaller set aside so nobody runs it by hand. A stop or cancel before
; that leaves everything as it was: there is nothing to put back.
;
; The FINAL install folder, whatever set it (/D=, the template's mode reset), is checked right before extraction.
; Uninstalling refuses and removes nothing when a home or a reparse point is under the folder, or under an app-data
; folder --delete-app-data would remove. Nothing protected: electron-builder's own path, unchanged.
; ---------------------------------------------------------------------------------------------------------------

; Push DIR, Call [un.]ahiHomeUnder: $R0 = "1" when DIR holds setup-owner.json or .ahi-setup-claim anywhere below it
; (no depth limit), or DIR or anything below it is a reparse point (a link or junction: a deletion that follows it
; could reach a home we cannot see), or a folder in it cannot be read. A folder that does not exist holds nothing.
; Reparse points are never followed, so the search cannot loop. Other registers are kept. (Numbers are compared
; with = <> >= : LogicLib's == and != compare text, and "16" is not "0x10".)
!macro ahiHomeUnderFunction PREFIX
  Function ${PREFIX}ahiHomeUnder
    Exch $R2
    Push $R3
    Push $R4
    Push $R5
    Push $R6
    StrCpy $R0 ""
    System::Call 'kernel32::GetFileAttributesW(w "$R2") i .R5 ?e'
    Pop $R6
    ${If} $R5 = -1
      ; Not there (2, 3: a folder not made yet, a drive that is gone): no home. Any other error (denied): a home.
      ${If} $R6 <> 2
      ${AndIf} $R6 <> 3
        StrCpy $R0 "1"
      ${EndIf}
    ${Else}
      IntOp $R6 $R5 & 0x400
      ${If} $R6 <> 0
      ${OrIf} ${FileExists} "$R2\setup-owner.json"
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
            ; FILE_ATTRIBUTE_DIRECTORY 0x10, FILE_ATTRIBUTE_REPARSE_POINT 0x400
            IntOp $R6 $R5 & 0x410
            ${If} $R5 = -1
              StrCpy $R0 "1"
            ${ElseIf} $R6 >= 0x400
              StrCpy $R0 "1"
            ${ElseIf} $R6 = 0x10
              Push "$R2\$R4"
              Call ${PREFIX}ahiHomeUnder
            ${EndIf}
            ${If} $R0 == "1"
              ${ExitDo}
            ${EndIf}
          ${EndIf}
          FindNext $R3 $R4
        ${Loop}
        FindClose $R3
      ${EndIf}
    ${EndIf}
    Pop $R6
    Pop $R5
    Pop $R4
    Pop $R3
    Pop $R2
  FunctionEnd
!macroend

; A message in English and Hebrew, then stop (silent too).
!macro ahiStop EN HE
  MessageBox MB_OK|MB_ICONSTOP "${EN}$\r$\n$\r$\n${HE}" /SD IDOK
  SetErrorLevel 2
  Quit
!macroend

; --- the installer pass --------------------------------------------------------------------------------------------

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

; FOLDER = the hive's InstallLocation (else the program's folder), PROGRAM = its UninstallString's program
; (UNINSTALL_REGISTRY_KEY, then UNINSTALL_REGISTRY_KEY_2): the two things electron-builder's uninstallOldVersion uses.
!macro ahiOldIn ROOT FOLDER PROGRAM
  ReadRegStr ${FOLDER} ${ROOT} "${INSTALL_REGISTRY_KEY}" InstallLocation
  ReadRegStr ${PROGRAM} ${ROOT} "${UNINSTALL_REGISTRY_KEY}" UninstallString
  !ifdef UNINSTALL_REGISTRY_KEY_2
    ${If} ${PROGRAM} == ""
      ReadRegStr ${PROGRAM} ${ROOT} "${UNINSTALL_REGISTRY_KEY_2}" UninstallString
    ${EndIf}
  !endif
  ${If} ${PROGRAM} != ""
    Push ${PROGRAM}
    Call ahiProgramPath
    Pop ${PROGRAM}
    ; No InstallLocation: the program's folder, exactly as uninstallOldVersion falls back.
    ${If} ${FOLDER} == ""
      ${GetParent} ${PROGRAM} ${FOLDER}
    ${EndIf}
  ${EndIf}
!macroend

; If nothing is protected yet and DIR holds a home (or a reparse point), DIR is why.
!macro ahiProtectIf DIR
  ${If} $ahiProtected == ""
  ${AndIf} ${DIR} != ""
    Push ${DIR}
    Call ahiHomeUnder
    ${If} $R0 == "1"
      StrCpy $ahiProtected ${DIR}
    ${EndIf}
  ${EndIf}
!macroend

; THE rule (see the top). Only reads: nothing is changed here, so leaving the installer early changes nothing.
!macro customInit
  StrCpy $ahiProtected ""
  StrCpy $ahiNewDir ""
  !insertmacro ahiOldIn HKCU $ahiOldCU $ahiUninstCU
  !insertmacro ahiOldIn HKLM $ahiOldLM $ahiUninstLM
  !insertmacro ahiProtectIf $ahiOldCU
  !insertmacro ahiProtectIf $ahiOldLM
  ${If} $ahiUninstCU != ""
    ${GetParent} $ahiUninstCU $R7
    !insertmacro ahiProtectIf $R7
  ${EndIf}
  ${If} $ahiUninstLM != ""
    ${GetParent} $ahiUninstLM $R7
    !insertmacro ahiProtectIf $R7
  ${EndIf}
  ; The app-data folders an old uninstaller deletes with --delete-app-data: the current user's, as it does.
  SetShellVarContext current
  !insertmacro ahiProtectIf "$APPDATA\${APP_FILENAME}"
  !ifdef APP_PRODUCT_FILENAME
    !insertmacro ahiProtectIf "$APPDATA\${APP_PRODUCT_FILENAME}"
  !endif
  !ifdef APP_PACKAGE_NAME
    !insertmacro ahiProtectIf "$APPDATA\${APP_PACKAGE_NAME}"
  !endif
  ${If} $installMode == "all"
    SetShellVarContext all
  ${EndIf}
!macroend

; Settings an owner added by hand to the server's .env (up to 0.2.7 the only place for them) sit inside the folder the
; old uninstaller deletes. Before that, a copy goes to a folder of its own in the profile of whoever is installing, which
; no uninstaller removes: AppData\Local\AHI kept settings\server-N.env, a new name every time. It is written to the disk
; and compared byte for byte; if any of it fails, or that folder turns out to be inside one that is about to be removed,
; the installer stops with everything as it was. The installer only keeps: it never writes settings into an app folder,
; where everyone on the computer could read one person's. The app takes them from there into the owner's own file and
; removes the copies once the update is done (home-update.cjs addSettings, dropKept). The highest number wins there.

; Push DIR, Call ahiRealPath, Pop: where DIR really is (links, short names and letter case resolved), "" if it is not
; there, "?" if it is, or may be, and Windows does not say where.
!macro ahiRealPathFunction
  Function ahiRealPath
    Exch $R2
    Push $R3
    Push $R4
    ; No access asked for, all sharing, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS (a folder).
    System::Call 'kernel32::CreateFileW(w "$R2", i 0, i 7, p 0, i 3, i 0x02000000, p 0) p .R3 ?e'
    Pop $R4
    StrCpy $R2 ""
    ${If} $R3 = -1
      ${If} $R4 <> 2 ; not there: 2, 3, as in ahiHomeUnder
      ${AndIf} $R4 <> 3
        StrCpy $R2 "?"
      ${EndIf}
    ${Else}
      System::Call 'kernel32::GetFinalPathNameByHandleW(p R3, w .R2, i ${NSIS_MAX_STRLEN}, i 0) i .R4'
      System::Call 'kernel32::CloseHandle(p R3)'
      ${If} $R4 = 0
      ${OrIf} $R4 >= ${NSIS_MAX_STRLEN}
        StrCpy $R2 "?"
      ${EndIf}
    ${EndIf}
    Pop $R4
    Pop $R3
    Exch $R2
  FunctionEnd
!macroend

!macro ahiStopUnknownPlace DIR
  RMDir "$ahiKeptDir"
  !insertmacro ahiStop "Windows could not tell AHI where this folder really is: ${DIR}. AHI needs to know that to keep your settings safe during an update. Nothing was changed. Restart your computer, then run this again. If it stays, ask for help." "Windows לא הצליח לומר ל-AHI איפה התיקייה הזאת נמצאת באמת: ${DIR}. AHI צריכה לדעת את זה כדי לשמור על ההגדרות שלכם בזמן עדכון. שום דבר לא שונה. הפעילו מחדש את המחשב, ואז הפעילו את זה שוב. אם זה נשאר, בקשו עזרה."
!macroend

; Stop when the kept-settings folder is DIR or inside it, or that cannot be known: DIR may be removed by this install.
!macro ahiKeptOutside DIR
  ${If} ${DIR} != ""
    Push ${DIR}
    Call ahiRealPath
    Pop $R6
    ${If} $R6 == "?"
      !insertmacro ahiStopUnknownPlace "${DIR}"
    ${EndIf}
    ${If} $R6 != ""
      StrCpy $R7 $R6 1 -1
      ${If} $R7 != "\" ; a drive's own folder ends in one
        StrCpy $R6 "$R6\"
      ${EndIf}
      StrLen $R7 $R6
      StrCpy $R7 "$ahiKeptReal\" $R7
      ${If} $R7 == $R6
        RMDir "$ahiKeptDir"
        !insertmacro ahiStop "The folder that keeps your settings safe during an update ($ahiKeptDir) is inside a folder this update removes (${DIR}). Nothing was changed. Ask for help before you try again." "התיקייה ששומרת על ההגדרות שלכם בזמן עדכון ($ahiKeptDir) נמצאת בתוך תיקייה שהעדכון הזה מוחק (${DIR}). שום דבר לא שונה. בקשו עזרה לפני שתנסו שוב."
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

; Push FROM, Push TO, Call ahiCopySure: $R0 = "1" when TO is a new file holding exactly FROM's bytes, on the disk.
; Never replaces a file.
!macro ahiCopySureFunction
  Function ahiCopySure
    Exch $R3
    Exch
    Exch $R2
    Push $R4
    Push $R5
    Push $R6
    Push $R7
    StrCpy $R0 ""
    System::Call 'kernel32::CopyFileW(w "$R2", w "$R3", i 1) i .R4'
    ${If} $R4 <> 0
      SetFileAttributes "$R3" NORMAL
      ClearErrors
      FileOpen $R4 "$R3" a
      ${IfNot} ${Errors}
        System::Call 'kernel32::FlushFileBuffers(p $R4) i .R5'
        FileClose $R4
        ${If} $R5 <> 0
          ClearErrors
          FileOpen $R4 "$R2" r
          FileOpen $R5 "$R3" r
          ${IfNot} ${Errors}
            StrCpy $R0 "1"
            ${Do}
              ; At the end of a file a read gives an empty string, so a shorter copy differs too.
              ClearErrors
              FileReadByte $R4 $R6
              FileReadByte $R5 $R7
              ${If} "x$R6" != "x$R7"
                StrCpy $R0 ""
                ${ExitDo}
              ${EndIf}
              ${If} $R6 == ""
                ${ExitDo}
              ${EndIf}
            ${Loop}
          ${EndIf}
          FileClose $R4
          FileClose $R5
        ${EndIf}
      ${EndIf}
    ${EndIf}
    ClearErrors
    Pop $R7
    Pop $R6
    Pop $R5
    Pop $R4
    Pop $R2
    Pop $R3
  FunctionEnd
!macroend

; Every install's own .env is kept, also when there are two. The copy is made under a name the app does not read
; (server-N.env.part) and gets its own only once it is whole: whatever stops this, the app never takes in half a file.
!macro ahiKeepSettings DIR
  ${If} ${DIR} != ""
  ${AndIf} ${FileExists} "${DIR}\resources\ahi-server\.env"
    StrCpy $R7 1
    ${DoWhile} ${FileExists} "$ahiKeptDir\server-$R7.env"
      IntOp $R7 $R7 + 1
    ${Loop}
    Delete "$ahiKeptDir\server-$R7.env.part" ; what an installer that was killed here left
    Push "${DIR}\resources\ahi-server\.env"
    Push "$ahiKeptDir\server-$R7.env.part"
    Call ahiCopySure
    ${If} $R0 == "1"
      ClearErrors
      Rename "$ahiKeptDir\server-$R7.env.part" "$ahiKeptDir\server-$R7.env"
      ${If} ${Errors}
        StrCpy $R0 ""
      ${EndIf}
    ${EndIf}
    ${If} $R0 != "1"
    ${OrIf} $ahiKeptReal == ""
      Delete "$ahiKeptDir\server-$R7.env.part"
      RMDir "$ahiKeptDir"
      !insertmacro ahiStop "AHI could not keep a safe copy of your settings (${DIR}\resources\ahi-server\.env) in $ahiKeptDir. Nothing was changed. Free some space on this disk, then run this again." "לא הצלחנו לשמור עותק בטוח של ההגדרות שלכם (${DIR}\resources\ahi-server\.env) בתיקייה $ahiKeptDir. שום דבר לא שונה. פנו מקום בדיסק, ואז הפעילו את זה שוב."
    ${EndIf}
  ${EndIf}
!macroend

; Expanded by the template after its install-mode variables exist and before its "install" section.
!macro customHeader
  !ifdef BUILD_UNINSTALLER
    !insertmacro ahiHomeUnderFunction "un."
  !else
    !insertmacro ahiHomeUnderFunction ""
    !insertmacro ahiProgramPathFunction
    !insertmacro ahiRealPathFunction
    Var ahiKeptDir
    Var ahiKeptReal
    !insertmacro ahiCopySureFunction
    Var ahiProtected
    Var ahiOldCU
    Var ahiOldLM
    Var ahiUninstCU
    Var ahiUninstLM
    Var ahiNewDir

    ; Runs only once installing proceeds (never on Cancel), before the template's "install" section and so before
    ; its uninstallOldVersion.
    Section "-ahiKeepHomes"
      SetShellVarContext current
      StrCpy $ahiKeptDir "$LOCALAPPDATA\AHI kept settings"
      ${If} $installMode == "all"
        SetShellVarContext all
      ${EndIf}
      ${If} $ahiProtected != ""
        ; An install for everyone is not migrated to a per-user one (another account, elevation as another admin):
        ; stop, before anything changes.
        ${If} $ahiOldLM != ""
        ${OrIf} $ahiUninstLM != ""
        ${OrIf} $installMode == "all"
          !insertmacro ahiStop "An earlier AHI installed for everyone is next to your AHI folder ($ahiProtected). This installer will not touch it. Nothing was changed. Move your AHI folder out of there, then run this again." "גרסה קודמת של AHI שהותקנה לכל המשתמשים נמצאת ליד תיקיית ה-AHI שלכם ($ahiProtected). ההתקנה הזאת לא תיגע בה. שום דבר לא שונה. העבירו את תיקיית ה-AHI שלכם משם, ואז הפעילו את זה שוב."
        ${EndIf}
        ; The new folder: the fixed per-user one, never a registered old folder or one holding a home.
        SetShellVarContext current
        StrCpy $R7 "$LOCALAPPDATA\Programs\${APP_FILENAME}"
        Push $R7
        Call ahiHomeUnder
        ${If} $R0 == "1"
        ${OrIf} $R7 == $ahiOldCU
          StrCpy $R7 "$LOCALAPPDATA\Programs\${APP_FILENAME} app"
          Push $R7
          Call ahiHomeUnder
          ${If} $R0 == "1"
          ${OrIf} $R7 == $ahiOldCU
            !insertmacro ahiStop "AHI found no safe folder to install into ($R7). Nothing was changed." "AHI לא מצאה תיקייה בטוחה להתקנה ($R7). שום דבר לא שונה."
          ${EndIf}
        ${EndIf}
        StrCpy $ahiNewDir $R7
        StrCpy $installMode CurrentUser
        ; What the install section reads to reset an update to everyone's folder: never for this one.
        !ifndef INSTALL_MODE_PER_ALL_USERS
          !ifndef ONE_CLICK
            StrCpy $hasPerMachineInstallation "0"
          !endif
        !endif
        ; Until the check right before extraction: $INSTDIR stays the old folder (the running-app check closes an
        ; old AHI running from there), and SHELL_CONTEXT is everyone's hive, where no AHI is registered here (an
        ; install for everyone stopped above), so uninstallOldVersion finds no uninstaller to run.
        SetShellVarContext all
        ${If} $ahiOldCU != ""
          StrCpy $INSTDIR $ahiOldCU
        ${EndIf}
        DetailPrint `Your AHI folder is near the earlier install ($ahiProtected): its uninstaller will not run; installing to $ahiNewDir.`
      ${Else}
        ; Not protected: the destination as it stands (a /D= included) never holds a home either.
        Push $INSTDIR
        Call ahiHomeUnder
        ${If} $R0 == "1"
          !insertmacro ahiStop "AHI will not install into $INSTDIR: your AHI folder (or a link) is there. Nothing was changed." "AHI לא תותקן לתוך $INSTDIR: תיקיית ה-AHI שלכם (או קיצור דרך אליה) נמצאת שם. שום דבר לא שונה."
        ${EndIf}
      ${EndIf}
      ; Last, once nothing above can stop this any more: the owner's settings, before anything is changed. First, that
      ; no folder this install or an old uninstaller removes holds the folder they are kept in (also for an earlier copy
      ; still waiting there). Then everyone's before the person's own, which gets the higher number and so wins.
      CreateDirectory "$ahiKeptDir"
      Push "$ahiKeptDir"
      Call ahiRealPath
      Pop $ahiKeptReal
      ${If} $ahiKeptReal == "?"
        !insertmacro ahiStopUnknownPlace "$ahiKeptDir"
      ${EndIf}
      ${If} $ahiProtected == "" ; a protected update removes nothing
        !insertmacro ahiKeptOutside $ahiOldCU
        !insertmacro ahiKeptOutside $ahiOldLM
        !insertmacro ahiKeptOutside $INSTDIR
        ${GetParent} $ahiUninstCU $R5
        !insertmacro ahiKeptOutside $R5
        ${GetParent} $ahiUninstLM $R5
        !insertmacro ahiKeptOutside $R5
        SetShellVarContext current
        !insertmacro ahiKeptOutside "$APPDATA\${APP_FILENAME}"
        !ifdef APP_PRODUCT_FILENAME
          !insertmacro ahiKeptOutside "$APPDATA\${APP_PRODUCT_FILENAME}"
        !endif
        !ifdef APP_PACKAGE_NAME
          !insertmacro ahiKeptOutside "$APPDATA\${APP_PACKAGE_NAME}"
        !endif
        ${If} $installMode == "all"
          SetShellVarContext all
        ${EndIf}
      ${EndIf}
      ${If} $INSTDIR != $ahiOldCU
      ${AndIf} $INSTDIR != $ahiOldLM
        !insertmacro ahiKeepSettings $INSTDIR
      ${EndIf}
      ${If} $ahiOldLM != $ahiOldCU
        !insertmacro ahiKeepSettings $ahiOldLM
      ${EndIf}
      !insertmacro ahiKeepSettings $ahiOldCU
      RMDir "$ahiKeptDir" ; only when nothing is in it
    SectionEnd

  !endif
!macroend

; Right before extraction, after the old uninstaller (if any) and after any reset of the destination: the FINAL
; $INSTDIR is set (a protected update) and checked. Defining this hook replaces electron-builder's own check of the old uninstaller's result, so
; that check follows, word for word (test/upgrade.test.cjs compares it with the template); the error flag and $R0
; it reads are kept.
!macro customUnInstallCheck
  StrCpy $R8 ""
  IfErrors 0 +2
  StrCpy $R8 "errors"
  ; A protected update: the old uninstaller was not run (see the top). Now the destination is the new folder, in the
  ; current user's context, with the template's paths for it: the app, and the Start menu and desktop shortcuts.
  ${If} $ahiNewDir != ""
    SetShellVarContext current
    StrCpy $INSTDIR $ahiNewDir
    StrCpy $appExe "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    !insertmacro setLinkVars
  ${EndIf}
  Push $R0
  Push $INSTDIR
  Call ahiHomeUnder
  StrCpy $R9 $R0
  Pop $R0
  ${If} $R9 == "1"
    !insertmacro ahiStop "AHI will not install into $INSTDIR: your AHI folder (or a link) is there. Nothing of yours was changed." "AHI לא תותקן לתוך $INSTDIR: תיקיית ה-AHI שלכם (או קיצור דרך אליה) נמצאת שם. שום דבר שלכם לא שונה."
  ${EndIf}
  ${If} $R8 == "errors"
    SetErrors
  ${Else}
    ClearErrors
  ${EndIf}

  IfErrors 0 +3
  DetailPrint `Uninstall was not successful. Not able to launch uninstaller!`
  Return

  ${if} $R0 != 0
    MessageBox MB_OK|MB_ICONEXCLAMATION "$(uninstallFailed): $R0"
    DetailPrint `Uninstall was not successful. Uninstaller error code: $R0.`
    SetErrorLevel 2
    Quit
  ${endif}
!macroend

; After the new files, registration and shortcuts are in (the template rewrote this hive's uninstall entry, both
; uninstall strings, and its Start menu and desktop shortcuts for the new app): only now is the earlier install
; repointed. Its login item starts the new app, its folder is recorded (the app can offer to clean it up), and an
; old-named shortcut goes. An install for everyone is never migrated, so other accounts' shortcuts are untouched.
!macro customInstall
  ${ifNot} ${FileExists} "$newStartMenuLink"
    CreateShortCut "$newStartMenuLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
    ClearErrors
    WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
  ${endIf}
  ${If} $ahiProtected != ""
  ${AndIf} $ahiOldCU != ""
    StrCpy $R7 0
    ${Do}
      EnumRegValue $R6 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" $R7
      ${If} $R6 == ""
        ${ExitDo}
      ${EndIf}
      ReadRegStr $R5 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" $R6
      StrCpy $R4 '"$ahiOldCU\'
      StrLen $R3 $R4
      StrCpy $R2 $R5 $R3
      ${If} $R2 == $R4
        WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" $R6 '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --hidden'
        DetailPrint `Login item $R6 now starts $INSTDIR\${APP_EXECUTABLE_FILENAME}.`
      ${EndIf}
      IntOp $R7 $R7 + 1
    ${Loop}
    WriteRegStr HKCU "${INSTALL_REGISTRY_KEY}" OldAppFolder $ahiOldCU
    !ifdef UNINSTALL_REGISTRY_KEY_2
      DeleteRegKey HKCU "${UNINSTALL_REGISTRY_KEY_2}"
    !endif
    Delete "$SMPROGRAMS\AHI Setup.lnk"
    Delete "$DESKTOP\AHI Setup.lnk"
    ; Its uninstaller is no longer registered; set aside so nobody runs it by hand (it deletes its whole folder).
    ${If} $ahiUninstCU != ""
    ${AndIf} ${FileExists} "$ahiUninstCU"
      ClearErrors
      Rename "$ahiUninstCU" "$ahiUninstCU.set-aside-by-AHI"
      ${If} ${Errors}
        DetailPrint `Could not set aside $ahiUninstCU (it is no longer registered).`
      ${EndIf}
    ${EndIf}
    DetailPrint `The earlier AHI in $ahiOldCU is no longer used; its files were left as they were.`
  ${EndIf}
!macroend

; --- the uninstaller pass ------------------------------------------------------------------------------------------

; Uninstalling (and an update by a later version, which runs this uninstaller): checked here, right before any
; removal, with the final $INSTDIR (after the uninstall-mode page). A home or a reparse point under the install
; folder, or under an app-data folder that --delete-app-data would remove after this: refuse, and remove nothing.
; Otherwise electron-builder's own removal, word for word (test/upgrade.test.cjs compares it with the template).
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
    !insertmacro ahiStop "Your AHI folder (or a link) is inside $R1, which uninstalling would delete. Nothing was removed. Move your AHI folder somewhere else first." "תיקיית ה-AHI שלכם (או קיצור דרך) נמצאת בתוך $R1, שהסרת ההתקנה הייתה מוחקת. שום דבר לא הוסר. העבירו קודם את תיקיית ה-AHI שלכם למקום אחר."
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

; $R1 = DIR when DIR holds a home or a reparse point (used by customRemoveFiles for the app-data folders).
!macro ahiAppDataHome DIR
  ${if} $R1 == ""
    Push "${DIR}"
    Call un.ahiHomeUnder
    ${if} $R0 == "1"
      StrCpy $R1 "${DIR}"
    ${endif}
  ${endif}
!macroend
