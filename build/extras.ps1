# Baixa componentes extras do NMonitor. Usado pelo instalador e pelas Configuracoes do app.
# Uso: powershell -File extras.ps1 -Id lhm|speedtest|presentmon -Dest <pasta tools>
param([Parameter(Mandatory)][ValidateSet('lhm','speedtest','presentmon')][string]$Id, [Parameter(Mandatory)][string]$Dest)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$tmp = Join-Path $env:TEMP ("nmonitor-extra-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force $tmp, $Dest | Out-Null
$h = @{ 'User-Agent' = 'NMonitor-Installer' }
function Get-Zip($url, $name) {
  $f = Join-Path $tmp $name
  Write-Host "Baixando $url"
  Invoke-WebRequest -Uri $url -OutFile $f -Headers $h -UseBasicParsing
  return $f
}
try {
  switch ($Id) {
    'lhm' {
      $url = 'https://github.com/LibreHardwareMonitor/LibreHardwareMonitor/releases/download/v0.9.6/LibreHardwareMonitor.zip'
      try {
        $rel = Invoke-RestMethod -Uri 'https://api.github.com/repos/LibreHardwareMonitor/LibreHardwareMonitor/releases/latest' -Headers $h
        $a = $rel.assets | Where-Object { $_.name -eq 'LibreHardwareMonitor.zip' } | Select-Object -First 1
        if ($a) { $url = $a.browser_download_url }
      } catch { }
      $zip = Get-Zip $url 'lhm.zip'
      $out = Join-Path $Dest 'LibreHardwareMonitor'
      New-Item -ItemType Directory -Force $out | Out-Null
      Expand-Archive -Path $zip -DestinationPath $out -Force
      # Ativa o servidor web local (porta 8085) que o NMonitor le.
      $cfg = Join-Path $out 'LibreHardwareMonitor.config'
      if (-not (Test-Path $cfg)) {
        @'
<?xml version="1.0" encoding="utf-8"?>
<configuration>
  <appSettings>
    <add key="runWebServerMenuItem" value="true" />
    <add key="listenerIp" value="127.0.0.1" />
    <add key="listenerPort" value="8085" />
    <add key="startMinMenuItem" value="true" />
    <add key="minTrayMenuItem" value="true" />
  </appSettings>
</configuration>
'@ | Set-Content -Path $cfg -Encoding UTF8
      }
    }
    'speedtest' {
      $zip = Get-Zip 'https://install.speedtest.net/app/cli/ookla-speedtest-1.2.0-win64.zip' 'speedtest.zip'
      $out = Join-Path $Dest 'speedtest'
      New-Item -ItemType Directory -Force $out | Out-Null
      Expand-Archive -Path $zip -DestinationPath $out -Force
    }
    'presentmon' {
      $rel = Invoke-RestMethod -Uri 'https://api.github.com/repos/GameTechDev/PresentMon/releases/latest' -Headers $h
      $a = $rel.assets | Where-Object { $_.name -match '^PresentMon-.*-x64\.exe$' } | Select-Object -First 1
      if (-not $a) { throw 'PresentMon nao encontrado no release' }
      Write-Output "Baixando $($a.browser_download_url)"
      Invoke-WebRequest -Uri $a.browser_download_url -OutFile (Join-Path $Dest $a.name) -Headers $h -UseBasicParsing
    }
  }
  Write-Output 'OK'
} catch {
  Write-Output ('ERRO: ' + $_.Exception.Message)
  exit 1
} finally {
  Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}
