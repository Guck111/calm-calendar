# Checks the install folders of the built .exe (NSIS) and .msi installers, and what the .exe uninstaller leaves to an
# .msi copy installed next to it (src-tauri/wix/install-dir.wxs, src-tauri/nsis/hooks.nsh).
# Installs and removes the app for real, needs administrator rights and changes HKCU: meant for a CI runner.
#
#   pwsh scripts/installer-checks.ps1 -Exe <...-setup.exe> -Msi <....msi> [-Logs <folder for the msiexec logs>]

param(
    [Parameter(Mandatory)][string]$Exe,
    [Parameter(Mandatory)][string]$Msi,
    [string]$Logs = (Join-Path ([IO.Path]::GetTempPath()) 'installer-checks')
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

foreach ($installer in $Exe, $Msi) {
    if (-not (Test-Path $installer -PathType Leaf)) { throw "no installer at $installer" }
}
New-Item -ItemType Directory -Force $Logs | Out-Null

$config = Get-Content (Join-Path $PSScriptRoot '..\src-tauri\tauri.conf.json') -Raw | ConvertFrom-Json
$product = $config.productName
$binary = "$($config.mainBinaryName).exe"
$fontLicenses = 'FONT-LICENSES.txt'
$manufacturerKey = "Software\$($config.bundle.publisher)"
$productKey = "$manufacturerKey\$product"
$runKey = 'Software\Microsoft\Windows\CurrentVersion\Run'
$settings = @(Join-Path $env:APPDATA $config.identifier; Join-Path $env:LOCALAPPDATA $config.identifier)

$nsisDir = Join-Path $env:LOCALAPPDATA $product
$programFilesDir = Join-Path $env:ProgramFiles $product
$earlierMsiDir = Join-Path $env:LOCALAPPDATA "Programs\$product"
$chosenDir = Join-Path $env:SystemDrive "Chosen\$product"

$hkcu = [Microsoft.Win32.Registry]::CurrentUser
$script:msiRuns = 0

function Get-Value([string]$Key, [string]$Name) {
    $handle = $hkcu.OpenSubKey($Key)
    if ($null -eq $handle) { return $null }
    try { return $handle.GetValue($Name) } finally { $handle.Dispose() }
}

function Set-Value([string]$Key, [string]$Name, [string]$Value) {
    $handle = $hkcu.CreateSubKey($Key)
    try { $handle.SetValue($Name, $Value) } finally { $handle.Dispose() }
}

function Remove-Value([string]$Key, [string]$Name) {
    $handle = $hkcu.OpenSubKey($Key, $true)
    if ($null -eq $handle) { return }
    try { $handle.DeleteValue($Name, $false) } finally { $handle.Dispose() }
}

function Test-Key([string]$Key) {
    $handle = $hkcu.OpenSubKey($Key)
    if ($null -eq $handle) { return $false }
    $handle.Dispose()
    return $true
}

function Assert-That([string]$What, $Holds, $Found = $null) {
    if (-not $Holds) { throw "FAILED: $What (found: $(if ($null -eq $Found) { 'nothing' } else { "'$Found'" }))" }
    Write-Host "  ok: $What"
}

function Invoke-Msi([string]$Arguments, [int[]]$Accepted = @(0, 3010)) {
    $script:msiRuns++
    $log = Join-Path $Logs "msiexec-$($script:msiRuns).log"
    $line = "$Arguments /qn /l*v `"$log`""
    Write-Host "  msiexec $line"
    # 1618: the previous msiexec has returned, but Windows Installer is still finishing it
    foreach ($attempt in 1..5) {
        $process = Start-Process msiexec.exe -ArgumentList $line -Wait -PassThru
        if ($process.ExitCode -ne 1618) { break }
        Start-Sleep -Seconds 5
    }
    if ($process.ExitCode -notin $Accepted) { throw "msiexec ended with $($process.ExitCode), see $log" }
}

function Install-Msi([string]$Properties = '') {
    Invoke-Msi "/i `"$Msi`" $Properties"
}

function Install-Nsis {
    Write-Host "  $Exe /S"
    $process = Start-Process $Exe -ArgumentList '/S' -Wait -PassThru
    if ($process.ExitCode -ne 0) { throw "the .exe installer ended with $($process.ExitCode)" }
    Assert-That "the .exe installed into $nsisDir" (Test-Path (Join-Path $nsisDir $binary))
    Assert-That "the .exe installed the licences of the fonts" (Test-Path (Join-Path $nsisDir $fontLicenses))
}

# _?= runs the uninstaller in place and waits for it: without it, it starts a copy of itself and returns at once.
# In place it cannot delete itself and its folder, which Tauri's own installer then deletes, as here.
# -Passive: /P instead of /S, with the uninstaller's window. A message box there waits for a click nobody makes, so
# the wait has a limit
function Uninstall-Nsis([string]$Flags = '', [switch]$Passive) {
    $mode = if ($Passive) { '/P' } else { '/S' }
    $line = (@($mode, $Flags, "_?=$nsisDir") | Where-Object { $_ }) -join ' '
    Write-Host "  uninstall.exe $line"
    $process = Start-Process (Join-Path $nsisDir 'uninstall.exe') -ArgumentList $line -PassThru
    # without the handle taken while the process runs, ExitCode stays empty
    $null = $process.Handle
    if (-not $process.WaitForExit(120000)) {
        $process.Kill()
        throw "the .exe uninstaller $line did not end within 2 minutes"
    }
    $process.WaitForExit()
    if ($process.ExitCode -ne 0) { throw "the .exe uninstaller ended with $($process.ExitCode)" }
    Assert-That "the .exe uninstaller removed the app" (-not (Test-Path (Join-Path $nsisDir $binary)))
    Remove-Item $nsisDir -Recurse -Force
}

function Reset-Computer {
    Invoke-Msi "/x `"$Msi`"" -Accepted 0, 3010, 1605
    if (Test-Path (Join-Path $nsisDir 'uninstall.exe')) { Uninstall-Nsis }
    foreach ($dir in @($nsisDir, $programFilesDir, $earlierMsiDir, $chosenDir) + $settings) {
        if (Test-Path $dir) { Remove-Item $dir -Recurse -Force }
    }
    $hkcu.DeleteSubKeyTree($manufacturerKey, $false)
    Remove-Value $runKey $product
}

function Test-Case([string]$Name, [scriptblock]$Body) {
    Write-Host "-- $Name"
    Reset-Computer
    & $Body
}

function Assert-MsiIn([string]$Dir) {
    $recorded = Get-Value $productKey 'InstallDir'
    Assert-That "the .msi recorded its folder $Dir" ($null -ne $recorded -and $recorded.TrimEnd('\') -eq $Dir) $recorded
    Assert-That "the .msi installed into $Dir" (Test-Path (Join-Path $Dir $binary))
    Assert-That "the .msi installed the licences of the fonts" (Test-Path (Join-Path $Dir $fontLicenses))
}

function Assert-NotInProgramFiles {
    Assert-That "nothing was installed into $programFilesDir" (-not (Test-Path (Join-Path $programFilesDir $binary)))
}

function Install-Both {
    Install-Nsis
    Install-Msi
    Assert-MsiIn $programFilesDir
}

# 0.19.1 and earlier wrote the path without quotes
function Set-Autostart([string]$Dir, [switch]$Unquoted) {
    $path = Join-Path $Dir $binary
    if (-not $Unquoted) { $path = "`"$path`"" }
    Set-Value $runKey $product "$path --hidden"
}

function Add-Settings {
    foreach ($dir in $settings) {
        New-Item -ItemType Directory -Force $dir | Out-Null
        Set-Content (Join-Path $dir 'marker.txt') 'settings'
    }
}

function Assert-Settings([bool]$Kept) {
    foreach ($dir in $settings) {
        $marker = Join-Path $dir 'marker.txt'
        Assert-That "$marker is $(if ($Kept) { 'kept' } else { 'deleted' })" ((Test-Path $marker) -eq $Kept)
    }
}

Test-Case '(a) an .msi after an .exe install leaves its folder for Program Files' {
    Install-Both
    Assert-That "the .exe copy in $nsisDir is still there" (Test-Path (Join-Path $nsisDir $binary))
}

Test-Case '(b) an .msi keeps the folder of an earlier .msi install' {
    Set-Value $productKey '' $nsisDir
    Set-Value $productKey 'InstallDir' "$earlierMsiDir\"
    Install-Msi
    Assert-MsiIn $earlierMsiDir
    Assert-NotInProgramFiles
}

Test-Case '(c) INSTALLDIR on the command line wins over the folders of both installers' {
    Set-Value $productKey '' $nsisDir
    Set-Value $productKey 'InstallDir' "$earlierMsiDir\"
    Install-Msi "INSTALLDIR=`"$chosenDir`""
    Assert-MsiIn $chosenDir
}

Test-Case '(c) INSTALLDIR on the command line wins over the folder of an .exe install' {
    Set-Value $productKey '' $nsisDir
    Install-Msi "INSTALLDIR=`"$chosenDir`""
    Assert-MsiIn $chosenDir
    Assert-NotInProgramFiles
}

# what the updater passes (the folder of the running copy, src-tauri/src/updater.rs), for another person of the
# computer, whose HKCU has no InstallDir
Test-Case '(c) INSTALLDIR of an earlier .msi install is taken with nothing in HKCU' {
    Install-Msi "INSTALLDIR=`"$earlierMsiDir`""
    Assert-MsiIn $earlierMsiDir
    Assert-NotInProgramFiles
}

Test-Case '(d) a silent .exe uninstall removes the key of the install folder' {
    Install-Nsis
    Assert-That "the .exe recorded its folder" ((Get-Value $productKey '') -eq $nsisDir) (Get-Value $productKey '')
    Uninstall-Nsis
    Assert-That "HKCU\$manufacturerKey is gone" (-not (Test-Key $manufacturerKey))
}

Test-Case '(d) an .exe uninstall for an update keeps the install folder' {
    Install-Nsis
    Uninstall-Nsis '/UPDATE'
    Assert-That "the folder stays in HKCU\$productKey" ((Get-Value $productKey '') -eq $nsisDir) (Get-Value $productKey '')
}

Test-Case '(d) an .exe uninstall with /DELETEAPPDATA and no .msi copy deletes the settings' {
    Install-Nsis
    Add-Settings
    Uninstall-Nsis '/DELETEAPPDATA'
    Assert-Settings -Kept $false
    Assert-That "HKCU\$manufacturerKey is gone" (-not (Test-Key $manufacturerKey))
}

Test-Case '(d) an .exe uninstall with /DELETEAPPDATA deletes the settings when the .msi copy of InstallDir is gone' {
    Install-Nsis
    Set-Value $productKey 'InstallDir' "$programFilesDir\"
    Add-Settings
    Uninstall-Nsis '/DELETEAPPDATA'
    Assert-Settings -Kept $false
    Assert-That "HKCU\$manufacturerKey is gone" (-not (Test-Key $manufacturerKey))
}

foreach ($flags in '', '/DELETEAPPDATA') {
    Test-Case "(d) an .exe uninstall with flags '$flags' leaves the .msi copy its autostart, settings and InstallDir" {
        Install-Both
        Set-Autostart $programFilesDir -Unquoted:($flags -eq '')
        $autostart = Get-Value $runKey $product
        Add-Settings
        Uninstall-Nsis $flags
        Assert-That "the .exe folder left HKCU\$productKey" ($null -eq (Get-Value $productKey '')) (Get-Value $productKey '')
        Assert-MsiIn $programFilesDir
        Assert-That 'the autostart of the .msi copy is kept' ((Get-Value $runKey $product) -eq $autostart) (Get-Value $runKey $product)
        Assert-Settings -Kept $true
    }
}

Test-Case '(d) a passive .exe uninstall with /DELETEAPPDATA and the .msi copy installed ends without a message' {
    Install-Both
    Add-Settings
    Uninstall-Nsis '/DELETEAPPDATA' -Passive
    Assert-MsiIn $programFilesDir
    Assert-Settings -Kept $true
}

foreach ($unquoted in $false, $true) {
    Test-Case "(d) an .exe uninstall removes an autostart of its own copy, with the .msi copy installed (unquoted: $unquoted)" {
        Install-Both
        Set-Autostart $nsisDir.ToUpperInvariant() -Unquoted:$unquoted
        Uninstall-Nsis
        Assert-That 'the autostart of the .exe copy is removed' ($null -eq (Get-Value $runKey $product)) (Get-Value $runKey $product)
    }
}

Write-Host '-- cleaning up'
Reset-Computer
Write-Host 'All installer checks passed'
