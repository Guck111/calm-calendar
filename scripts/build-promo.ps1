# Builds the debug app on demo data for promo screenshots and videos.
#
#   npm run build:promo                        demo data as in the mock
#   npm run build:promo -- -Lang ja            demo data translated to Japanese
#   npm run build:promo -- -Lang ja -Run       the same, then start the app
#
# Without npm: .\scripts\build-promo.ps1 -Lang ja -Run
#
# -Lang takes a file name from promo/dictionaries, so far only "ja".
# The interface language is the one chosen in the app settings or, by default, the Windows
# language. It also picks the demo data: Russian for a Russian interface, English for any other.
# -Lang translates only the English data, so choose a non-Russian interface (for -Lang ja: Japanese).
#
# The app goes to src-tauri/target/promo, and nothing of it stays where the app tests and the other builds look. The
# folder inside ends with target\debug: an app elsewhere counts as installed and shows no Windows notifications.
#
# New language: add promo/dictionaries/<code>.ts exporting "exact" (whole strings) and "prefixes"
# (beginnings of long strings) with the same keys as ja.ts.

param([switch]$Run, [string]$Lang)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$built = Join-Path $root "src-tauri\target\debug\calm-calendar.exe"
$exe = Join-Path $root "src-tauri\target\promo\target\debug\calm-calendar.exe"

Get-Process calm-calendar -ErrorAction SilentlyContinue |
  Where-Object { $_.Path -in $exe, $built } | Stop-Process -Force

Push-Location $root
try {
  if ($Lang) {
    $env:PROMO_LANG = $Lang
    npm run typecheck
    if ($LASTEXITCODE) { throw "tsc failed" }
    npx vite build --mode e2e --config promo/vite.config.ts
  } else {
    npm run build:e2e
  }
  if ($LASTEXITCODE) { throw "web build failed" }

  $env:TAURI_CONFIG = (Get-Content (Join-Path $root "src-tauri\tauri.e2e.conf.json") -Raw | ConvertFrom-Json |
    Select-Object identifier | ConvertTo-Json -Compress)

  Push-Location (Join-Path $root "src-tauri")
  try {
    cargo build --features tauri/custom-protocol
    if ($LASTEXITCODE) { throw "cargo build failed" }
  } finally { Pop-Location }
  New-Item -ItemType Directory -Force (Split-Path -Parent $exe) | Out-Null
  Move-Item -Force $built $exe
} finally {
  Remove-Item -Recurse -Force (Join-Path $root "dist") -ErrorAction SilentlyContinue
  Remove-Item Env:PROMO_LANG, Env:TAURI_CONFIG -ErrorAction SilentlyContinue
  Pop-Location
}

Write-Host "Built: $exe"
if ($Run) { Start-Process $exe }
