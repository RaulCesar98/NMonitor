$ErrorActionPreference = 'SilentlyContinue'
$name = (Get-CimInstance Win32_VideoController | Where-Object { $_.Name -notmatch 'Basic|Remote|Virtual' } | Select-Object -First 1).Name
$total = 0
try {
  Get-ChildItem 'HKLM:\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}' -ErrorAction Stop | ForEach-Object {
    $v = (Get-ItemProperty $_.PSPath).'HardwareInformation.qwMemorySize'
    if ($v -and $v -gt $total) { $total = $v }
  }
} catch {}
$paths = @(
  '\GPU Engine(*engtype_3D)\Utilization Percentage',
  '\GPU Engine(*engtype_Compute*)\Utilization Percentage',
  '\GPU Engine(*engtype_Copy)\Utilization Percentage',
  '\GPU Engine(*engtype_VideoDecode)\Utilization Percentage',
  '\GPU Adapter Memory(*)\Dedicated Usage'
)
while ($true) {
  $eng = @{ '3D' = @{}; 'Compute' = @{}; 'Copy' = @{}; 'Video' = @{} }
  $vram = 0
  foreach ($s in (Get-Counter $paths).CounterSamples) {
    if ($s.Path -match 'dedicated usage') { if ($s.CookedValue -gt $vram) { $vram = $s.CookedValue }; continue }
    $t = if ($s.InstanceName -match 'engtype_3D') { '3D' } elseif ($s.InstanceName -match 'engtype_Compute') { 'Compute' } elseif ($s.InstanceName -match 'engtype_Copy') { 'Copy' } else { 'Video' }
    $k = $s.InstanceName -replace '^pid_\d+_', ''
    $eng[$t][$k] += $s.CookedValue
  }
  $o = @{}
  foreach ($t in $eng.Keys) { $m = 0; foreach ($v in $eng[$t].Values) { if ($v -gt $m) { $m = $v } }; $o[$t] = [math]::Min(100, [int][math]::Round($m)) }
  [pscustomobject]@{ util = $o['3D']; eng = $o; vramUsed = [int]($vram / 1MB); vramTotal = [int]($total / 1MB); name = $name } | ConvertTo-Json -Compress
  [Console]::Out.Flush()
}
