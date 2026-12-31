# Checks the install folders of the built .exe (NSIS) and .msi installers, and what the .exe uninstaller leaves to an
# .msi copy installed next to it (src-tauri/wix/install-dir.wxs, src-tauri/nsis/hooks.nsh).
# Installs and removes the app for real, needs administrator rights and changes HKCU and HKLM: meant for a CI runner.
# OlderExe, OlderMsi: released installers made by Tauri CLI 2.13.0 or earlier. That .msi wrote its folder to HKCU, and
# that .exe looked for its own folder in another value.
#
#   pwsh scripts/installer-checks.ps1 -Exe <...-setup.exe> -Msi <....msi> -OlderExe <...-setup.exe> -OlderMsi <....msi>
#       [-Logs <folder for the msiexec logs>]

param(
    [Parameter(Mandatory)][string]$Exe,
    [Parameter(Mandatory)][string]$Msi,
    [Parameter(Mandatory)][string]$OlderExe,
    [Parameter(Mandatory)][string]$OlderMsi,
    [string]$Logs = (Join-Path ([IO.Path]::GetTempPath()) 'installer-checks')
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

foreach ($installer in $Exe, $Msi, $OlderExe, $OlderMsi) {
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
$exeLink = 'Software\Classes\calmcalendar'
$msiLink = 'Software\Classes\calmcalendar-msi'
$settings = @(Join-Path $env:APPDATA $config.identifier; Join-Path $env:LOCALAPPDATA $config.identifier)

$nsisDir = Join-Path $env:LOCALAPPDATA $product
$programFilesDir = Join-Path $env:ProgramFiles $product
$earlierMsiDir = Join-Path $env:LOCALAPPDATA "Programs\$product"
$chosenDir = Join-Path $env:SystemDrive "Chosen\$product"

$hkcu = [Microsoft.Win32.Registry]::CurrentUser
$hklm = [Microsoft.Win32.RegistryKey]::OpenBaseKey('LocalMachine', 'Registry64')
$nextMsi = Join-Path $Logs 'next.msi'
$script:msiRuns = 0
$script:failed = @()

function Get-Value([string]$Key, [string]$Name, [Microsoft.Win32.RegistryKey]$Root = $hkcu) {
    $handle = $Root.OpenSubKey($Key)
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

function Test-Key([string]$Key, [Microsoft.Win32.RegistryKey]$Root = $hkcu) {
    $handle = $Root.OpenSubKey($Key)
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

function Install-Msi([string]$Properties = '', [string]$Package = $Msi) {
    Invoke-Msi "/i `"$Package`" $Properties"
}

# The .msi of the next release: Windows Installer updates only to another product code, and the same .msi run again
# would repair the install
function New-NextMsi {
    Copy-Item -LiteralPath $Msi -Destination $nextMsi -Force
    $version = [version]$config.version
    $next = "$($version.Major).$($version.Minor).$($version.Build + 1)"
    $set = [Reflection.BindingFlags]::SetProperty
    $call = [Reflection.BindingFlags]::InvokeMethod
    $database = (New-Object -ComObject WindowsInstaller.Installer).OpenDatabase($nextMsi, 1)
    foreach ($property in @{ ProductCode = [guid]::NewGuid().ToString('B').ToUpper(); ProductVersion = $next }.GetEnumerator()) {
        $view = $database.OpenView("UPDATE ``Property`` SET ``Value`` = '$($property.Value)' WHERE ``Property`` = '$($property.Key)'")
        $view.Execute()
        $view.Close()
    }
    # 9: the package code, by which Windows Installer tells one .msi file from another
    $summary = $database.SummaryInformation(1)
    [void][__ComObject].InvokeMember('Property', $set, $null, $summary, @(9, [guid]::NewGuid().ToString('B').ToUpper()))
    [void][__ComObject].InvokeMember('Persist', $call, $null, $summary, $null)
    $database.Commit()
    foreach ($object in $view, $summary, $database) { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($object) }
    # the first view, still held, would keep the file open
    [GC]::Collect()
    [GC]::WaitForPendingFinalizers()
}

# /D= (the folder) has to be the last argument, without quotes
function Install-Nsis([string]$Arguments = '/S', [string]$Package = $Exe, [string]$Dir = $nsisDir) {
    Write-Host "  $Package $Arguments"
    $process = Start-Process $Package -ArgumentList $Arguments -Wait -PassThru
    if ($process.ExitCode -ne 0) { throw "the .exe installer ended with $($process.ExitCode)" }
    Assert-That "the .exe installed into $Dir" (Test-Path (Join-Path $Dir $binary))
    Assert-That "the .exe installed the licences of the fonts" (Test-Path (Join-Path $Dir $fontLicenses))
}

# _?= runs the uninstaller in place and waits for it: without it, it starts a copy of itself and returns at once.
# In place it cannot delete itself and its folder, which Tauri's own installer then deletes, as here.
# -Passive: /P instead of /S, with the uninstaller's window. A message box there waits for a click nobody makes, so
# the wait has a limit
function Uninstall-Nsis([string]$Flags = '', [switch]$Passive, [string]$Dir = $nsisDir) {
    $mode = if ($Passive) { '/P' } else { '/S' }
    $line = (@($mode, $Flags, "_?=$Dir") | Where-Object { $_ }) -join ' '
    Write-Host "  uninstall.exe $line"
    $process = Start-Process (Join-Path $Dir 'uninstall.exe') -ArgumentList $line -PassThru
    # without the handle taken while the process runs, ExitCode stays empty
    $null = $process.Handle
    if (-not $process.WaitForExit(120000)) {
        $process.Kill()
        throw "the .exe uninstaller $line did not end within 2 minutes"
    }
    $process.WaitForExit()
    if ($process.ExitCode -ne 0) { throw "the .exe uninstaller ended with $($process.ExitCode)" }
    Assert-That "the .exe uninstaller removed the app" (-not (Test-Path (Join-Path $Dir $binary)))
    Remove-Item $Dir -Recurse -Force
}

function Reset-Computer {
    foreach ($package in $Msi, $nextMsi, $OlderMsi) { Invoke-Msi "/x `"$package`"" -Accepted 0, 3010, 1605 }
    foreach ($dir in $nsisDir, $chosenDir) {
        if (Test-Path (Join-Path $dir 'uninstall.exe')) { Uninstall-Nsis -Dir $dir }
    }
    foreach ($dir in @($nsisDir, $programFilesDir, $earlierMsiDir, $chosenDir) + $settings) {
        if (Test-Path $dir) { Remove-Item $dir -Recurse -Force }
    }
    foreach ($root in $hkcu, $hklm) { $root.DeleteSubKeyTree($manufacturerKey, $false) }
    Remove-Value $runKey $product
    foreach ($link in $exeLink, $msiLink) { $hkcu.DeleteSubKeyTree($link, $false) }
}

function Test-Case([string]$Name, [scriptblock]$Body) {
    Write-Host "-- $Name"
    Reset-Computer
    # the other cases still run: a build for one more try takes minutes
    try { & $Body } catch {
        Write-Host "  $_"
        $script:failed += "$Name`: $_"
    }
}

function Assert-MsiIn([string]$Dir, [Microsoft.Win32.RegistryKey]$Root = $hklm) {
    $recorded = Get-Value $productKey 'InstallDir' $Root
    Assert-That "the .msi recorded its folder $Dir in $($Root.Name)" ($null -ne $recorded -and $recorded.TrimEnd('\') -eq $Dir) $recorded
    Assert-That "the .msi installed into $Dir" (Test-Path (Join-Path $Dir $binary))
    Assert-That "the .msi installed the licences of the fonts" (Test-Path (Join-Path $Dir $fontLicenses))
}

function Assert-NotInProgramFiles {
    Assert-That "nothing was installed into $programFilesDir" (-not (Test-Path (Join-Path $programFilesDir $binary)))
}

function Assert-NoMsiValuesInHkcu {
    foreach ($name in 'InstallDir', 'Desktop Shortcut', 'Start Menu Shortcut', 'Uninstaller Shortcut') {
        $value = Get-Value $productKey $name
        Assert-That "'$name' of an .msi is not in HKCU" ($null -eq $value) $value
    }
}

function Install-Both([switch]$Older) {
    Install-Nsis
    if ($Older) {
        Install-Msi -Package $OlderMsi
        Assert-MsiIn $programFilesDir $hkcu
    } else {
        Install-Msi
        Assert-MsiIn $programFilesDir
    }
}

# 0.19.1 and earlier wrote the path without quotes
function Set-Autostart([string]$Dir, [switch]$Unquoted) {
    $path = Join-Path $Dir $binary
    if (-not $Unquoted) { $path = "`"$path`"" }
    Set-Value $runKey $product "$path --hidden"
}

# As the .exe copy does at its start (src-tauri/src/link.rs)
function Set-ExeLink([string]$Dir = $nsisDir) {
    Set-Value $exeLink 'URL Protocol' ''
    Set-Value "$exeLink\shell\open\command" '' "`"$(Join-Path $Dir $binary)`" `"%1`""
}

function Assert-Link([string]$Link, [string]$Dir) {
    Assert-That "HKCU\$Link is marked as a link" ('' -eq (Get-Value $Link 'URL Protocol')) (Get-Value $Link 'URL Protocol')
    $command = Get-Value "$Link\shell\open\command" ''
    Assert-That "HKCU\$Link starts the app in $Dir" ($command -eq "`"$(Join-Path $Dir $binary)`" `"%1`"") $command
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

New-NextMsi

Test-Case '(a) an .msi after an .exe install leaves its folder for Program Files' {
    Install-Both
    Assert-That "the .exe copy in $nsisDir is still there" (Test-Path (Join-Path $nsisDir $binary))
}

Test-Case '(b) an .msi keeps the folder an earlier .msi recorded in HKCU' {
    Set-Value $productKey '' $nsisDir
    Set-Value $productKey 'InstallDir' "$earlierMsiDir\"
    Install-Msi
    Assert-MsiIn $earlierMsiDir
    Assert-NotInProgramFiles
}

foreach ($case in @(
        @{ Dir = $chosenDir; Nsis = $false }
        @{ Dir = $chosenDir; Nsis = $true }
        @{ Dir = $programFilesDir; Nsis = $true }
    )) {
    Test-Case "(b) two updates in a row keep the folder $($case.Dir) of a released .msi (with the folder of an .exe install in HKCU: $($case.Nsis))" {
        if ($case.Nsis) { Set-Value $productKey '' $nsisDir }
        Install-Msi "INSTALLDIR=`"$($case.Dir)`"" $OlderMsi
        Assert-MsiIn $case.Dir $hkcu
        foreach ($package in $Msi, $nextMsi) {
            Install-Msi -Package $package
            Assert-MsiIn $case.Dir
            Assert-NoMsiValuesInHkcu
        }
        if ($case.Dir -ne $programFilesDir) { Assert-NotInProgramFiles }
        Assert-That 'the folder of the .exe install in HKCU is untouched' (((Get-Value $productKey '') -eq $nsisDir) -eq $case.Nsis) (Get-Value $productKey '')
    }
}

# the InstallDir of an .msi of Tauri CLI 2.13.0 stays in the HKCU of one person when another one updates or removes it
Test-Case '(b) the folder in HKLM wins over an InstallDir left in HKCU' {
    Install-Msi "INSTALLDIR=`"$chosenDir`""
    Set-Value $productKey '' $nsisDir
    Set-Value $productKey 'InstallDir' "$earlierMsiDir\"
    Install-Msi -Package $nextMsi
    Assert-MsiIn $chosenDir
    Assert-NotInProgramFiles
}

Test-Case '(c) INSTALLDIR on the command line wins over the folders of all installers' {
    Install-Msi
    Set-Value $productKey '' $nsisDir
    Set-Value $productKey 'InstallDir' "$earlierMsiDir\"
    Install-Msi "INSTALLDIR=`"$chosenDir`"" $nextMsi
    Assert-MsiIn $chosenDir
    Assert-NotInProgramFiles
}

Test-Case '(c) INSTALLDIR on the command line wins over the folder of an .exe install' {
    Set-Value $productKey '' $nsisDir
    Install-Msi "INSTALLDIR=`"$chosenDir`""
    Assert-MsiIn $chosenDir
    Assert-NotInProgramFiles
}

# what the updater passes (the folder of the running copy, src-tauri/src/updater.rs), for another person of the
# computer, whose HKCU has no InstallDir of the .msi of Tauri CLI 2.13.0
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

Test-Case '(d) two updates in a row keep the chosen folder of a released .exe' {
    Install-Nsis "/S /D=$chosenDir" $OlderExe $chosenDir
    $binaryHash = (Get-FileHash (Join-Path $chosenDir $binary)).Hash
    foreach ($update in 1, 2) {
        Install-Nsis '/S /UPDATE' -Dir $chosenDir
        Assert-That "nothing was installed into $nsisDir" (-not (Test-Path (Join-Path $nsisDir $binary)))
    }
    Assert-That 'the app was replaced' ((Get-FileHash (Join-Path $chosenDir $binary)).Hash -ne $binaryHash)
}

Test-Case '(d) an .exe uninstall for an update leaves the folder in HKCU' {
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

Test-Case '(d) an .exe uninstall with /DELETEAPPDATA deletes the settings when the .msi copy of InstallDir in HKCU is gone' {
    Install-Nsis
    Set-Value $productKey 'InstallDir' "$programFilesDir\"
    Add-Settings
    Uninstall-Nsis '/DELETEAPPDATA'
    Assert-Settings -Kept $false
    Assert-That "HKCU\$manufacturerKey is gone" (-not (Test-Key $manufacturerKey))
}

foreach ($older in $false, $true) {
    foreach ($flags in '', '/DELETEAPPDATA') {
        Test-Case "(d) an .exe uninstall with flags '$flags' leaves the .msi copy its autostart, settings and InstallDir (a released .msi: $older)" {
            Install-Both -Older:$older
            Set-Autostart $programFilesDir -Unquoted:($flags -eq '')
            $autostart = Get-Value $runKey $product
            Add-Settings
            Uninstall-Nsis $flags
            Assert-That "the .exe folder left HKCU\$productKey" ($null -eq (Get-Value $productKey '')) (Get-Value $productKey '')
            Assert-MsiIn $programFilesDir $(if ($older) { $hkcu } else { $hklm })
            Assert-That 'the autostart of the .msi copy is kept' ((Get-Value $runKey $product) -eq $autostart) (Get-Value $runKey $product)
            Assert-Settings -Kept $true
        }
    }
}

Test-Case '(d) an .exe uninstall with /DELETEAPPDATA keeps the settings of the .msi copy with an InstallDir left in HKCU' {
    Install-Both
    Set-Value $productKey 'InstallDir' "$earlierMsiDir\"
    Add-Settings
    Uninstall-Nsis '/DELETEAPPDATA'
    Assert-MsiIn $programFilesDir
    Assert-Settings -Kept $true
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

Test-Case '(d) an .exe uninstall removes its link of the notifications, not that of the .msi, and an update keeps it' {
    Install-Both
    Set-ExeLink
    Uninstall-Nsis '/UPDATE'
    Assert-Link $exeLink $nsisDir
    Install-Nsis
    Uninstall-Nsis
    Assert-That "HKCU\$exeLink is gone" (-not (Test-Key $exeLink))
    Assert-Link $msiLink $programFilesDir
}

Test-Case '(d) an .exe uninstall leaves a link that starts the app in another folder' {
    Install-Nsis
    Set-ExeLink $chosenDir
    Uninstall-Nsis
    Assert-Link $exeLink $chosenDir
}

Test-Case '(e) an .msi registers its link of the notifications, keeps it in an update and removes it alone' {
    Install-Nsis
    Set-ExeLink
    foreach ($package in $Msi, $nextMsi) {
        Install-Msi "INSTALLDIR=`"$chosenDir`"" $package
        Assert-Link $msiLink $chosenDir
    }
    Invoke-Msi "/x `"$nextMsi`""
    Assert-That "HKCU\$msiLink is gone" (-not (Test-Key $msiLink))
    Assert-Link $exeLink $nsisDir
}

foreach ($nsis in $false, $true) {
    Test-Case "(e) an .msi uninstall leaves only the folder of an .exe install in the registry (there is one: $nsis)" {
        if ($nsis) { Install-Nsis }
        Install-Msi "INSTALLDIR=`"$chosenDir`""
        Invoke-Msi "/x `"$Msi`""
        Assert-That "HKLM\$manufacturerKey is gone" (-not (Test-Key $manufacturerKey $hklm))
        Assert-NoMsiValuesInHkcu
        Assert-That "HKCU\$productKey is there: $nsis" ((Test-Key $productKey) -eq $nsis)
        Assert-That "the app left $chosenDir" (-not (Test-Path (Join-Path $chosenDir $binary)))
        if ($nsis) { Assert-That "the .exe copy in $nsisDir is still there" (Test-Path (Join-Path $nsisDir $binary)) }
    }
}

Write-Host '-- cleaning up'
Reset-Computer
if ($script:failed) { throw "$($script:failed.Count) installer checks failed:`n$($script:failed -join "`n")" }
Write-Host 'All installer checks passed'
