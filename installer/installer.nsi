; ASCII Saver installer (NSIS). Built by the release workflow:
;   makensis /DVERSION=1.2.3 /DSRCDIR=<packaged app folder> /DOUTFILE=<setup.exe> installer\installer.nsi
; Installs for the current user only (no admin prompt) into %LOCALAPPDATA%\Programs\ASCII Saver,
; which the built-in updater can write to. Adds a Start menu shortcut, an optional desktop
; shortcut and an entry in Settings > Apps for uninstalling.

Unicode true
SetCompressor /SOLID lzma
RequestExecutionLevel user

!ifndef VERSION
  !error "pass /DVERSION=x.y.z"
!endif
!ifndef SRCDIR
  !error "pass /DSRCDIR=<folder with ASCII Saver.exe>"
!endif
!ifndef OUTFILE
  !define OUTFILE "ASCII-Saver-Setup-v${VERSION}.exe"
!endif

!define APPNAME "ASCII Saver"
!define EXE "ASCII Saver.exe"
!define UNINST "Uninstall ASCII Saver.exe"
!define UNKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\ASCII Saver"

Name "${APPNAME}"
OutFile "${OUTFILE}"
InstallDir "$LOCALAPPDATA\Programs\${APPNAME}"
InstallDirRegKey HKCU "Software\${APPNAME}" "InstallDir"
BrandingText "${APPNAME} ${VERSION}"

VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "${APPNAME}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "FileDescription" "${APPNAME} installer"
VIAddVersionKey "LegalCopyright" "MIT license"

!include "MUI2.nsh"
!include "FileFunc.nsh"
!define MUI_ICON "..\assets\icon.ico"
!define MUI_UNICON "..\assets\icon.ico"
!define MUI_ABORTWARNING

!define MUI_WELCOMEPAGE_TEXT "This installs ${APPNAME} ${VERSION} for your Windows account.$\r$\n$\r$\nIf ${APPNAME} is running, it will be closed first. Your settings, videos and plugins are kept."
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\${EXE}"
!define MUI_FINISHPAGE_RUN_TEXT "Start ${APPNAME}"
; the finish page's second checkbox: a desktop shortcut (unticked by default)
!define MUI_FINISHPAGE_SHOWREADME ""
!define MUI_FINISHPAGE_SHOWREADME_TEXT "Create a desktop shortcut"
!define MUI_FINISHPAGE_SHOWREADME_NOTCHECKED
!define MUI_FINISHPAGE_SHOWREADME_FUNCTION DesktopShortcut
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "English"

; close a running copy so its files can be replaced
!macro CloseApp
  nsExec::Exec 'taskkill /IM "${EXE}"'
  Sleep 1500
  nsExec::Exec 'taskkill /F /T /IM "${EXE}"'
  Sleep 500
!macroend

Function DesktopShortcut
  CreateShortCut "$DESKTOP\${APPNAME}.lnk" "$INSTDIR\${EXE}"
FunctionEnd

Section "Install"
  !insertmacro CloseApp
  SetOutPath "$INSTDIR"
  ; replace the app's own files; anything else in the folder is left alone
  RMDir /r "$INSTDIR\resources"
  RMDir /r "$INSTDIR\locales"
  File /r "${SRCDIR}\*.*"
  WriteUninstaller "$INSTDIR\${UNINST}"

  CreateShortCut "$SMPROGRAMS\${APPNAME}.lnk" "$INSTDIR\${EXE}"

  WriteRegStr HKCU "Software\${APPNAME}" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "${UNKEY}" "DisplayName" "${APPNAME}"
  WriteRegStr HKCU "${UNKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNKEY}" "Publisher" "N"
  WriteRegStr HKCU "${UNKEY}" "DisplayIcon" "$INSTDIR\${EXE}"
  WriteRegStr HKCU "${UNKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNKEY}" "UninstallString" '"$INSTDIR\${UNINST}"'
  WriteRegStr HKCU "${UNKEY}" "QuietUninstallString" '"$INSTDIR\${UNINST}" /S'
  WriteRegStr HKCU "${UNKEY}" "URLInfoAbout" "https://github.com/Syntax323/AsciiScreensaver"
  WriteRegDWORD HKCU "${UNKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNKEY}" "NoRepair" 1
  ; the size shown in Settings > Apps, in KB
  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  WriteRegDWORD HKCU "${UNKEY}" "EstimatedSize" $0
SectionEnd

Section "Uninstall"
  !insertmacro CloseApp
  Delete "$SMPROGRAMS\${APPNAME}.lnk"
  Delete "$DESKTOP\${APPNAME}.lnk"
  ; "Run when Windows starts" entries the app may have made
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APPNAME}"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "electron.app.${APPNAME}"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKCU "${UNKEY}"
  DeleteRegKey HKCU "Software\${APPNAME}"
  ; settings, converted videos and plugins live in %APPDATA%\ASCII Saver: ask before removing them
  MessageBox MB_YESNO|MB_ICONQUESTION "Also delete your ASCII Saver settings, converted videos and plugins?" /SD IDNO IDNO keep
    RMDir /r "$APPDATA\${APPNAME}"
  keep:
SectionEnd
