# Packs the built calm-calendar.exe into MSIX.
#
#   npx tauri build --no-bundle
#   .\scripts\build-msix.ps1                 # package .msix, and .msixupload (.msix + symbols) for Partner Center
#   .\scripts\build-msix.ps1 -Register       # install from the folder without signing (needs Developer Mode)
#
# For the Store, Identity values come from Partner Center → Product identity.
# The Store package needs no signature: Microsoft signs it itself.

param(
    [string]$IdentityName = 'CalmCalendar.Dev',
    [string]$Publisher = 'CN=CalmCalendarDev',
    [string]$PublisherDisplayName = 'Arseni',
    [switch]$Register
)

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$tauri = Join-Path $root 'src-tauri'
$exe = Join-Path $tauri 'target\release\calm-calendar.exe'
$pdb = Join-Path $tauri 'target\release\calm_calendar.pdb'
if (-not (Test-Path $exe)) { throw "No $exe. First run: npx tauri build --no-bundle" }
if (-not $Register -and -not (Test-Path $pdb)) { throw "No $pdb next to the exe: the release profile must keep debug info" }

# MSIX version has four numbers; for the Store the last one must be 0
$semver = (Get-Content (Join-Path $tauri 'tauri.conf.json') -Raw | ConvertFrom-Json).version
$version = "$semver.0"

$out = Join-Path $tauri 'target\msix'
$layout = Join-Path $out 'layout'
# a package installed from the folder keeps the exe open: remove it before cleaning the folder
if ($Register) { Get-AppxPackage -Name $IdentityName | Remove-AppxPackage }
if (Test-Path $layout) { Remove-Item $layout -Recurse -Force }
New-Item -ItemType Directory -Force (Join-Path $layout 'Assets') | Out-Null

Copy-Item $exe $layout
Copy-Item (Join-Path $root 'FONT-LICENSES.txt') $layout
foreach ($icon in 'StoreLogo.png', 'Square150x150Logo.png', 'Square44x44Logo.png') {
    Copy-Item (Join-Path $tauri "icons\$icon") (Join-Path $layout 'Assets')
}

$manifest = (Get-Content (Join-Path $tauri 'msix\AppxManifest.xml') -Raw).
    Replace('{{IDENTITY_NAME}}', $IdentityName).
    Replace('{{PUBLISHER}}', $Publisher).
    Replace('{{PUBLISHER_DISPLAY_NAME}}', $PublisherDisplayName).
    Replace('{{VERSION}}', $version)
Set-Content (Join-Path $layout 'AppxManifest.xml') $manifest -Encoding UTF8

if ($Register) {
    Add-AppxPackage -Register (Join-Path $layout 'AppxManifest.xml')
    Get-AppxPackage -Name $IdentityName | Select-Object Name, Version, PackageFamilyName, InstallLocation
    return
}

$setup = Join-Path $layout 'MicrosoftEdgeWebView2Setup.exe'
Invoke-WebRequest -UseBasicParsing -Uri 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' -OutFile $setup
$signature = Get-AuthenticodeSignature -LiteralPath $setup
if ($signature.Status -ne 'Valid' -or
    $signature.SignerCertificate.GetNameInfo('SimpleName', $false) -ne 'Microsoft Corporation') {
    throw 'WebView2 bootstrapper signature is missing, invalid or not from Microsoft Corporation'
}

$makeappx = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\makeappx.exe" |
    Sort-Object FullName -Descending | Select-Object -First 1
if (-not $makeappx) { throw 'No makeappx.exe: install the Windows SDK' }

$name = "CalmCalendar_${version}_x64"
$package = Join-Path $out "$name.msix"
& $makeappx.FullName pack /o /d $layout /p $package
if ($LASTEXITCODE) { throw "makeappx exited with code $LASTEXITCODE" }

Add-Type -AssemblyName System.IO.Compression.FileSystem
function New-Zip([string[]]$Files, [string]$Destination) {
    Remove-Item -LiteralPath $Destination -ErrorAction Ignore
    $zip = [IO.Compression.ZipFile]::Open($Destination, 'Create')
    try {
        foreach ($file in $Files) {
            [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $file, (Split-Path $file -Leaf), 'Optimal') | Out-Null
        }
    } finally { $zip.Dispose() }
}

# the Store upload carries the symbols, so that Partner Center → Health can show stack traces of crashes
$symbols = Join-Path $out "$name.appxsym"
$upload = Join-Path $out "$name.msixupload"
New-Zip $pdb $symbols
New-Zip $package, $symbols $upload
Get-Item $package, $upload | Select-Object FullName, Length
