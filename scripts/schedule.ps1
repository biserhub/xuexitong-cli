# Local, per-user Windows Task Scheduler setup. No stored password or elevation.
[CmdletBinding()]
param(
    [Parameter(Mandatory, Position=0)]
    [ValidateSet('install','status','remove')]
    [string]$Action
)

$ErrorActionPreference = 'Stop'
$root = (Get-Item -LiteralPath (Join-Path $PSScriptRoot '..')).FullName
$entry = Join-Path $root 'src\main.ts'
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$name = 'XuexitongReadonly-Homework-' + $sid
$label = 'Xuexitong Dot - current term homework snapshot (v1)'
$arguments = '"' + $entry + '" refresh'
$existing = Get-ScheduledTask -TaskPath '\' | Where-Object { $_.TaskName -eq $name }
if ($existing) {
    if ($existing.Description -ne $label -or $existing.Actions.Count -ne 1 -or
        $existing.Actions[0].Arguments -ne $arguments -or $existing.Actions[0].WorkingDirectory -ne $root) {
        throw 'Task name in use by another installation. No changes made.'
    }
}
if ($Action -eq 'remove') {
    if ($existing) {
        Unregister-ScheduledTask -TaskPath '\' -TaskName $name -Confirm:$false
    }
    Write-Output 'Not installed'
    return
}
if ($Action -eq 'install' -and !$existing) {
    $node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
    if (!(Test-Path -LiteralPath $entry -PathType Leaf)) { throw 'Entry file not found.' }
    if ($env:LOCALAPPDATA -match '#!sandbox') { throw 'Install from a normal Windows user terminal.' }
    $program = New-ScheduledTaskAction -Execute $node -Argument $arguments -WorkingDirectory $root
    $trigger = New-ScheduledTaskTrigger -Once -At ((Get-Date).AddMinutes(1)) -RepetitionInterval (New-TimeSpan -Hours 1)
    $principal = New-ScheduledTaskPrincipal -UserId $sid -LogonType Interactive -RunLevel Limited
    $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -RunOnlyIfNetworkAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 5)
    Register-ScheduledTask -TaskPath '\' -TaskName $name -Description $label -Action $program -Trigger $trigger -Principal $principal -Settings $settings | Out-Null
} elseif (!$existing) {
    Write-Output 'Not installed'
    return
}

$task = Get-ScheduledTask -TaskPath '\' -TaskName $name
$info = Get-ScheduledTaskInfo -TaskPath '\' -TaskName $name
[PSCustomObject]@{
    State = $task.State
    LastRun = $info.LastRunTime
    LastResult = $info.LastTaskResult
    NextRun = $info.NextRunTime
    Interval = $task.Triggers[0].Repetition.Interval
    Logon = $task.Principal.LogonType
    RunLevel = $task.Principal.RunLevel
    WakeToRun = $task.Settings.WakeToRun
} | Format-List
