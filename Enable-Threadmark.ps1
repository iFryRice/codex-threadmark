#requires -Version 7.2
using namespace System.Text.Json.Nodes

[CmdletBinding()]
param(
    [ValidateSet('Enable','Check','Disable')][string]$Action = 'Check',
    [string]$CodexPath = $env:CODEX_APP_RUNTIME_CLI_PATH
)

$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'This helper supports Windows only.' }
$directory = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $HOME '.codex' }
if (-not [IO.Path]::IsPathFullyQualified($directory)) { throw 'CODEX_HOME must be absolute.' }
$directory = [IO.Path]::GetFullPath($directory)
$path = Join-Path $directory 'hooks.json'
if (-not $CodexPath) {
    $CodexPath = (Get-Command codex.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
}
if ($CodexPath -notmatch '^[A-Za-z]:[\\/]' -or [IO.Path]::GetFileName($CodexPath) -ne 'codex.exe' -or
    -not [IO.File]::Exists($CodexPath)) { throw 'Expected an absolute local path to codex.exe.' }
$CodexPath = [IO.Path]::GetFullPath($CodexPath)
$node = (Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$cmd = Join-Path ([Environment]::SystemDirectory) 'cmd.exe'
if ($cmd -match '\s' -or "$cmd$node$PSScriptRoot$CodexPath" -match '[%!"&|<>^$;\x60\x00-\x1f]') {
    throw 'Unsafe shell character in executable or project path.'
}
$scripts = [ordered]@{
    SessionStart = Join-Path $PSScriptRoot 'auto-start.mjs'
    PostToolUse = Join-Path $PSScriptRoot 'auto-write.mjs'
}
# Keep the existing startup definition byte-for-byte equivalent for hook trust.
$groupsByEvent = @{}
$patterns = @{}
foreach ($event in $scripts.Keys) {
    $entry = $scripts[$event]
    if ($Action -eq 'Enable' -and -not [IO.File]::Exists($entry)) { throw 'Missing Threadmark hook script.' }
    $patterns[$event] = '(?:^|[\s"''])' + [regex]::Escape($entry) + '(?=$|[\s"''])'
    $command = '{0} /d /v:off /s /c call "{1}" "{2}"' -f $cmd, $node, $entry
    $matcher = '^startup$'
    $handler = [ordered]@{ type = 'command'; command = $command; timeout = 3 }
    if ($event -eq 'PostToolUse') {
        $matcher = '^Bash$'
        $handler.command += ' "' + $CodexPath + '"'
        $handler.timeout = 20
        $handler.async = $true
    }
    $group = [ordered]@{ matcher = $matcher; hooks = @($handler) }
    $groupsByEvent[$event] = [JsonNode]::Parse((ConvertTo-Json $group -Depth 5 -Compress))
}

function Assert-ThreadmarkPath([string]$Target) {
    if ((Test-Path -LiteralPath $Target) -and
        ((Get-Item -LiteralPath $Target -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Refusing to modify a redirected path.'
    }
}

function Find-ThreadmarkGroups([JsonObject]$Events) {
    $found = @{}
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
                    ([string]$handler[$field]).Replace('/', '\')
                }
                foreach ($event in $scripts.Keys) {
                    if (-not ($commands -match $patterns[$event])) { continue }
                    $expected = $groupsByEvent[$event]
                    $definition = $expected['hooks'][0]
                    if ($found.ContainsKey($event) -or $item.Key -cne $event -or $group.Count -ne 2 -or
                        [string]$group['matcher'] -cne [string]$expected['matcher'] -or
                        $group['hooks'].Count -ne 1 -or $handler.Count -ne $definition.Count) {
                        throw 'A changed or duplicate Threadmark group needs manual review.'
                    }
                    foreach ($pair in $definition.GetEnumerator()) {
                        $value = $handler[$pair.Key]
                        if ($null -eq $value -or $value.ToJsonString() -cne $pair.Value.ToJsonString()) {
                            throw 'A changed Threadmark handler needs manual review.'
                        }
                    }
                    $found[$event] = $i
                }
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
    $indices = Find-ThreadmarkGroups $events
    $change = $false
    foreach ($event in $scripts.Keys) {
        if ($Action -eq 'Disable' -and $indices.ContainsKey($event)) {
            $events[$event].RemoveAt($indices[$event])
        } elseif ($Action -eq 'Enable' -and -not $indices.ContainsKey($event)) {
            if (-not $events.ContainsKey($event)) { $events.Add($event, [JsonArray]::new()) }
            $events[$event].Add($groupsByEvent[$event])
        } else { continue }
        $change = $true
    }
    $backup = $null
    if ($change) {
        $indices = Find-ThreadmarkGroups $events
        if ($indices.Count -ne $(if ($Action -eq 'Enable') { 2 } else { 0 })) { throw 'Invalid registration result.' }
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
    [pscustomobject]@{
        Registered = $indices.Count -eq 2
        StartupRegistered = $indices.ContainsKey('SessionStart')
        WriterRegistered = $indices.ContainsKey('PostToolUse')
        Changed = $change
        Path = $path
        Backup = $backup
    }
} finally {
    if ($locked) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
