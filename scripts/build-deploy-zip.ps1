# Builds the source ZIP that Hostinger's Node.js app builds server-side.
#
# Written with .NET's ZipArchive rather than Compress-Archive on purpose.
# Compress-Archive records entry paths with Windows separators ("src\app\..."),
# which Linux unzip treats as one long file name rather than a directory tree --
# so the deploy expands into a heap of files with backslashes in their names and
# the build fails to find anything. Every entry here is written with forward
# slashes explicitly.
#
# Only sources go in. node_modules and .next are rebuilt on the server, and
# shipping them is both enormous and wrong (native binaries are platform
# specific).

param(
    [string]$Root = (Resolve-Path "$PSScriptRoot\..").Path,
    [string]$Out = (Join-Path (Resolve-Path "$PSScriptRoot\..").Path "docs\askraghadai-deploy-source.zip")
)

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$exclude = @(
    '\.git\', '\node_modules\', '\.next\', '\docs\', '\scratchpad\',
    '\.claude\', 'tsconfig.tsbuildinfo', '\sample-data\'
)

if (Test-Path $Out) { Remove-Item $Out -Force }

$files = Get-ChildItem -Path $Root -Recurse -File -Force | Where-Object {
    $path = $_.FullName
    $skip = $false
    foreach ($pattern in $exclude) {
        if ($path -like "*$pattern*") { $skip = $true; break }
    }
    -not $skip
}

$zip = [System.IO.Compression.ZipFile]::Open($Out, [System.IO.Compression.ZipArchiveMode]::Create)
try {
    foreach ($file in $files) {
        $relative = $file.FullName.Substring($Root.Length).TrimStart('\', '/')
        $entryName = $relative -replace '\\', '/'
        [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
            $zip, $file.FullName, $entryName,
            [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null
    }
}
finally {
    $zip.Dispose()
}

# Verify no entry carries a backslash, since that is the failure this exists to
# prevent and it is invisible until the deploy is already broken.
$check = [System.IO.Compression.ZipFile]::OpenRead($Out)
$bad = @($check.Entries | Where-Object { $_.FullName -like '*\*' }).Count
$total = $check.Entries.Count
$check.Dispose()

Write-Output "entries: $total"
Write-Output "backslash entries: $bad"
Write-Output "output: $Out"
if ($bad -gt 0) { throw "ZIP contains $bad entries with backslash paths -- Linux would not extract these correctly." }
