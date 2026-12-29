#requires -Version 7.0
[CmdletBinding()]
param([ValidateSet('Install','Check','Remove')][string]$Action = 'Check')

$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'This registration helper supports Windows only.' }
$root = (Resolve-Path -LiteralPath $PSScriptRoot).ProviderPath
$directory = Join-Path $HOME '.agents\skills'
$link = Join-Path $directory 'threadmark'
foreach ($file in @('rename.mjs','SKILL.md','agents\openai.yaml','settings.json','projects.json',
                    'src\sidebar.mjs','src\sidebar.ps1',
                    'src\app-server.mjs','src\naming.mjs','src\threadmark.mjs','src\startup.mjs')) {
    if (-not (Test-Path -LiteralPath (Join-Path $root $file) -PathType Leaf)) { throw "Missing $file" }
}
$policy = Get-Content -LiteralPath (Join-Path $root 'agents\openai.yaml') -Raw
if ($policy -notmatch '(?m)^\s*allow_implicit_invocation:\s*false\s*$') { throw 'Expected explicit invocation policy.' }
foreach ($p in @((Join-Path $HOME '.agents'), $directory)) {
    if ($Action -eq 'Install' -and -not (Test-Path -LiteralPath $p)) {
        [void][IO.Directory]::CreateDirectory($p)
    }
    if (-not (Test-Path -LiteralPath $p -PathType Container)) { throw 'Skills directory unavailable.' }
    if ((Get-Item -LiteralPath $p -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw 'Parent directory is redirected. Registration stopped.'
    }
}
$entry = Get-ChildItem -LiteralPath $directory -Force -Filter 'threadmark' |
    Where-Object Name -EQ 'threadmark' | Select-Object -First 1
if (-not $entry -and $Action -eq 'Install') {
    $entry = New-Item -ItemType Junction -Path $link -Target $root
}
if (-not $entry) { throw 'Threadmark is not registered.' }
if ($entry.FullName -ne $link -or $entry.LinkType -ne 'Junction' -or $entry.Target -ne $root) {
    throw 'A different entry already exists. Nothing was replaced.'
}
if ($Action -eq 'Remove') {
    # Delete only this verified junction, never descend into its target.
    [IO.Directory]::Delete($link, $false)
    if (-not (Test-Path -LiteralPath (Join-Path $root 'rename.mjs'))) { throw 'Target verification failed.' }
    'Removed the Threadmark skill link. Project files are intact.'
} else {
    [pscustomobject]@{ Name = 'threadmark'; ExplicitOnly = $true; Link = $link; Project = $root }
}
