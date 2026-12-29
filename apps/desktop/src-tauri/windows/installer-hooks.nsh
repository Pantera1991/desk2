; Hooks of the Windows installer (bundle.windows.nsis.installerHooks).
;
; Tauri's own check of a running Desk asks the Restart Manager. When that says that it may not close Desk, the installer
; ends with "Insufficient permissions to close Desk 2" and the person does not know what to do. So before anything else
; the installer asks for Desk to be closed, waits for it and goes on. Desk that is closed by its owner also writes
; everything down, which one that is killed does not.
;
; The updater inside Desk (/P, /UPDATE) ends Desk by itself, and a silent install has nobody to ask.

!include LogicLib.nsh
!include FileFunc.nsh

!macro DESK_ASK_TO_CLOSE id
  Push $0
  Push $1
  ${IfNot} ${Silent}
    ${GetParameters} $0
    ClearErrors
    ${GetOptions} $0 "/P" $1
    ${If} ${Errors}
      ClearErrors
      ${GetOptions} $0 "/UPDATE" $1
      ${If} ${Errors}
        desk_look_${id}:
        ; Windows does not let a program that runs be opened for writing, whoever runs it. Nothing is written.
        ${If} ${FileExists} "$INSTDIR\desk.exe"
          ClearErrors
          FileOpen $0 "$INSTDIR\desk.exe" a
          ${If} ${Errors}
            ; The installer is in English; the question is in Polish when Windows is.
            System::Call "kernel32::GetUserDefaultUILanguage() i .r0"
            IntOp $0 $0 & 0x3FF
            ${If} $0 = 0x15
              StrCpy $1 "$(^Name) jest otwarty. Zamknij go i kliknij „Ponów próbę”.$\r$\n$\r$\nZamknij okno Deska krzyżykiem. Jeśli Desk jest zablokowany, najpierw go odblokuj. Karty i zapisane rozmowy wrócą po ponownym uruchomieniu."
            ${Else}
              StrCpy $1 "$(^Name) is open. Close it, then click Retry.$\r$\n$\r$\nClose the window of Desk. If Desk is locked, unlock it first. The tabs and saved conversations come back on the next start."
            ${EndIf}
            MessageBox MB_RETRYCANCEL|MB_ICONINFORMATION "$1" IDRETRY desk_look_${id}
            Quit
          ${EndIf}
          FileClose $0
        ${EndIf}
      ${EndIf}
    ${EndIf}
  ${EndIf}
  ClearErrors
  Pop $1
  Pop $0
!macroend

; Before the first page: the next one may already run the uninstaller of the old version.
!define MUI_CUSTOMFUNCTION_GUIINIT DeskAskToClose
Function DeskAskToClose
  !insertmacro DESK_ASK_TO_CLOSE start
FunctionEnd

; Desk may have been opened again meanwhile, or another folder chosen.
!macro NSIS_HOOK_PREINSTALL
  !insertmacro DESK_ASK_TO_CLOSE install
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro DESK_ASK_TO_CLOSE uninstall
!macroend
