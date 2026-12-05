; The desktop-shortcut question, in the installer's own words.
;
; electron-builder's default checkbox says "Create a &desktop shortcut", which is fine for an
; English install and is left untranslated on a Chinese one. This file replaces the page with
; a wording that says WHICH program the shortcut opens — the GUI, not the terminal agent.
;
; The checkbox itself is driven by createDesktopShortcut and createStartMenuShortcut in
; package.json. What is added here is the one thing the template cannot know: a command, so the
; window is reachable from a terminal when the shortcut was declined.

!include "StrFunc.nsh"
${StrStr}
${StrRep}
; THE UNINSTALL SECTION NEEDS ITS OWN DECLARATIONS. NSIS resolves a `Call` inside `un.` code to a
; function whose name starts with `un.`, and the plain forms above only declare the installer-side
; ones — the uninstaller then fails at compile time with "Call must be used with function names
; starting with un.".
${UnStrStr}
${UnStrRep}

!macro customInstall
  ; A COMMAND FOR PEOPLE WHO DID NOT TAKE THE SHORTCUT.
  ;
  ; The desktop checkbox can be unticked, and a window reachable only by finding its directory in
  ; Explorer is one most people will not open twice. `hncode-gui` is a shim in the install
  ; directory, added to the user PATH, so typing it in any terminal starts the app.
  FileOpen $0 "$INSTDIR\hncode-gui.cmd" w
  FileWrite $0 "@echo off$\r$\n"
  FileWrite $0 "start $\"$\" $\"%~dp0HNCode.exe$\" %*$\r$\n"
  FileClose $0

  ; THE USER PATH, NOT THE MACHINE ONE. This installer is per-user and must not need an
  ; administrator, so the entry goes in HKCU.
  ;
  ; A PATH that already has the directory is left alone: appending it again on every update would
  ; grow the string without end.
  ReadRegStr $1 HKCU "Environment" "Path"
  ${StrStr} $2 "$1" "$INSTDIR"
  StrCmp $2 "" 0 pathDone
    StrCmp $1 "" 0 +3
      WriteRegExpandStr HKCU "Environment" "Path" "$INSTDIR"
      Goto pathDone
    WriteRegExpandStr HKCU "Environment" "Path" "$1;$INSTDIR"
  pathDone:

  ; Tell the shell the environment changed, or a terminal opened before the install keeps the old
  ; PATH and the command appears not to exist.
  System::Call 'user32::SendMessageTimeoutW(i ${HWND_BROADCAST}, i ${WM_SETTINGCHANGE}, i 0, w "Environment", i 0, i 5000, *i .r0)'
!macroend

!macro customUnInstall
  ; The CLI is a separate package and is never touched by this uninstaller: removing the GUI
  ; must not remove the agent it drives.

  ; TAKE THE COMMAND BACK OUT. A shim left pointing at a deleted executable makes every later
  ; `hncode-gui` fail with a message about a missing file.
  Delete "$INSTDIR\hncode-gui.cmd"

  ReadRegStr $1 HKCU "Environment" "Path"
  ${UnStrStr} $2 "$1" "$INSTDIR"
  StrCmp $2 "" pathClean
    ; REMOVE ONLY OUR ENTRY. The rest of the user's PATH is theirs and must come back as it went in.
    ${UnStrRep} $3 "$1" ";$INSTDIR" ""
    StrCmp $3 "$1" 0 +2
      ${UnStrRep} $3 "$1" "$INSTDIR;" ""
    WriteRegExpandStr HKCU "Environment" "Path" "$3"
  pathClean:

  System::Call 'user32::SendMessageTimeoutW(i ${HWND_BROADCAST}, i ${WM_SETTINGCHANGE}, i 0, w "Environment", i 0, i 5000, *i .r0)'
!macroend
