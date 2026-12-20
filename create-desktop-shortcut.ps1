$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$TargetBat = Join-Path $RepoRoot "start-nova.bat"
$DesktopDir = [Environment]::GetFolderPath("Desktop")
$ShortcutPath = Join-Path $DesktopDir "NOVA OS.lnk"

$WshShell = New-Object -ComObject WScript.Shell
$Shortcut = $WshShell.CreateShortcut($ShortcutPath)
$Shortcut.TargetPath = $TargetBat
$Shortcut.WorkingDirectory = $RepoRoot
$Shortcut.Description = "Launch NOVA OS standalone desktop shell"
$Shortcut.Save()

Write-Host "Created Desktop shortcut: $ShortcutPath"
