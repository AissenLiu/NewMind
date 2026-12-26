; 安装/覆盖升级与卸载前，精准结束仅位于 $INSTDIR 安装目录下的 NewMind 及其内嵌子进程（node.exe / weknora）
; 避免覆盖 runtime\node.exe 或 weknora\*.exe 时报文件占用，且绝不影响用户系统中的其他 Node.js 进程。
!macro NSIS_HOOK_PREINSTALL
  nsExec::ExecToLog 'powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-Process -ErrorAction SilentlyContinue | Where-Object { $$_.Path -and $$_.Path.StartsWith($\'$INSTDIR$\', [System.StringComparison]::OrdinalIgnoreCase) } | Stop-Process -Force -ErrorAction SilentlyContinue"'
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  nsExec::ExecToLog 'powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-Process -ErrorAction SilentlyContinue | Where-Object { $$_.Path -and $$_.Path.StartsWith($\'$INSTDIR$\', [System.StringComparison]::OrdinalIgnoreCase) } | Stop-Process -Force -ErrorAction SilentlyContinue"'
!macroend
