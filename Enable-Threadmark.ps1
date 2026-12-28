#requires -Version 7.2
using namespace System.Text.Json.Nodes

[CmdletBinding()]
param([ValidateSet('Enable','Check','Disable')][string]$Action = 'Check')

$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'This helper supports Windows only.' }
$directory = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $HOME '.codex' }
if (-not [IO.Path]::IsPathFullyQualified($directory)) { throw 'CODEX_HOME must be absolute.' }
$directory = [IO.Path]::GetFullPath($directory)
$path = Join-Path $directory 'hooks.json'
$entry = Join-Path $PSScriptRoot 'auto-start.mjs'
$node = (Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$cmd = Join-Path ([Environment]::SystemDirectory) 'cmd.exe'
if ($cmd -match '\s' -or "$cmd$node$entry" -match '[%!"&|<>^$;\x60\x00-\x1f]') {
    throw 'Unsafe shell character in executable or project path.'
}
if ($Action -eq 'Enable' -and -not (Test-Path -LiteralPath $entry -PathType Leaf)) {
    throw 'The Threadmark startup script is missing.'
}
# CALL keeps both quoted paths intact through the Windows shell.
$command = '{0} /d /v:off /s /c call "{1}" "{2}"' -f $cmd, $node, $entry
$groupText = ConvertTo-Json -Depth 5 -Compress -InputObject ([ordered]@{
    matcher = '^startup$'
    hooks = @([ordered]@{ type = 'command'; command = $command; timeout = 3 })
})

function Assert-ThreadmarkPath([string]$Target) {
    if ((Test-Path -LiteralPath $Target) -and
        ((Get-Item -LiteralPath $Target -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Refusing to modify a redirected path.'
    }
}

function Find-ThreadmarkGroup([JsonObject]$Events) {
    $found = -1
    foreach ($item in $Events.GetEnumerator()) {
        $groups = $item.Value
        if ($groups -isnot [JsonArray]) { throw 'Unexpected hook event format.' }
        for ($i = 0; $i -lt $groups.Count; $i++) {
            $group = $groups[$i]
            if ($group -isnot [JsonObject] -or $group['hooks'] -isnot [JsonArray]) {
                throw 'Unexpected hook group format.'
            }
            foreach ($handler in $group['hooks']) {
                if ($handler -isnot [JsonObject]) { throw 'Unexpected hook handler format.' }
                $commands = foreach ($field in 'command','commandWindows','command_windows') {
                    [string]$handler[$field]
                }
                if (-not ($commands -match 'auto-start\.mjs')) { continue }
                if ($found -ne -1 -or $item.Key -cne 'SessionStart' -or
                    $group.Count -ne 2 -or [string]$group['matcher'] -cne '^startup$' -or
                    $group['hooks'].Count -ne 1 -or $handler.Count -ne 3 -or
                    [string]$handler['type'] -cne 'command' -or
                    [string]$handler['command'] -cne $command -or
                    $null -eq $handler['timeout'] -or $handler['timeout'].ToJsonString() -cne '3') {
                    throw 'A changed or duplicate startup registration needs manual review.'
                }
                $found = $i
            }
        }
    }
    return $found
}

$mutex = [Threading.Mutex]::new($false, 'Local\CodexThreadmarkUserStartupRegistration')
$locked = $false
try {
    $locked = $mutex.WaitOne(0)
    if (-not $locked) { throw 'Another Threadmark registration is in progress.' }
    Assert-ThreadmarkPath $directory
    Assert-ThreadmarkPath $path
    $exists = [IO.File]::Exists($path)
    $utf8 = [Text.UTF8Encoding]::new($false, $true)
    if ($exists) {
        $initial = [IO.File]::ReadAllBytes($path)
        try { $document = [JsonNode]::Parse($utf8.GetString($initial).TrimStart([char]0xFEFF)) }
        catch { throw 'Invalid hooks.json. No changes made.' }
    } else {
        $document = [JsonObject]::new()
    }
    if ($document -isnot [JsonObject]) { throw 'Expected an object in hooks.json.' }
    if (-not $document.ContainsKey('hooks')) { $document.Add('hooks', [JsonObject]::new()) }
    $events = $document['hooks']
    if ($events -isnot [JsonObject]) { throw 'Expected a hooks object.' }
    $index = Find-ThreadmarkGroup $events
    $enabled = $index -ge 0
    $change = ($Action -eq 'Enable' -and -not $enabled) -or ($Action -eq 'Disable' -and $enabled)
    $backup = $null
    if ($change) {
        if ($enabled) {
            $events['SessionStart'].RemoveAt($index)
        } else {
            if (-not $events.ContainsKey('SessionStart')) { $events.Add('SessionStart', [JsonArray]::new()) }
            $events['SessionStart'].Add([JsonNode]::Parse($groupText))
        }
        $enabled = -not $enabled
        if (((Find-ThreadmarkGroup $events) -ge 0) -ne $enabled) { throw 'Invalid registration result.' }
        $options = [Text.Json.JsonSerializerOptions]::new()
        $options.WriteIndented = $true
        $options.Encoder = [Text.Encodings.Web.JavaScriptEncoder]::UnsafeRelaxedJsonEscaping
        $content = $document.ToJsonString($options) + [Environment]::NewLine
        $token = [Guid]::NewGuid().ToString('N')
        [void][IO.Directory]::CreateDirectory($directory)
        $temp = Join-Path $directory ".threadmark-$token.tmp"
        try {
            [IO.File]::WriteAllText($temp, $content, $utf8)
            Assert-ThreadmarkPath $path
            if ($exists) {
                $backupDir = Join-Path $directory 'threadmark-backups'
                Assert-ThreadmarkPath $backupDir
                [void][IO.Directory]::CreateDirectory($backupDir)
                $stamp = [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssZ')
                $backup = Join-Path $backupDir "hooks-$stamp-$token.json.bak"
                if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($path)) -cne [Convert]::ToBase64String($initial)) {
                    throw 'hooks.json changed during registration. No changes made.'
                }
                [IO.File]::Replace($temp, $path, $backup)
            } else {
                [IO.File]::Move($temp, $path)
            }
            if ([IO.File]::ReadAllText($path, $utf8) -cne $content) { throw 'hooks.json verification failed.' }
        } finally {
            if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) }
        }
    }
    [pscustomobject]@{ Registered = $enabled; Changed = $change; Path = $path; Backup = $backup }
} finally {
    if ($locked) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
