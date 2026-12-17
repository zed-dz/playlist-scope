' Hidden launcher + guard for the Fahm (Playlist Scope) engine. Runs once at logon. No window.
' Starts the engine and waits for it (no polling). If the engine stops, it starts it again after 5 s.
' Skips if an engine already runs. Idle engine: about 30 MB RAM, almost 0 CPU.
Set w = GetObject("winmgmts:\\.\root\cimv2")
Set q = w.ExecQuery("Select ProcessId from Win32_Process Where CommandLine Like '%engine\\server.py%' Or CommandLine Like '%run-engine.ps1%'")
If q.Count > 0 Then WScript.Quit 0
Set q2 = w.ExecQuery("Select ProcessId from Win32_Process Where Name='wscript.exe' And CommandLine Like '%run-engine.vbs%'")
If q2.Count > 1 Then WScript.Quit 0
Set s = CreateObject("WScript.Shell")
root = CreateObject("Scripting.FileSystemObject").GetParentFolderName(CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName))
py = s.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\Programs\Python\Python314\python.exe"
logf = s.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\PlaylistScope\engine.log"
s.CurrentDirectory = root
s.Environment("PROCESS")("PS_LAN") = "1"
s.Environment("PROCESS")("PYTHONIOENCODING") = "utf-8"
Do
  s.Run "cmd /c """"" & py & """ -u engine\server.py >> """ & logf & """ 2>&1""", 0, True
  WScript.Sleep 5000
Loop

