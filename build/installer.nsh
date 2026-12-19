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
    ${NSD_CreateLabel} 0 98u 100% 36u "O FPS real (PresentMon) já está incluído no instalador.$\r$\n$\r$\nO NMonitor abre sempre como Administrador (o Windows pede uma confirmação) para coletar todos os dados. Você não precisa digitar nenhum comando."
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
  ; O instalador roda como administrador: lê %APPDATA% do usuário a partir do ambiente
  ReadEnvStr $R2 APPDATA

  ; Instalação silenciosa: /EXTRAS=1 baixa os dois componentes
  ${If} ${Silent}
    ${GetParameters} $R0
    ${GetOptions} $R0 "/EXTRAS=" $R1
    ${If} $R1 == "1"
      StrCpy $ExLhm 1
      StrCpy $ExSpd 1
    ${EndIf}
  ${EndIf}

  CreateDirectory "$R2\NMonitor"
  FileOpen $9 "$R2\NMonitor\install-extras.log" w
  FileWrite $9 "lhm=[$ExLhm] speedtest=[$ExSpd] instdir=$INSTDIR$\r$\n"
  FileClose $9

  ${If} $ExLhm == 1
    DetailPrint "Baixando LibreHardwareMonitor..."
    nsExec::ExecToLog `powershell -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\resources\extras.ps1" -Id lhm -Dest "$R2\NMonitor\tools"`
    Pop $0
    ${If} $0 != 0
      DetailPrint "Não foi possível baixar o LibreHardwareMonitor. Baixe depois em Configurações do programa."
    ${EndIf}
  ${EndIf}
  ${If} $ExSpd == 1
    DetailPrint "Baixando Speedtest CLI..."
    nsExec::ExecToLog `powershell -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\resources\extras.ps1" -Id speedtest -Dest "$R2\NMonitor\tools"`
    Pop $0
    ${If} $0 != 0
      DetailPrint "Não foi possível baixar o Speedtest CLI. Baixe depois em Configurações do programa."
    ${EndIf}
  ${EndIf}
!macroend

!macro customUnInstall
  Delete "$SMPROGRAMS\NMonitor (Administrador).lnk"
  ; remove a tarefa de iniciar com o Windows
  nsExec::Exec `schtasks /delete /tn "NMonitor" /f`
!macroend
