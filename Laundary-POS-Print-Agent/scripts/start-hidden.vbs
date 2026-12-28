' Starts the print agent with no console window (used by the logon task).
Set fso = CreateObject("Scripting.FileSystemObject")
agentDir = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
Set shell = CreateObject("WScript.Shell")
shell.CurrentDirectory = agentDir
shell.Run "node """ & agentDir & "\agent.js""", 0, False
