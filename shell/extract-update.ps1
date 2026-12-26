$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$archive = [IO.Compression.ZipFile]::OpenRead($env:ACTDSH_ARCHIVE)
try {
    [long]$total = 0
    foreach ($entry in $archive.Entries) {
        $name = $entry.FullName.Replace('\', '/')
        $type = ($entry.ExternalAttributes -shr 16) -band 0xf000
        $total += $entry.Length
        if ($name -match '^/|:|//|(^|/)\.{1,2}(/|$)|[ .](/|$)|(^|/)(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|/|$)' -or
            $type -notin 0, 0x4000, 0x8000 -or ($entry.ExternalAttributes -band 0x400) -or $total -gt 8GB) {
            throw 'Unsafe update archive'
        }
    }
    [IO.Compression.ZipFileExtensions]::ExtractToDirectory($archive, $env:ACTDSH_DESTINATION)
}
finally {
    $archive.Dispose()
}
