; A desktop shortcut to the Ski Map (if the app is already running in the tray, the map opens in it).
; No separate icon path: the shortcut takes the target's icon. An explicit path is stored as typed, and when the installer
; runs inside a sandboxed app (MSIX file virtualisation) the target resolves to the redirected copy while a typed
; $INSTDIR path points where nothing exists outside the sandbox, so the shortcut showed a blank icon.
!macro NSIS_HOOK_POSTINSTALL
  CreateShortCut "$DESKTOP\Ski Map.lnk" "$INSTDIR\ski-map.exe"
!macroend
; Remove the "start with Windows" entry and the desktop shortcut when the app is uninstalled.
!macro NSIS_HOOK_PREUNINSTALL
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Ski Map"
  Delete "$DESKTOP\Ski Map.lnk"
!macroend
