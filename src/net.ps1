$ErrorActionPreference = 'SilentlyContinue'
$ex = 'Virtual|vEthernet|VMware|VirtualBox|Bluetooth|Miniport|Tunnel|Pseudo|Loopback|TAP|WAN'
function Get-Bytes {
  $rx = 0; $tx = 0
  foreach ($n in [Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()) {
    if ($n.OperationalStatus -ne 'Up' -or $n.NetworkInterfaceType -in 'Loopback', 'Tunnel') { continue }
    if ($n.Description -match $ex) { continue }
    $s = $n.GetIPStatistics(); $rx += $s.BytesReceived; $tx += $s.BytesSent
  }
  , @($rx, $tx)
}
$p = Get-Bytes; $t = [Diagnostics.Stopwatch]::StartNew()
while ($true) {
  Start-Sleep -Milliseconds 1000
  $c = Get-Bytes; $dt = $t.Elapsed.TotalSeconds; $t.Restart()
  $o = @{ rx = [math]::Max(0, [long](($c[0] - $p[0]) / $dt)); tx = [math]::Max(0, [long](($c[1] - $p[1]) / $dt)) }
  $p = $c
  ($o | ConvertTo-Json -Compress); [Console]::Out.Flush()
}
