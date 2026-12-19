$ErrorActionPreference = 'SilentlyContinue'
Add-Type @'
using System;
using System.Runtime.InteropServices;
public class NmFg {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
}
'@
# Imprime o PID da janela em foco sempre que mudar (uma linha por mudança)
$last = -1
while ($true) {
  $p = [uint32]0
  [void][NmFg]::GetWindowThreadProcessId([NmFg]::GetForegroundWindow(), [ref]$p)
  if ($p -ne $last) { $last = $p; [Console]::Out.WriteLine($p); [Console]::Out.Flush() }
  Start-Sleep -Milliseconds 400
}
