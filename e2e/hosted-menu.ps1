param(
    [Parameter(Mandatory)][string]$Executable,
    [Parameter(Mandatory)][ValidateSet('menu', 'button')][string]$Kind,
    [Parameter(Mandatory)][string]$Label,
    [Parameter(Mandatory)][string]$Expected
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:ACTDSH_MENU_RUNNER -ne 'github-hosted') {
    throw '原生输入只在托管 Windows 验收任务中启用'
}
$homePath = [IO.Path]::GetFullPath($env:ACTDSH_UPGRADE_HOME)
if ((Split-Path -Parent $homePath) -ne $env:RUNNER_TEMP -or (Split-Path -Leaf $homePath) -notmatch '^actdsh-\w{6}$' -or
    (Split-Path -Parent (Split-Path -Parent ([IO.Path]::GetFullPath($Executable)))) -ne $homePath) {
    throw '窗口路径不属于当前验收目录'
}

Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class PortableWindow {
    [StructLayout(LayoutKind.Sequential)]
    public struct Point { public int X, Y; }
    [DllImport("user32.dll")] public static extern IntPtr GetLastActivePopup(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr data);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out int pid);
    [DllImport("user32.dll")] static extern bool ScreenToClient(IntPtr hwnd, ref Point point);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr hwnd, uint message, IntPtr key, IntPtr point);
    public static bool IsOwner(IntPtr hwnd, int owner) {
        int pid;
        GetWindowThreadProcessId(hwnd, out pid);
        return pid == owner;
    }
    public static void Click(int owner, int x, int y) {
        var point = new Point { X = x, Y = y };
        var hwnd = WindowFromPoint(point);
        int pid;
        GetWindowThreadProcessId(hwnd, out pid);
        if (pid != owner || !ScreenToClient(hwnd, ref point)) throw new InvalidOperationException("Unexpected window at menu position");
        var pos = new IntPtr((point.Y << 16) | (point.X & 65535));
        if (!PostMessage(hwnd, 0x0200, IntPtr.Zero, pos) ||
            !PostMessage(hwnd, 0x0201, new IntPtr(1), pos) ||
            !PostMessage(hwnd, 0x0202, IntPtr.Zero, pos)) throw new InvalidOperationException("Window did not receive input");
    }
}
'@

$app = Get-Process -Name actdsh | Where-Object {
    $_.Path -eq $Executable -and $_.MainWindowHandle -ne [IntPtr]::Zero -and $_.MainWindowTitle -like '*DeepSeek Harness*'
} | Select-Object -First 1
if (!$app) { throw '没有找到验收窗口' }
if ($Kind -eq 'menu' -and $app.MainModule.FileVersionInfo.FileVersion -ne $Expected) { throw '当前程序版本不匹配' }
$owner = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ProcessIdProperty, $app.Id)
$children = [System.Windows.Automation.TreeScope]::Children
$descendants = [System.Windows.Automation.TreeScope]::Descendants
$root = [System.Windows.Automation.AutomationElement]::RootElement

function Find-PortableControl($Windows, $ControlType, $Name) {
    $predicate = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty, $ControlType)
    foreach ($window in $Windows) {
        foreach ($item in $window.FindAll($descendants, $predicate)) {
            if ($item.Current.Name.Replace('&', '').Trim() -eq $Name -and $item.Current.IsEnabled) { return $item }
        }
    }
}

function Send-PortableKey([byte]$Code) {
    if (![PortableWindow]::IsOwner([PortableWindow]::GetForegroundWindow(), $app.Id)) { throw 'Expected the isolated desktop app in front' }
    [PortableWindow]::keybd_event($Code, 0, 0, [UIntPtr]::Zero)
    [PortableWindow]::keybd_event($Code, 0, 2, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 250
}

function Select-PortableVersionCommand {
    if ($Label -notin @('检查更新（含预发布版）…', '回滚到上一版…')) { throw 'Unexpected menu action' }
    foreach ($key in 0x12, 0x25, 0x28, 0x24, 0x28) { Send-PortableKey $key }
    if ($Label -eq '回滚到上一版…') { Send-PortableKey 0x28 }
    Send-PortableKey 0x0D
}

$start = [DateTime]::UtcNow
$deadline = $start.AddSeconds(60)
$expanded = $false
if ($Kind -eq 'menu') { [void][PortableWindow]::SetForegroundWindow($app.MainWindowHandle) }
do {
    try {
        if ($Kind -eq 'menu') {
            $windows = $root.FindAll($children, $owner)
            $name = if ($expanded) { $Label } else { '版本 ' + $Expected }
            $item = Find-PortableControl $windows ([System.Windows.Automation.ControlType]::MenuItem) $name
            if ($item -and !$item.Current.IsOffscreen -and !$item.Current.BoundingRectangle.IsEmpty) {
                $rect = $item.Current.BoundingRectangle
                [PortableWindow]::Click($app.Id, $rect.X + $rect.Width / 2, $rect.Y + $rect.Height / 2)
                if ($expanded) { return }
                $expanded = $true
            } elseif (!$expanded -and [DateTime]::UtcNow -gt $start.AddSeconds(5)) {
                Write-Output "Keyboard navigation, windows=$($windows.Count), menu visible=$([bool]$item)"
                Select-PortableVersionCommand
                return
            }
        } else {
            $popup = [PortableWindow]::GetLastActivePopup($app.MainWindowHandle)
            $windows = @($root.FindAll($children, $owner))
            if ($popup -ne [IntPtr]::Zero -and $popup -ne $app.MainWindowHandle -and [PortableWindow]::IsOwner($popup, $app.Id)) {
                $windows = @([System.Windows.Automation.AutomationElement]::FromHandle($popup)) + $windows
            }
            $button = Find-PortableControl $windows ([System.Windows.Automation.ControlType]::Button) $Label
            if ($button) {
                $text = $windows | ForEach-Object { $_.FindAll($descendants, [System.Windows.Automation.Condition]::TrueCondition) } | ForEach-Object { $_.Current.Name }
                if (!($text -join ' ').Contains($Expected)) { throw 'Unexpected dialog version or action' }
                $button.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
                return
            }
        }
    } catch [System.Windows.Automation.ElementNotAvailableException] {}
    Start-Sleep -Milliseconds 300
} while ([DateTime]::UtcNow -lt $deadline)
throw "Cannot locate $Kind $Label. Expanded=$expanded windows=$($windows.Count) session=$($app.SessionId)"
