# Current visible Codex window only. No clipboard, global keys, clicks or activation.
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
$request = [Console]::In.ReadToEnd() | ConvertFrom-Json
if ($request.previous -isnot [string] -or $request.saved -isnot [string] -or
    !$request.previous.Trim() -or $request.previous -match '[\p{C}]' -or
    $request.saved -cnotmatch '^[^|\p{C}]+ \| [^|\p{C}]+\z') { return 'unavailable' }
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$element = [System.Windows.Automation.AutomationElement]
$type = [System.Windows.Automation.ControlType]
$condition = [System.Windows.Automation.PropertyCondition]
$scope = [System.Windows.Automation.TreeScope]::Descendants
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
$button = $condition::new($element::ControlTypeProperty, $type::Button)
$edit = $condition::new($element::ControlTypeProperty, $type::Edit)
$menu = $condition::new($element::ControlTypeProperty, $type::Menu)
$label = [System.Windows.Automation.OrCondition]::new(
    $condition::new($element::NameProperty, $request.previous),
    $condition::new($element::NameProperty, $request.saved))
$target = [System.Windows.Automation.AndCondition]::new($button, $label)
$valuePattern = [System.Windows.Automation.ValuePattern]::Pattern

function Test-Visible($item) {
    $info = $item.Current
    $bounds = $info.BoundingRectangle
    return (!$info.IsOffscreen -and $info.IsEnabled -and $bounds.Width -gt 0 -and
        $bounds.Height -gt 0 -and $root.Current.BoundingRectangle.Contains($bounds))
}

function Get-TitlePair {
    $items = $root.FindAll($scope, $target)
    if ($items.Count -ne 2) { return }
    $head = $row = $null
    foreach ($item in $items) {
        if (!(Test-Visible $item)) { return }
        $parent = $walker.GetParent($item)
        if ($parent.Current.ControlType -eq $type::ToolBar) { $head = $item }
        elseif ($walker.GetParent($parent).Current.ControlType -eq $type::ListItem) { $row = $item }
    }
    if ($head -and $row -and $head.Current.Name -ceq $row.Current.Name) {
        return [pscustomobject]@{ Header = $head; Row = $row; Name = $head.Current.Name }
    }
}

function Assert-Quiet {
    if ([SidebarGuard]::GetForegroundWindow() -ne $window -or [SidebarGuard]::LastInput() -ne $stamp) {
        throw 'Desktop changed'
    }
}

function Confirm-Editor($expected) {
    $field = $element::FocusedElement
    if (!$field -or $field.Current.ControlType -ne $type::Edit -or !(Test-Visible $field) -or
        $field.Current.IsPassword -or !$field.Current.HasKeyboardFocus -or
        ![System.Windows.Automation.Automation]::Compare($walker.GetParent($field), $toolbar) -or
        $toolbar.FindAll($scope, $edit).Count -ne 1 -or !(Test-Visible $pair.Row) -or
        $pair.Row.Current.Name -cne $request.previous) { throw 'Title editor changed' }
    $value = $field.GetCurrentPattern($valuePattern)
    if ($value.Current.IsReadOnly -or $value.Current.Value -cne $expected) { throw 'Title mismatch' }
    return $value
}

function Sync-OpenTitle {
    Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class SidebarGuard {
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [StructLayout(LayoutKind.Sequential)] struct InputInfo { public uint size; public uint time; }
    [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref InputInfo input);
    public static uint LastInput() {
        var i = new InputInfo {size = (uint)Marshal.SizeOf(typeof(InputInfo))};
        if (!GetLastInputInfo(ref i)) throw new InvalidOperationException();
        return i.time;
    }
    public static bool Idle(uint stamp) { return unchecked((uint)Environment.TickCount - stamp) >= 3000; }
}
"@
    $stamp = [SidebarGuard]::LastInput()
    $focus = $element::FocusedElement
    if (![SidebarGuard]::Idle($stamp) -or [SidebarGuard]::GetForegroundWindow() -ne $window -or
        !$focus -or $focus.Current.ProcessId -ne $root.Current.ProcessId -or
        $focus.Current.ControlType -notin @($type::Group, $type::Button, $type::Pane, $type::ListItem) -or
        $focus.GetCurrentPropertyValue($element::IsValuePatternAvailableProperty) -or
        $root.FindAll($scope, $menu).Count) { return 'busy' }

    $pair = Get-TitlePair
    if (!$pair -or $pair.Name -cne $request.previous) { return 'unavailable' }
    $toolbar = $walker.GetParent($pair.Header)
    $dropdown = $pair.Header.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern)
    if ($dropdown.Current.ExpandCollapseState -ne 'Collapsed' -or $toolbar.FindAll($scope, $edit).Count) {
        return 'busy'
    }
    Assert-Quiet
    $script:interacting = $true
    try {
        $dropdown.Expand()
        Start-Sleep -Milliseconds 225
        $menus = $root.FindAll($scope, $menu)
        if ($menus.Count -ne 1 -or $dropdown.Current.ExpandCollapseState -ne 'Expanded') { throw 'Menu changed' }
        $actions = $condition::new($element::ControlTypeProperty, $type::MenuItem)
        $rename = @($menus[0].FindAll($scope, $actions) | Where-Object {
            $_.Current.Name -cmatch '^(\u91cd\u547d\u540d|Rename)$' -and (Test-Visible $_)
        })
        if ($rename.Count -ne 1 -or $pair.Header.Current.Name -cne $request.previous) { throw 'No rename' }
        Assert-Quiet
        $rename[0].GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
        $dropdown = $null
        Start-Sleep -Milliseconds 350
        $value = Confirm-Editor $request.previous
        $neighbors = @($toolbar.FindAll($scope, $button) | Where-Object {
            $_.Current.IsKeyboardFocusable -and (Test-Visible $_)
        })
        if (!$neighbors.Count) { throw 'No safe focus target' }
        Assert-Quiet
        $value.SetValue($request.saved)
        Start-Sleep -Milliseconds 140
        $null = Confirm-Editor $request.saved
        Assert-Quiet
        # Codex saves on blur. Focus another toolbar control without invoking it.
        $neighbors[0].SetFocus()
    } finally {
        if ([SidebarGuard]::LastInput() -eq $stamp -and [SidebarGuard]::GetForegroundWindow() -eq $window) {
            if ($dropdown -and $dropdown.Current.ExpandCollapseState -eq 'Expanded') { $dropdown.Collapse() }
            if ($focus.Current.IsKeyboardFocusable) { $focus.SetFocus() }
        }
    }
    for ($i = 0; $i -lt 8; $i++) {
        Start-Sleep -Milliseconds 200
        if ((Get-TitlePair).Name -ceq $request.saved) { return 'visible' }
    }
    return 'unconfirmed'
}

$interacting = $false
try {
    $windows = @(Get-Process -Name ChatGPT -ErrorAction SilentlyContinue | Where-Object {
        $_.MainWindowHandle -ne [IntPtr]::Zero -and $_.Path -match 'OpenAI\.Codex'
    })
    if ($windows.Count -ne 1) { return 'unavailable' }
    $window = $windows[0].MainWindowHandle
    $root = $element::FromHandle($window)
    $current = Get-TitlePair
    if (!$current) { return 'unavailable' }
    if ($current.Name -ceq $request.saved) { return 'visible' }
    if ($current.Name -cne $request.previous) { return 'unavailable' }
    if ($request.sync -isnot [bool] -or !$request.sync) { return 'stale' }
    Sync-OpenTitle
} catch {
    if ($interacting) { 'unconfirmed' } else { 'unavailable' }
}
