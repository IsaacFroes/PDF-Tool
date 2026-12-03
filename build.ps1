<#
.SYNOPSIS
  Builds the shareable Windows version of PDF Tool into the dist folder.

.DESCRIPTION
  Creates:
    dist\PDF-Tool-<version>-Setup.exe     installer (per user, no admin rights needed)
    dist\PDF-Tool-<version>-portable.zip  unzip anywhere and run "PDF Tool.exe"
    dist\SHA256SUMS.txt                   checksums of the files above

  Uses only what ships with Windows 10 and 11: PowerShell and the .NET Framework 4
  C# compiler. Double-click build.cmd, or run:
    powershell -ExecutionPolicy Bypass -File build.ps1 [-Version 1.2.3]

.PARAMETER Version
  Version number to stamp on the build. Defaults to the one in packaging\VERSION.
#>
[CmdletBinding()]
param(
    [string]$Version
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 3

$root = $PSScriptRoot
$packaging = Join-Path $root 'packaging'
$buildDir = Join-Path $root 'build'
$distDir = Join-Path $root 'dist'

if (-not $Version) { $Version = (Get-Content (Join-Path $packaging 'VERSION') -Raw).Trim() }
if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw "Version must look like 1.2.3 (got '$Version')." }

$csc = @(
    "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe",
    "$env:WINDIR\Microsoft.NET\Framework\v4.0.30319\csc.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $csc) { throw 'The .NET Framework 4 C# compiler (csc.exe) was not found. It ships with Windows 10 and 11.' }

Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem

function Write-Step([string]$Text) { Write-Host "==> $Text" -ForegroundColor Cyan }

# ZipFile.CreateFromDirectory in Windows PowerShell writes "\" into entry names,
# which macOS and Linux unzip tools don't treat as folders. Build it with "/".
function New-Zip {
    param([string]$Source, [string]$Destination, [string]$Prefix = '')
    $source = (Resolve-Path $Source).Path.TrimEnd('\')
    $zip = [IO.Compression.ZipFile]::Open($Destination, [IO.Compression.ZipArchiveMode]::Create)
    try {
        Get-ChildItem $source -Recurse -File | ForEach-Object {
            $name = $Prefix + $_.FullName.Substring($source.Length + 1).Replace('\', '/')
            [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $_.FullName, $name, [IO.Compression.CompressionLevel]::Optimal)
        }
    }
    finally {
        $zip.Dispose()
    }
}

function Invoke-Csc {
    param([string]$Out, [string[]]$Sources, [string[]]$Options = @())
    $cscArgs = @(
        '/nologo', '/target:winexe', '/optimize+', '/platform:anycpu', '/codepage:65001',
        "/win32icon:$packaging\pdftool.ico", "/win32manifest:$packaging\app.manifest",
        '/reference:System.Windows.Forms.dll', '/reference:System.Drawing.dll',
        "/out:$Out"
    ) + $Options + $Sources
    & $csc @cscArgs
    if ($LASTEXITCODE -ne 0) { throw "Compiling $(Split-Path $Out -Leaf) failed." }
}

Write-Step "Building PDF Tool $Version"
foreach ($dir in $buildDir, $distDir) {
    if (Test-Path $dir) { Remove-Item $dir -Recurse -Force }
    New-Item -ItemType Directory $dir | Out-Null
}

# Version information compiled into every program.
$buildInfo = Join-Path $buildDir 'BuildInfo.cs'
@"
using System.Reflection;
[assembly: AssemblyProduct("PDF Tool")]
[assembly: AssemblyVersion("$Version.0")]
[assembly: AssemblyFileVersion("$Version.0")]
[assembly: AssemblyInformationalVersion("$Version")]
static class BuildInfo { public const string Version = "$Version"; }
"@ | Set-Content $buildInfo -Encoding UTF8

Write-Step 'Collecting files'
$stage = Join-Path $buildDir 'PDF Tool'
New-Item -ItemType Directory $stage | Out-Null
Copy-Item (Join-Path $root 'app') $stage -Recurse
Copy-Item (Join-Path $root 'README.md'), (Join-Path $root 'server.py') $stage

Write-Step 'Compiling PDF Tool.exe'
Invoke-Csc -Out (Join-Path $stage 'PDF Tool.exe') -Sources "$packaging\launcher.cs", "$packaging\signing.cs", $buildInfo -Options '/reference:System.Core.dll', '/reference:System.Security.dll'

Write-Step 'Creating the portable ZIP'
$portable = Join-Path $distDir "PDF-Tool-$Version-portable.zip"
New-Zip -Source $stage -Destination $portable -Prefix 'PDF Tool/'

Write-Step 'Compiling the uninstaller and installer'
$installerOptions = @(
    '/reference:System.IO.Compression.dll', '/reference:System.IO.Compression.FileSystem.dll',
    "/resource:$packaging\logo.png,PDFTool.logo.png"
)
Invoke-Csc -Out (Join-Path $stage 'Uninstall.exe') -Sources "$packaging\installer.cs", $buildInfo -Options $installerOptions
$payload = Join-Path $buildDir 'payload.zip'
New-Zip -Source $stage -Destination $payload
$setup = Join-Path $distDir "PDF-Tool-$Version-Setup.exe"
Invoke-Csc -Out $setup -Sources "$packaging\installer.cs", $buildInfo -Options ($installerOptions + "/resource:$payload,PDFTool.payload.zip")

Write-Step 'Writing checksums'
Get-ChildItem $distDir -File |
    ForEach-Object { '{0}  {1}' -f (Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLower(), $_.Name } |
    Set-Content (Join-Path $distDir 'SHA256SUMS.txt') -Encoding ASCII

Write-Step "Done. Files in $distDir"
Get-ChildItem $distDir -File | ForEach-Object { '    {0,-34} {1,8:N0} KB' -f $_.Name, ($_.Length / 1KB) }
