; The desktop-shortcut question, in the installer's own words.
;
; electron-builder's default checkbox says "Create a &desktop shortcut", which is fine for an
; English install and is left untranslated on a Chinese one. This file replaces the page with
; a wording that says WHICH program the shortcut opens — the GUI, not the terminal agent.
;
; The checkbox itself is driven by createDesktopShortcut and createStartMenuShortcut in
; package.json. What is added here is the one thing the template cannot know: a command, so the
; window is reachable from a terminal when the shortcut was declined.

; NO STRING LIBRARY, AND NO STRING SURGERY ON THE USER'S PATH.
;
; Two attempts were wrong before this one. `StrFunc`'s macros declare helper functions that this
; build treats as errors when unreferenced (warning 6010), and a hand-written replace that removes
; one segment from a semicolon-separated list has three shapes to get right — first, middle, last —
; and breaks somebody's PATH when it gets one wrong. Neither is worth it for a convenience.
;
; What is left: a marker file says whether this directory is already on the PATH, and the uninstaller
; deletes only the file it created. An entry left behind points at a directory that no longer exists,
; which Windows ignores.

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

  ; ONCE, NOT ONCE PER UPDATE. An update runs this same macro, and appending the directory again
  ; would grow the user's PATH by one entry every time.
  IfFileExists "$INSTDIR\.on-path" pathDone
    FileOpen $0 "$INSTDIR\.on-path" w
    FileClose $0

    ; THE USER PATH, NOT THE MACHINE ONE. This installer is per-user and must not need an
    ; administrator, so the entry goes in HKCU.
    ReadRegStr $1 HKCU "Environment" "Path"
    StrCmp $1 "" 0 +3
      WriteRegExpandStr HKCU "Environment" "Path" "$INSTDIR"
      Goto pathDone
    WriteRegExpandStr HKCU "Environment" "Path" "$1;$INSTDIR"

    ; Tell the shell the environment changed, or a terminal opened before the install keeps the old
    ; PATH and the command appears not to exist.
    System::Call 'user32::SendMessageTimeoutW(i ${HWND_BROADCAST}, i ${WM_SETTINGCHANGE}, i 0, w "Environment", i 0, i 5000, *i .r0)'
  pathDone:
!macroend

!macro customUnInstall
  ; The CLI is a separate package and is never touched by this uninstaller: removing the GUI
  ; must not remove the agent it drives.

  ; TAKE THE COMMAND BACK OUT. A shim left pointing at a deleted executable makes every later
  ; `hncode-gui` fail with a message about a missing file.
  Delete "$INSTDIR\hncode-gui.cmd"
  Delete "$INSTDIR\.on-path"

  ; THE PATH ENTRY STAYS. Removing one segment of a semicolon list correctly needs a string replace
  ; this installer does not have, and getting it wrong damages a variable the whole system reads.
  ; A path to a directory that no longer exists is ignored by every shell.
!macroend
