param(
    [Parameter(Mandatory)][string]$Executable,
    [Parameter(Mandatory)][ValidateSet('window', 'dialog', 'closed', 'close', 'stop')][string]$Action,
    [int]$TimeoutSeconds = 180
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -Namespace Portable -Name Window -MemberDefinition '[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool IsWindowEnabled(System.IntPtr window);'
$deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
do {
    $processes = @(Get-Process -Name actdsh -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $Executable })
    if ($Action -eq 'closed' -and !$processes.Count) { return }
    foreach ($app in $processes) {
        if ($app.MainWindowHandle -eq [IntPtr]::Zero) { continue }
        if ($Action -eq 'close') {
            if (!$app.CloseMainWindow() -or !$app.WaitForExit(15000) -or $app.ExitCode -ne 0) { throw '应用未正常退出' }
            return
        }
        if ($Action -eq 'stop') {
            [void]$app.CloseMainWindow()
            if (!$app.WaitForExit(8000) -and $app.Path -eq $Executable) { $app.Kill($true) }
            continue
        }
        $enabled = [Portable.Window]::IsWindowEnabled($app.MainWindowHandle)
        if ($app.MainWindowTitle -notlike '*DeepSeek Harness*') { continue }
        if (($Action -eq 'window' -and $enabled) -or ($Action -eq 'dialog' -and !$enabled)) {
            @{
                pid = $app.Id
                version = $app.MainModule.FileVersionInfo.FileVersion
                title = $app.MainWindowTitle
                enabled = $enabled
            } | ConvertTo-Json -Compress
            return
        }
    }
    if ($Action -eq 'stop') { return }
    Start-Sleep -Milliseconds 350
} while ([DateTime]::UtcNow -lt $deadline)
throw "Timed out waiting for the portable app: $Action"
