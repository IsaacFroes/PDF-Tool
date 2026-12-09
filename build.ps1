<#
.SYNOPSIS
  Builds the shareable versions of PDF Tool (Windows, macOS, Linux) into the dist folder.

.DESCRIPTION
  Creates:
    dist\PDF-Tool-<version>-Setup.exe     installer (per user, no admin rights needed)
    dist\PDF-Tool-<version>-portable.zip  unzip anywhere and run "PDF Tool.exe"
    dist\PDF-Tool-<version>-mac-linux.tar.gz  for macOS and Linux (runs server.py)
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

# The macOS and Linux package is a .tar.gz, which keeps the "executable" mark that
# its start scripts need (Windows' ZIP writer can't record it). Plain ustar format.
function New-TarGz {
    param([string]$Source, [string]$Destination, [string]$Prefix, [string[]]$Executable = @())
    $source = (Resolve-Path $Source).Path.TrimEnd('\')
    $mtime = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    $file = [IO.File]::Create($Destination)
    $gzip = New-Object IO.Compression.GZipStream($file, [IO.Compression.CompressionLevel]::Optimal)
    try {
        $writeHeader = {
            param([string]$Name, [long]$Size, [string]$Mode, [string]$Type)
            $header = New-Object byte[] 512
            $put = {
                param([string]$Text, [int]$Offset, [int]$Length)
                $bytes = [Text.Encoding]::UTF8.GetBytes($Text)
                if ($bytes.Length -gt $Length) { throw "Path too long for the tar file: $Text" }
                [Array]::Copy($bytes, 0, $header, $Offset, $bytes.Length)
            }
            & $put $Name 0 100
            & $put "$Mode`0" 100 8
            & $put "0000000`0" 108 8
            & $put "0000000`0" 116 8
            & $put ([Convert]::ToString($Size, 8).PadLeft(11, '0') + "`0") 124 12
            & $put ([Convert]::ToString($mtime, 8).PadLeft(11, '0') + "`0") 136 12
            & $put '        ' 148 8
            & $put $Type 156 1
            & $put "ustar`0" 257 6
            & $put '00' 263 2
            $sum = 0
            foreach ($b in $header) { $sum += $b }
            & $put ([Convert]::ToString($sum, 8).PadLeft(6, '0') + "`0 ") 148 8
            $gzip.Write($header, 0, 512)
        }
        & $writeHeader $Prefix 0 '0000755' '5'
        Get-ChildItem $source -Recurse | Sort-Object FullName | ForEach-Object {
            $name = $Prefix + $_.FullName.Substring($source.Length + 1).Replace('\', '/')
            if ($_.PSIsContainer) {
                & $writeHeader "$name/" 0 '0000755' '5'
                return
            }
            $data = [IO.File]::ReadAllBytes($_.FullName)
            $mode = if ($Executable -contains $_.Name) { '0000755' } else { '0000644' }
            & $writeHeader $name $data.Length $mode '0'
            $gzip.Write($data, 0, $data.Length)
            $pad = (512 - $data.Length % 512) % 512
            if ($pad) { $gzip.Write((New-Object byte[] $pad), 0, $pad) }
        }
        $gzip.Write((New-Object byte[] 1024), 0, 1024)
    }
    finally {
        $gzip.Dispose()
        $file.Dispose()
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
Copy-Item (Join-Path $root 'README.md'), (Join-Path $root 'LICENSE'), (Join-Path $root 'server.py') $stage

Write-Step 'Compiling PDF Tool.exe'
Invoke-Csc -Out (Join-Path $stage 'PDF Tool.exe') -Sources "$packaging\launcher.cs", "$packaging\signing.cs", $buildInfo -Options '/reference:System.Core.dll', '/reference:System.Security.dll'

Write-Step 'Creating the portable ZIP'
$portable = Join-Path $distDir "PDF-Tool-$Version-portable.zip"
New-Zip -Source $stage -Destination $portable -Prefix 'PDF Tool/'

Write-Step 'Creating the macOS and Linux package'
$unixStage = Join-Path $buildDir 'mac-linux'
New-Item -ItemType Directory $unixStage | Out-Null
Copy-Item (Join-Path $root 'app') $unixStage -Recurse
Copy-Item (Join-Path $root 'README.md'), (Join-Path $root 'LICENSE'), (Join-Path $root 'server.py') $unixStage
# Git may check scripts out with Windows line endings, which sh can't run.
$startScript = (Get-Content (Join-Path $packaging 'start.sh') -Raw).Replace("`r`n", "`n")
$utf8 = New-Object Text.UTF8Encoding($false)
foreach ($name in 'start.sh', 'Start PDF Tool.command') {
    [IO.File]::WriteAllText((Join-Path $unixStage $name), $startScript, $utf8)
}
New-TarGz -Source $unixStage -Destination (Join-Path $distDir "PDF-Tool-$Version-mac-linux.tar.gz") -Prefix 'PDF Tool/' -Executable 'start.sh', 'Start PDF Tool.command'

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
# Unix line endings, so "sha256sum -c SHA256SUMS.txt" works on macOS and Linux too.
$sums = Get-ChildItem $distDir -File | Where-Object Name -ne 'SHA256SUMS.txt' |
    ForEach-Object { '{0}  {1}' -f (Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLower(), $_.Name }
[IO.File]::WriteAllText((Join-Path $distDir 'SHA256SUMS.txt'), (($sums -join "`n") + "`n"), [Text.Encoding]::ASCII)

Write-Step "Done. Files in $distDir"
Get-ChildItem $distDir -File | ForEach-Object { '    {0,-38} {1,8:N0} KB' -f $_.Name, ($_.Length / 1KB) }
