Option Explicit
' Launches LiveGrid fully hidden (no console window).
' Used by the "LiveGrid" shortcut in the Windows Startup folder.

Dim fso, shell, root, cmdFile
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

root = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
cmdFile = fso.BuildPath(root, "scripts\start-livegrid.cmd")

If fso.FileExists(cmdFile) Then
  shell.CurrentDirectory = root
  shell.Run """" & cmdFile & """", 0, False
End If
