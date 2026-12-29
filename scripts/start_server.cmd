@echo off
rem Start the metro-nav static server. A copy of this file sits in the user's
rem Startup folder so the page comes back after every logon.
rem python3.exe (not pythonw.exe): the Windows Firewall exception the user
rem approved is for python3.exe, so pythonw.exe would be blocked on the LAN.
cd /d "C:\dev\agents-config\workspace\metro-nav"
start "" /min "C:\Program Files\Python310\python3.exe" "C:\dev\agents-config\workspace\metro-nav\scripts\serve.py" 8765
