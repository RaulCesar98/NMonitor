; ---- Página "Componentes extras" (download opcional) ----
!macro customPageAfterChangeDir
  !include nsDialogs.nsh
  !include LogicLib.nsh

  Var ExChkLhm
  Var ExChkSpd
  Var ExLhm
  Var ExSpd

  Function ExtrasPageCreate
    !insertmacro MUI_HEADER_TEXT "Componentes extras (opcional)" "Escolha o que baixar da internet agora. Você também poderá baixar depois em Configurações do programa."
    nsDialogs::Create 1018
    Pop $0
    ${NSD_CreateCheckbox} 0 4u 100% 12u "LibreHardwareMonitor (recomendado)"
    Pop $ExChkLhm
    ${NSD_Check} $ExChkLhm
    ${NSD_CreateLabel} 12u 18u 94% 24u "Temperatura e consumo (W) reais de CPU e GPU (Intel, NVIDIA e AMD). Baixado do GitHub oficial (~10 MB)."
    Pop $0
    ${NSD_CreateCheckbox} 0 50u 100% 12u "Speedtest CLI (Ookla)"
    Pop $ExChkSpd
    ${NSD_Check} $ExChkSpd
    ${NSD_CreateLabel} 12u 64u 94% 24u "Teste de velocidade por servidor, na aba Rede (~1 MB). Ao marcar, você aceita a licença da Ookla."
    Pop $0
    ${NSD_CreateLabel} 0 98u 100% 36u "O FPS real (PresentMon) já está incluído no instalador.$\r$\n$\r$\nIMPORTANTE: abra o NMonitor como Administrador (atalho 'NMonitor (Administrador)' no Menu Iniciar) para a melhor coleta de dados."
    Pop $0
    nsDialogs::Show
  FunctionEnd

  Function ExtrasPageLeave
    ${NSD_GetState} $ExChkLhm $ExLhm
    ${NSD_GetState} $ExChkSpd $ExSpd
  FunctionEnd

  Page custom ExtrasPageCreate ExtrasPageLeave
!macroend

; ---- Instalação: atalho de administrador e downloads escolhidos ----
!macro customInstall
  CreateShortCut "$SMPROGRAMS\NMonitor (Administrador).lnk" "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  nsExec::Exec `powershell -NoProfile -ExecutionPolicy Bypass -Command "$$p='$SMPROGRAMS\NMonitor (Administrador).lnk'; $$b=[IO.File]::ReadAllBytes($$p); $$b[0x15]=$$b[0x15] -bor 0x20; [IO.File]::WriteAllBytes($$p,$$b)"`
  Pop $0

  ; Instalação silenciosa: /EXTRAS=1 baixa os dois componentes
  ${If} ${Silent}
    ${GetParameters} $R0
    ${GetOptions} $R0 "/EXTRAS=" $R1
    ${If} $R1 == "1"
      StrCpy $ExLhm 1
      StrCpy $ExSpd 1
    ${EndIf}
  ${EndIf}

  CreateDirectory "$APPDATA\NMonitor"
  FileOpen $9 "$APPDATA\NMonitor\install-extras.log" w
  FileWrite $9 "lhm=[$ExLhm] speedtest=[$ExSpd] instdir=$INSTDIR$\r$\n"
  FileClose $9

  ${If} $ExLhm == 1
    DetailPrint "Baixando LibreHardwareMonitor..."
    nsExec::ExecToLog `powershell -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\resources\extras.ps1" -Id lhm -Dest "$APPDATA\NMonitor\tools"`
    Pop $0
    ${If} $0 != 0
      DetailPrint "Não foi possível baixar o LibreHardwareMonitor. Baixe depois em Configurações do programa."
    ${EndIf}
  ${EndIf}
  ${If} $ExSpd == 1
    DetailPrint "Baixando Speedtest CLI..."
    nsExec::ExecToLog `powershell -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\resources\extras.ps1" -Id speedtest -Dest "$APPDATA\NMonitor\tools"`
    Pop $0
    ${If} $0 != 0
      DetailPrint "Não foi possível baixar o Speedtest CLI. Baixe depois em Configurações do programa."
    ${EndIf}
  ${EndIf}
!macroend

!macro customUnInstall
  Delete "$SMPROGRAMS\NMonitor (Administrador).lnk"
!macroend
