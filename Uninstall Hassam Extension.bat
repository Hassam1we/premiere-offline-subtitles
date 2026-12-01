@echo off
title Uninstall Hassam Extension
set "TARGET=%APPDATA%\Adobe\CEP\extensions\com.local.offlinesubtitles"
if exist "%TARGET%" (
    rmdir /s /q "%TARGET%"
    echo Removed %TARGET%
) else (
    echo Extension is not installed at %TARGET%
)
pause
