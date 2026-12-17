# One time: start the engine by itself when you log in to Windows.
# run-engine.vbs starts it hidden and waits on it (no polling, no window); it starts it again if it stops.
# Idle engine: about 30 MB RAM and almost 0 CPU. There is no repeating timer.
$vbs = Join-Path $PSScriptRoot 'run-engine.vbs'
$action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "`"$vbs`""
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName 'Playlist Scope engine' -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
Write-Output 'Fahm engine starts by itself at logon now.'
