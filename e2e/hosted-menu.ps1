param(
    [Parameter(Mandatory)][string]$Executable,
    [Parameter(Mandatory)][ValidateSet('menu', 'button')][string]$Kind,
    [Parameter(Mandatory)][string]$Label,
    [Parameter(Mandatory)][string]$Expected
)
$ErrorActionPreference = 'Stop'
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
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out int pid);
    [DllImport("user32.dll")] static extern bool ScreenToClient(IntPtr hwnd, ref Point point);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr hwnd, uint message, IntPtr key, IntPtr point);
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
$owner = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ProcessIdProperty, $app.Id)
$children = [System.Windows.Automation.TreeScope]::Children
$descendants = [System.Windows.Automation.TreeScope]::Descendants
$root = [System.Windows.Automation.AutomationElement]::RootElement

function Find-PortableControl($Windows, $ControlType, $Name) {
    $predicate = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty, $ControlType)
    foreach ($window in $Windows) {
        foreach ($item in $window.FindAll($descendants, $predicate)) {
            if ($item.Current.Name.Replace('&', '').Trim() -eq $Name -and $item.Current.IsEnabled -and !$item.Current.IsOffscreen) { return $item }
        }
    }
}

$deadline = [DateTime]::UtcNow.AddSeconds(65)
$expanded = $false
do {
    try {
        if ($Kind -eq 'menu') {
            $windows = $root.FindAll($children, $owner)
            $name = if ($expanded) { $Label } else { '版本 ' + $Expected }
            $item = Find-PortableControl $windows ([System.Windows.Automation.ControlType]::MenuItem) $name
            if ($item) {
                if (!$expanded) { [void][PortableWindow]::SetForegroundWindow($app.MainWindowHandle) }
                $rect = $item.Current.BoundingRectangle
                [PortableWindow]::Click($app.Id, $rect.X + $rect.Width / 2, $rect.Y + $rect.Height / 2)
                if ($expanded) { return }
                $expanded = $true
            }
        } else {
            $popup = [PortableWindow]::GetLastActivePopup($app.MainWindowHandle)
            if ($popup -ne [IntPtr]::Zero -and $popup -ne $app.MainWindowHandle) {
                $dialog = [System.Windows.Automation.AutomationElement]::FromHandle($popup)
                if ($dialog.Current.ProcessId -ne $app.Id) { throw '对话框所属进程不匹配' }
                $text = $dialog.FindAll($descendants, [System.Windows.Automation.Condition]::TrueCondition) | ForEach-Object { $_.Current.Name }
                $button = Find-PortableControl @($dialog) ([System.Windows.Automation.ControlType]::Button) $Label
                if ($button -and ($text -join ' ').Contains($Expected)) {
                    $button.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
                    return
                }
            }
        }
    } catch [System.Windows.Automation.ElementNotAvailableException] {}
    Start-Sleep -Milliseconds 300
} while ([DateTime]::UtcNow -lt $deadline)
throw "未能定位或核验 $Kind $Label，菜单展开状态 $expanded"
