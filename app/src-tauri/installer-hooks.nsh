; A desktop shortcut to the Ski Map (if the app is already running in the tray, the map opens in it).
!macro NSIS_HOOK_POSTINSTALL
  CreateShortCut "$DESKTOP\Ski Map.lnk" "$INSTDIR\ski-map.exe" "" "$INSTDIR\ski-map.exe" 0
!macroend
; Remove the "start with Windows" entry and the desktop shortcut when the app is uninstalled.
!macro NSIS_HOOK_PREUNINSTALL
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Ski Map"
  Delete "$DESKTOP\Ski Map.lnk"
!macroend
