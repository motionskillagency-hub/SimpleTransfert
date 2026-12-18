param(
    [Parameter(Mandatory = $true)]
    [string]$Version
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root

if ($Version -notmatch '^\d+\.\d+\.\d+$') {
    throw "Version invalide : '$Version' (format attendu : 1.2.3)"
}

# Cargo et Tauri CLI
$env:Path = "$env:USERPROFILE\.cargo\bin;" + $env:Path

# Écriture UTF-8 SANS BOM (Set-Content -Encoding UTF8 ajoute un BOM sous Windows PowerShell 5.1)
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

function Write-Utf8NoBom {
    param([string]$Path, [string]$Text)
    [System.IO.File]::WriteAllText($Path, $Text, $utf8NoBom)
}

# Mise à jour de la version dans les fichiers de configuration
$cargoToml = Join-Path $root "src-tauri\Cargo.toml"
$tauriConf = Join-Path $root "src-tauri\tauri.conf.json"

$cargoText = [System.IO.File]::ReadAllText($cargoToml, [System.Text.Encoding]::UTF8)
$cargoText = $cargoText -replace '(?m)^version = "[^"]+"', "version = `"$Version`""
Write-Utf8NoBom $cargoToml $cargoText

$confText = [System.IO.File]::ReadAllText($tauriConf, [System.Text.Encoding]::UTF8)
$confText = $confText -replace '"version": "[^"]+"', "`"version`": `"$Version`""
Write-Utf8NoBom $tauriConf $confText

# Vérification : le JSON doit être lisible avant de lancer le build
$null = Get-Content $tauriConf -Raw | ConvertFrom-Json
Write-Host "Version $Version appliquée (UTF-8 sans BOM)." -ForegroundColor Cyan

# Build de production (installateurs NSIS et MSI)
cargo tauri build
if ($LASTEXITCODE -ne 0) {
    throw "cargo tauri build a échoué (code $LASTEXITCODE)."
}

$bundle = Join-Path $root "src-tauri\target\release\bundle"
Get-ChildItem $bundle -Recurse -Include "*$Version*" | ForEach-Object { Write-Host $_.FullName }
