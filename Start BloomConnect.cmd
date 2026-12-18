@echo off
setlocal
pushd "%~dp0BloomConnect" || exit /b 1
set "ELECTRON_RUN_AS_NODE="
if not exist "node_modules\electron\install.js" (
    call npm.cmd ci --prefer-offline --no-audit --no-fund || goto failed
)
if not exist "node_modules\electron\dist\electron.exe" (
    node node_modules\electron\install.js || goto failed
)
if not exist "dist\main.cjs" (
    call npm.cmd run build || goto failed
)
start "" "node_modules\electron\dist\electron.exe" .
popd
exit /b 0

:failed
echo BloomConnect setup failed. Check the error above.
popd
pause
exit /b 1
