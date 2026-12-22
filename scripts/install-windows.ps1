param(
  [string]$ZipPath = "",
  [string]$SourceDir = "",
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA "Programs\Mira"),
  [string]$DesktopDir = [Environment]::GetFolderPath("Desktop"),
  [string]$StartMenuDir = (Join-Path ([Environment]::GetFolderPath("Programs")) "Mira"),
  [string]$Version = "",
  [switch]$NoLaunch
)
$ErrorActionPreference = "Stop"
$InstallDir = [System.IO.Path]::GetFullPath($InstallDir)
$DesktopDir = [System.IO.Path]::GetFullPath($DesktopDir)
$StartMenuDir = [System.IO.Path]::GetFullPath($StartMenuDir)
if (-not $ZipPath -and -not $SourceDir) {
  $found = Get-ChildItem -Path $PSScriptRoot -Filter "Mira-v*-win-x64.zip" | Select-Object -First 1
  if (-not $found) { throw "Installer package zip not found next to install script." }
  $ZipPath = $found.FullName
}
if ($SourceDir) {
  if (-not (Test-Path $SourceDir)) { throw "Installer payload missing: $SourceDir" }
  New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
  Get-ChildItem -Path $InstallDir -Force | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
  Get-ChildItem -Path $SourceDir -Force | Copy-Item -Destination $InstallDir -Recurse -Force
} else {
  if (-not (Test-Path $ZipPath)) { throw "Installer package missing: $ZipPath" }
  New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
  Get-ChildItem -Path $InstallDir -Force | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
  Expand-Archive -Path $ZipPath -DestinationPath $InstallDir -Force
  $exe = Get-ChildItem -Path $InstallDir -Recurse -Filter "Mira.exe" | Select-Object -First 1
  if (-not $exe) { throw "Mira.exe not found after extraction" }
  $root = Split-Path $exe.FullName -Parent
  if ($root -ne $InstallDir) {
    Get-ChildItem -Path $root -Force | Move-Item -Destination $InstallDir -Force
    Remove-Item -Path $root -Recurse -Force
  }
}
$exePath = Join-Path $InstallDir "Mira.exe"
if (-not (Test-Path $exePath)) { throw "Mira.exe not found after extraction" }
$uninstallerPath = Join-Path $InstallDir "Uninstall Mira.exe"
if (-not (Test-Path $uninstallerPath)) { throw "Uninstall Mira.exe not found after extraction" }
if (-not $Version) {
  $pkgPath = Join-Path $InstallDir "resources\app\package.json"
  if (Test-Path $pkgPath) {
    try { $Version = [string]((Get-Content -Path $pkgPath -Raw -Encoding UTF8 | ConvertFrom-Json).version) } catch { $Version = "" }
  }
}
if (-not $Version) { $Version = "0.0.0" }
$iconPath = Join-Path $InstallDir "resources\app\apps\desktop\assets\icon.ico"
$ws = New-Object -ComObject WScript.Shell
New-Item -ItemType Directory -Force -Path $DesktopDir | Out-Null
$desktop = $ws.CreateShortcut((Join-Path $DesktopDir "Mira.lnk"))
$desktop.TargetPath = $exePath
$desktop.WorkingDirectory = $InstallDir
$desktop.IconLocation = $iconPath
$desktop.Description = "Mira"
$desktop.Save()
New-Item -ItemType Directory -Force -Path $StartMenuDir | Out-Null
$start = $ws.CreateShortcut((Join-Path $StartMenuDir "Mira.lnk"))
$start.TargetPath = $exePath
$start.WorkingDirectory = $InstallDir
$start.IconLocation = $iconPath
$start.Description = "Mira"
$start.Save()
$uninstallLink = $ws.CreateShortcut((Join-Path $StartMenuDir "Uninstall Mira.lnk"))
$uninstallLink.TargetPath = $uninstallerPath
$uninstallLink.WorkingDirectory = $InstallDir
$uninstallLink.IconLocation = $iconPath
$uninstallLink.Description = "Uninstall Mira"
$uninstallLink.Save()
$regPath = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Mira"
New-Item -Path $regPath -Force | Out-Null
function Set-MiraRegString([string]$name, [string]$value) {
  New-ItemProperty -Path $regPath -Name $name -Value $value -PropertyType String -Force | Out-Null
}
Set-MiraRegString "DisplayName" "Mira"
Set-MiraRegString "DisplayVersion" $Version
Set-MiraRegString "Publisher" "Mira"
Set-MiraRegString "InstallLocation" $InstallDir
Set-MiraRegString "DisplayIcon" $iconPath
Set-MiraRegString "UninstallString" ('"' + $uninstallerPath + '"')
Set-MiraRegString "DesktopShortcut" (Join-Path $DesktopDir "Mira.lnk")
Set-MiraRegString "StartMenuFolder" $StartMenuDir
Set-MiraRegString "StartMenuShortcut" (Join-Path $StartMenuDir "Mira.lnk")
Set-MiraRegString "UninstallShortcut" (Join-Path $StartMenuDir "Uninstall Mira.lnk")
Set-MiraRegString "InstallDate" (Get-Date -Format "yyyyMMdd")
New-ItemProperty -Path $regPath -Name "NoModify" -Value 1 -PropertyType DWord -Force | Out-Null
New-ItemProperty -Path $regPath -Name "NoRepair" -Value 1 -PropertyType DWord -Force | Out-Null
if (-not $NoLaunch) { Start-Process -FilePath $exePath -WorkingDirectory $InstallDir }
