# One time: start the engine by itself when you log in to Windows (hidden, restarts if it stops).
$script = Join-Path $PSScriptRoot 'run-engine.ps1'
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$script`""
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
# Safety net: every 5 minutes, start it again if it is not running (a second copy is never started).
$watch = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5)
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 99 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName 'Playlist Scope engine' -Action $action -Trigger @($trigger, $watch) -Settings $settings -Force | Out-Null
Write-Output 'Playlist Scope engine starts by itself at logon now.'
