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

function Get-PortableControls {
    $windows = @($root.FindAll($children, $owner))
    $popup = [PortableWindow]::GetLastActivePopup($app.MainWindowHandle)
    if ($popup -ne [IntPtr]::Zero -and $popup -ne $app.MainWindowHandle -and [PortableWindow]::IsOwner($popup, $app.Id)) {
        $windows = @([System.Windows.Automation.AutomationElement]::FromHandle($popup)) + $windows
    }
    foreach ($window in $windows) {
        $window.FindAll($descendants, [System.Windows.Automation.Condition]::TrueCondition)
    }
}

function Find-PortableControl($Controls, $Name) {
    foreach ($control in $Controls) {
        $item = $control.Current
        if ($item.Name.Replace('&', '').Trim() -cne $Name -or !$item.IsEnabled) { continue }
        if ($Kind -eq 'button' -and $item.ControlType -ne [System.Windows.Automation.ControlType]::Button) { continue }
        if ($Kind -eq 'menu' -and ($item.IsOffscreen -or $item.BoundingRectangle.IsEmpty)) { continue }
        if ($item.ProcessId -eq $app.Id) { return $control }
    }
}

function Write-PortableSummary($Controls) {
    $types = $Controls | Group-Object { $_.Current.ControlType.ProgrammaticName } | ForEach-Object { $_.Name.Replace('ControlType.', '') + '=' + $_.Count }
    Write-Host "Session $($app.SessionId) controls $($types -join ', ')"
    foreach ($control in $Controls) {
        $item = $control.Current
        if ($item.Name -match '^(&?(File|Edit|View|Window)|版本 [0-9.a-z-]+|检查正式版更新…|检查更新（含预发布版）…|回滚到上一版…|取消|下载并校验|重启并切换|暂不切换)$') {
            Write-Host "$($item.ControlType.ProgrammaticName) $($item.Name) enabled=$($item.IsEnabled) visible=$(!$item.IsOffscreen)"
        }
    }
}

$deadline = [DateTime]::UtcNow.AddSeconds(50)
if ($Kind -eq 'menu') { [void][PortableWindow]::SetForegroundWindow($app.MainWindowHandle) }
$names = if ($Kind -eq 'menu') { @("版本 $Expected", $Label) } else { @($Label) }
foreach ($name in $names) {
    $reported = $false
    do {
        try {
            $controls = @(Get-PortableControls)
            if (!$reported) {
                Write-PortableSummary $controls
                $reported = $true
            }
            $target = Find-PortableControl $controls $name
            if ($target) {
                Write-Host "Selected $name $($target.Current.ControlType.ProgrammaticName)"
                if ($Kind -eq 'button') {
                    $text = $controls | ForEach-Object { $_.Current.Name }
                    if (!($text -join ' ').Contains($Expected)) { throw 'Unexpected dialog version or action' }
                    $target.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
                } else {
                    $rect = $target.Current.BoundingRectangle
                    [PortableWindow]::Click($app.Id, $rect.X + $rect.Width / 2, $rect.Y + $rect.Height / 2)
                }
                break
            }
        } catch [System.Windows.Automation.ElementNotAvailableException] {}
        if ([DateTime]::UtcNow -ge $deadline) {
            Write-PortableSummary $controls
            throw "Cannot locate $Kind $name"
        }
        Start-Sleep -Milliseconds 300
    } while ($true)
    Start-Sleep -Milliseconds 300
}
