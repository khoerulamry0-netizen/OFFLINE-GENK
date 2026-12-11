$desktop = [System.Environment]::GetFolderPath('Desktop')
$project = 'c:\amry app\new project\new project'
$codeExe = "$env:LOCALAPPDATA\Programs\Microsoft VS Code\Code.exe"
if (-not (Test-Path $codeExe)) {
    $codeExe = "C:\Program Files\Microsoft VS Code\Code.exe"
}
$wsh = New-Object -ComObject WScript.Shell

# Shortcut Buka di VS Code
$s = $wsh.CreateShortcut("$desktop\OFFLINE DIVISION WMS - Buka di VS Code.lnk")
$s.TargetPath = $codeExe
$s.Arguments = "`"$project`""
$s.WorkingDirectory = $project
$s.IconLocation = "$codeExe,0"
$s.Description = "Buka Proyek OFFLINE DIVISION WMS di Visual Studio Code"
$s.Save()

Write-Output "VS Code Shortcut created on Desktop: $desktop\OFFLINE DIVISION WMS - Buka di VS Code.lnk"
