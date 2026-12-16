# One time: start the engine by itself when you log in to Windows (hidden, restarts if it stops).
$script = Join-Path $PSScriptRoot 'run-engine.ps1'
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$script`""
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 99 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName 'Playlist Scope engine' -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
Write-Output 'Playlist Scope engine starts by itself at logon now.'
