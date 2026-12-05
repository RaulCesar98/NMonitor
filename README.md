# NMonitor

Monitor de sistema para Windows com **overlay de FPS**, **velocidade de rede por programa**, **MTR** e **estimativa de consumo de energia**. Funciona com GPUs **NVIDIA, Intel e AMD**.

## Download

Baixe o instalador `NMonitor-Setup-x.y.z.exe` na página de [Releases](../../releases) e execute.

> **Aviso do Windows SmartScreen:** o instalador ainda não é assinado digitalmente. Se aparecer "O Windows protegeu o computador", clique em **Mais informações → Executar assim mesmo**.

## Recursos

- **Visão geral e processos:** uso de CPU, RAM, GPU e VRAM em tempo real, com gráficos e histórico.
- **Overlay de FPS (F10):** FPS, frame time, CPU, GPU, RAM, VRAM, consumo e rede sobre os jogos (modo janela sem bordas). Posição, tamanho, layout e opacidade configuráveis.
- **Rede:** download e upload **por programa e por destino**, com protocolo (TCP/UDP), portas (local → remota) e host resolvido.
- **MTR:** diagnóstico de rota com perda, último, média, melhor e pior tempo por salto, e log dos resultados.
- **Teste de velocidade** e informações da sua conexão.
- **Energia:** estimativa de consumo (W), kWh e custo em R$ por dia e mês. O hardware é detectado automaticamente; só a tarifa (R$/kWh) é editável.
- **Temas** claro, escuro e do sistema, e minimização para a bandeja.

## Iniciar como administrador (recomendado)

Alguns dados só são coletados com permissão de administrador:

| Recurso | Precisa de administrador |
|---|---|
| Download/upload por programa (aba Rede) | Sim |
| FPS real no overlay (PresentMon) | Sim |
| Temperatura e consumo reais de CPU/GPU | Sim |

Use o atalho **NMonitor (Administrador)** criado no Menu Iniciar, ou o botão **Reiniciar como administrador** na aba Rede. Sem administrador o app abre normalmente, mas esses itens ficam vazios ou estimados.

## Componentes extras (download opcional)

Durante a instalação você pode escolher baixar, da internet, e também depois em **Configurações → Componentes extras**:

| Componente | Para que serve | Origem |
|---|---|---|
| **LibreHardwareMonitor** | Temperatura e consumo (W) reais de CPU e GPU | [GitHub oficial](https://github.com/LibreHardwareMonitor/LibreHardwareMonitor) |
| **Speedtest CLI (Ookla)** | Teste de velocidade por servidor | [speedtest.net/apps/cli](https://www.speedtest.net/apps/cli) |
| **PresentMon** | FPS real (já incluído no instalador) | [GitHub oficial](https://github.com/GameTechDev/PresentMon) |

Os extras ficam em `%APPDATA%\NMonitor\tools`. Com o LibreHardwareMonitor instalado, o NMonitor pode abri-lo e fechá-lo junto com o app (opção em Configurações; exige administrador).

## Compilar o instalador

Requisitos: Windows 10/11 x64 e [Node.js](https://nodejs.org/) 18+.

```powershell
npm install
npm run dist
```

O instalador é gerado em `dist/`. Para rodar em desenvolvimento: `npm start`.

O PresentMon (`tools/PresentMon-*.exe`, licença MIT) é incluído no instalador. O LibreHardwareMonitor e o Speedtest CLI **não** são redistribuídos: são baixados dos sites oficiais por escolha do usuário.

## Privacidade

O NMonitor não envia dados seus para a internet. As únicas conexões externas são os downloads opcionais acima e o teste de velocidade, quando você o inicia.
