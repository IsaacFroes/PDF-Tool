<#
.SYNOPSIS
  Builds PDF Tool for Windows into the dist folder: the installer and the portable ZIP.

.DESCRIPTION
  Output:
    dist\PDF-Tool-<version>-Setup.exe     installer (per user, no admin rights needed)
    dist\PDF-Tool-<version>-portable.zip  unzip anywhere and run "PDF Tool.exe"
    dist\SHA256SUMS.txt                   checksums of the files above

  Needs nothing installed beyond Windows itself: it uses PowerShell and the built-in .NET
  Framework C# compiler. The first time it downloads Electron, the engine that draws PDF
  Tool's window, and keeps it in .cache. packaging\electron.json says which version, and
  the checksums it must have. Double-click build.cmd, or run:
    powershell -ExecutionPolicy Bypass -File build.ps1 [-Version 1.2.3]

  The macOS and Linux packages are built by packaging/build-unix.sh.

.PARAMETER Version
  Version number to stamp on the build. Defaults to the one in packaging\VERSION.
#>
param(
    [string]$Version
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$root = $PSScriptRoot
$packaging = Join-Path $root 'packaging'
$buildDir = Join-Path $root 'build'
$distDir = Join-Path $root 'dist'
$cacheDir = Join-Path $root '.cache'

if (-not $Version) { $Version = (Get-Content (Join-Path $packaging 'VERSION') -Raw).Trim() }
if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw "Version must look like 1.2.3 (got '$Version')." }

$csc = @(
    "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe",
    "$env:WINDIR\Microsoft.NET\Framework\v4.0.30319\csc.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $csc) { throw 'The .NET Framework 4 C# compiler (csc.exe) was not found. It ships with Windows 10 and 11.' }

Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem

function Write-Step([string]$Text) { Write-Host "==> $Text" -ForegroundColor Cyan }

# A file from the internet, only with the checksum it must have. Downloaded once.
function Get-Download {
    param([string]$Url, [string]$Sha256)
    $file = Join-Path $cacheDir (Split-Path $Url -Leaf)
    if (-not (Test-Path $file)) {
        Write-Step "Downloading $(Split-Path $Url -Leaf)"
        New-Item -ItemType Directory -Force $cacheDir | Out-Null
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        (New-Object Net.WebClient).DownloadFile($Url, "$file.part")
        Move-Item "$file.part" $file
    }
    $actual = (Get-FileHash $file -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actual -ne $Sha256) {
        Remove-Item $file
        throw "$(Split-Path $file -Leaf) doesn't have the checksum in packaging\electron.json (it has $actual)."
    }
    $file
}

# ZipFile.CreateFromDirectory in Windows PowerShell writes "\" into entry names,
# which some unzip tools don't treat as folders. Build it with "/".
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

# Electron's program can also act as plain Node.js, or let itself be debugged, when
# asked to from outside. PDF Tool needs none of it, so it's switched off for good: these
# "fuses" are characters after a mark in the program, "1" for on and "0" for off.
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Text;
public static class Fuses
{
    public static void TurnOff(string exe, params int[] fuses)
    {
        byte[] program = File.ReadAllBytes(exe);
        byte[] mark = Encoding.ASCII.GetBytes("dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX");
        int found = -1;
        for (int i = Array.IndexOf(program, mark[0]); i >= 0 && i < program.Length - 64; i = Array.IndexOf(program, mark[0], i + 1))
        {
            int n = 1;
            while (n < mark.Length && program[i + n] == mark[n]) n++;
            if (n < mark.Length) continue;
            if (found >= 0) throw new Exception("The fuses' mark is in the program twice.");
            found = i + mark.Length;
        }
        if (found < 0 || program[found] != 1) throw new Exception("The fuses weren't found, or are of a kind this script doesn't know.");
        using (var file = new FileStream(exe, FileMode.Open, FileAccess.ReadWrite))
        {
            foreach (int fuse in fuses)
            {
                if (fuse >= program[found + 1] || (program[found + 2 + fuse] != '0' && program[found + 2 + fuse] != '1')) throw new Exception("Fuse " + fuse + " isn't there.");
                file.Position = found + 2 + fuse;
                file.WriteByte((byte)'0');
            }
        }
    }
}
'@

Write-Step "Building PDF Tool $Version"
$engine = Get-Content (Join-Path $packaging 'electron.json') -Raw | ConvertFrom-Json
$electron = Get-Download "https://github.com/electron/electron/releases/download/v$($engine.version)/electron-v$($engine.version)-win32-x64.zip" $engine.sha256.'win32-x64'
$rcedit = Get-Download "https://github.com/electron/rcedit/releases/download/v$($engine.rcedit.version)/rcedit-x64.exe" $engine.rcedit.sha256

foreach ($dir in $buildDir, $distDir) {
    if (Test-Path $dir) { Remove-Item $dir -Recurse -Force }
    New-Item -ItemType Directory $dir | Out-Null
}

# Version information compiled into the programs written here.
$buildInfo = Join-Path $buildDir 'BuildInfo.cs'
@"
using System.Reflection;
[assembly: AssemblyProduct("PDF Tool")]
[assembly: AssemblyVersion("$Version.0")]
[assembly: AssemblyFileVersion("$Version.0")]
[assembly: AssemblyInformationalVersion("$Version")]
static class BuildInfo { public const string Version = "$Version"; }
"@ | Set-Content $buildInfo -Encoding UTF8

Write-Step 'Unpacking Electron'
$stage = Join-Path $buildDir 'PDF Tool'
[IO.Compression.ZipFile]::ExtractToDirectory($electron, $stage)
Remove-Item (Join-Path $stage 'resources\default_app.asar')
Rename-Item (Join-Path $stage 'LICENSE') 'LICENSE.electron.txt'
# The engine's own few texts, in the languages PDF Tool speaks.
Get-ChildItem (Join-Path $stage 'locales') | Where-Object Name -notin 'en-US.pak', 'en-GB.pak', 'es.pak', 'es-419.pak', 'pt-BR.pak', 'pt-PT.pak' | Remove-Item

Write-Step 'Creating PDF Tool.exe'
$exe = Join-Path $stage 'PDF Tool.exe'
Rename-Item (Join-Path $stage 'electron.exe') 'PDF Tool.exe'
[Fuses]::TurnOff($exe, @(0, 2, 3, 7)) # run as Node, NODE_OPTIONS, --inspect, extra rights for file://
& $rcedit $exe --set-icon "$packaging\pdftool.ico" `
    --set-file-version "$Version.0" --set-product-version $Version `
    --set-version-string ProductName 'PDF Tool' --set-version-string FileDescription 'PDF Tool' `
    --set-version-string CompanyName 'PDF Tool' --set-version-string LegalCopyright 'MIT License' `
    --set-version-string InternalName 'PDF Tool' --set-version-string OriginalFilename 'PDF Tool.exe'
if ($LASTEXITCODE -ne 0) { throw 'Setting the icon of PDF Tool.exe failed.' }

Write-Step 'Adding the app'
$app = Join-Path $stage 'resources\app'
Copy-Item (Join-Path $root 'desktop') $app -Recurse
Copy-Item (Join-Path $root 'app') (Join-Path $app 'www') -Recurse
$package = Get-Content (Join-Path $app 'package.json') -Raw
[IO.File]::WriteAllText((Join-Path $app 'package.json'), $package.Replace('"version": "0.0.0"', "`"version`": `"$Version`""))
Copy-Item (Join-Path $root 'README.md'), (Join-Path $root 'LICENSE') $stage
Invoke-Csc -Out (Join-Path $stage 'resources\PDF Tool Helper.exe') -Sources "$packaging\helper.cs", "$packaging\signing.cs", $buildInfo -Options '/reference:System.Core.dll', '/reference:System.Security.dll', "/resource:$packaging\eu-authorities.txt,PDFTool.eu-authorities.txt"

Write-Step 'Creating the portable ZIP'
New-Zip -Source $stage -Destination (Join-Path $distDir "PDF-Tool-$Version-portable.zip") -Prefix 'PDF Tool/'

Write-Step 'Creating the installer'
$installerSources = "$packaging\installer.cs", "$packaging\shell.cs", $buildInfo
$installerOptions = @(
    '/reference:System.IO.Compression.dll', '/reference:System.IO.Compression.FileSystem.dll',
    "/resource:$packaging\logo.png,PDFTool.logo.png"
)
Invoke-Csc -Out (Join-Path $stage 'Uninstall.exe') -Sources $installerSources -Options $installerOptions
$payload = Join-Path $buildDir 'payload.zip'
New-Zip -Source $stage -Destination $payload
$setup = Join-Path $distDir "PDF-Tool-$Version-Setup.exe"
Invoke-Csc -Out $setup -Sources $installerSources -Options ($installerOptions + "/resource:$payload,PDFTool.payload.zip")
Remove-Item $payload

Write-Step 'Writing checksums'
# Unix line endings, so "sha256sum -c SHA256SUMS.txt" works on macOS and Linux too.
$sums = Get-ChildItem $distDir -File | Where-Object Name -ne 'SHA256SUMS.txt' |
    ForEach-Object { '{0}  {1}' -f (Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant(), $_.Name }
[IO.File]::WriteAllText((Join-Path $distDir 'SHA256SUMS.txt'), (($sums -join "`n") + "`n"), [Text.Encoding]::ASCII)

Write-Step "Done. Files in $distDir"
Get-ChildItem $distDir -File | ForEach-Object { '    {0,-38} {1,8:N0} KB' -f $_.Name, ($_.Length / 1KB) }
