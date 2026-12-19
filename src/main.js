const { shell, app, BrowserWindow, ipcMain, globalShortcut, screen, Tray, Menu, nativeImage, Notification } = require('electron');
const { spawn, execFile } = require('child_process');
const os = require('os');
const fs = require('fs');
const path = require('path');
const dns = require('dns').promises;
const si = require('systeminformation');
const { detectHardware } = require('./hwdetect');
const APP_ICON = nativeImage.createFromPath(path.join(__dirname, 'icon.png'));
app.setAppUserModelId('com.nmonitor.app');

// Pasta de ferramentas extras: empacotada (resources/tools) ou ./tools em desenvolvimento.
// O usuário também pode colocar arquivos na pasta de dados do app (sem precisar de administrador).
const bundledTools = () => app.isPackaged ? path.join(process.resourcesPath, 'tools') : path.join(__dirname, '..', 'tools');
const userTools = () => path.join(app.getPath('userData'), 'tools');
const toolDirs = () => [bundledTools(), userTools(), app.getPath('userData')];


let win, overlay, mini, tray, quitting = false;
if (!process.env.NM_SHOT && !app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => showWin());
const state = { opacity: 1, bg: 0.55, edge: 'top', moving: false, pos: null, modes: { net: 'mbps', cpu: 'pct', gpu: 'pct', ram: 'pct', vram: 'pct' }, layout: 'block', toTray: true, overlayOn: false, corner: 'tl', scale: 1, show: { net: true, vram: false, power: false, fps: true, frametime: true, cpu: true, gpu: true, ram: true } };
const latest = { netDown: 0, netUp: 0, watts: null, cpu: 0, ram: 0, gpu: null, gpuTemp: null, vram: null, fps: null, frameMs: null, fpsApp: null, fpsStatus: 'init' };

const send = (ch, data) => { if (win && !win.isDestroyed()) win.webContents.send(ch, data); };
const sendOverlay = () => { if (overlay && !overlay.isDestroyed()) overlay.webContents.send('overlay:data', { ...latest, show: state.show, scale: state.scale, layout: state.layout, corner: state.corner, edge: state.edge, opacity: state.opacity, bg: state.bg, modes: state.modes, moving: state.moving, custom: !!state.pos }); };

// ---------- Sensores reais via LibreHardwareMonitor (Remote Web Server) ----------
const lhm = { ok: false, cpuTemp: null, gpuTemp: null, cpuW: null, gpuW: null };
const num = v => { const n = parseFloat(String(v).replace(/\s/g, '').replace(',', '.')); return isFinite(n) ? n : null; };
function walkLhm(node, path, out) {
  const p = [...path, node.Text || ''];
  const v = node.Value;
  if (v && (!node.Children || !node.Children.length)) {
    const t = node.Text || '', ctx = p.join('/');
    const isCpu = /ryzen|intel|core i\d|xeon|threadripper|\bcpu\b/i.test(ctx) && !/radeon|geforce|nvidia|graphics/i.test(ctx);
    const isGpu = /radeon|geforce|nvidia|rtx|gtx|rx \d|arc a|graphics/i.test(ctx);
    const val = num(v);
    if (val != null) {
      if (/°C/.test(v)) {
        if (isCpu && /tctl|tdie|package|cpu \(tctl|core max/i.test(t) && out.cpuTemp == null) out.cpuTemp = val;
        if (isGpu && /gpu core|hot ?spot|^gpu$/i.test(t) && /gpu core/i.test(t)) out.gpuTemp = val;
        else if (isGpu && /gpu core|hot ?spot/i.test(t) && out.gpuTemp == null) out.gpuTemp = val;
      } else if (/\bW\b/.test(v)) {
        if (isCpu && /package/i.test(t) && out.cpuW == null) out.cpuW = val;
        if (isGpu && /total board|gpu package|gpu core|gpu power|board power|^power$/i.test(t) && out.gpuW == null) out.gpuW = val;
      }
    }
  }
  (node.Children || []).forEach(c => walkLhm(c, p, out));
}
async function pollLhm() {
  try {
    const r = await fetch('http://127.0.0.1:8085/data.json', { signal: AbortSignal.timeout(1500) });
    const out = { cpuTemp: null, gpuTemp: null, cpuW: null, gpuW: null };
    walkLhm(await r.json(), [], out);
    Object.assign(lhm, out, { ok: true });
  } catch { Object.assign(lhm, { ok: false, cpuTemp: null, gpuTemp: null, cpuW: null, gpuW: null }); }
}
setInterval(pollLhm, 2000); pollLhm();

// ---------- Velocidade de rede (total) ----------
let netProc = null;
function startNet() {
  netProc = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'net.ps1')], { windowsHide: true });
  let b = '';
  netProc.stdout.on('data', d => {
    b += d.toString(); const ls = b.split(/\r?\n/); b = ls.pop();
    for (const l of ls) { try { const j = JSON.parse(l); latest.netDown = j.rx; latest.netUp = j.tx; } catch { } }
  });
  netProc.on('close', () => { netProc = null; });
}
app.on('will-quit', () => { try { netProc && netProc.kill(); } catch { } });
app.whenReady().then(startNet);

// ---------- Energia (estimada) ----------
const energyFile = () => path.join(app.getPath('userData'), 'energy.json');
let energy = { settings: { cpuTdp: 65, gpuTdp: 132, base: 40, eff: 88, tariff: 0.9 }, hw: null, days: {} };
try { const j = JSON.parse(fs.readFileSync(energyFile(), 'utf8')); energy = { settings: { ...energy.settings, ...j.settings }, hw: j.hw || null, days: j.days || {} }; } catch { }
let detecting = null;
function runDetect() {
  if (!detecting) detecting = detectHardware().then(r => { Object.assign(energy.settings, r.settings); energy.hw = r.hw; saveEnergy(); return r; }).catch(() => null).finally(() => { detecting = null; });
  return detecting;
}
const saveEnergy = () => { try { fs.writeFileSync(energyFile(), JSON.stringify(energy)); } catch { } };
setInterval(saveEnergy, 30000);
const dayKey = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const sessionStart = Date.now(); let sessionKwh = 0;
function estimateEnergy(cpu, gpu, real) {
  const s = energy.settings;
  const cpuW = real && real.cpuW != null ? real.cpuW : s.cpuTdp * (0.15 + 0.85 * cpu / 100);
  const gpuW = real && real.gpuW != null ? real.gpuW : gpu == null ? 0 : 8 + (s.gpuTdp - 8) * gpu / 100;
  const wall = (cpuW + gpuW + s.base) / (s.eff / 100);
  const k = dayKey(); energy.days[k] = (energy.days[k] || 0) + wall / 3.6e6; sessionKwh += wall / 3.6e6; // 1 s de amostra
  const today = energy.days[k];
  const month = Object.entries(energy.days).filter(([d]) => d.slice(0, 7) === k.slice(0, 7)).reduce((a, [, v]) => a + v, 0);
  const last = Object.entries(energy.days).sort().slice(-14).map(([d, v]) => ({ d: d.slice(5), kwh: +v.toFixed(3) }));
  return { session: sessionKwh, costSession: sessionKwh * s.tariff, sessionSec: Math.round((Date.now() - sessionStart) / 1000), src: { cpu: !!(real && real.cpuW != null), gpu: !!(real && real.gpuW != null) }, watts: Math.round(wall), cpuW: Math.round(cpuW), gpuW: Math.round(gpuW), baseW: s.base, today, month, costToday: today * s.tariff, costMonth: month * s.tariff, last, settings: s, hw: energy.hw, detecting: !!detecting };
}
// ---------- CPU / RAM / GPU ----------
let prevCpu = os.cpus().map(c => ({ ...c.times }));
function sampleCpu() {
  const cur = os.cpus();
  const perCore = cur.map((c, i) => {
    const p = prevCpu[i], t = c.times;
    const idle = t.idle - p.idle;
    const total = Object.keys(t).reduce((a, k) => a + (t[k] - p[k]), 0);
    return total ? Math.round(100 * (1 - idle / total)) : 0;
  });
  prevCpu = cur.map(c => ({ ...c.times }));
  return perCore;
}
// GPU genérica (AMD/Intel/NVIDIA) via contadores de desempenho do Windows
let winGpu = null, winGpuProc = null;
function startWinGpu() {
  if (winGpuProc) return;
  winGpuProc = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'gpu.ps1')], { windowsHide: true });
  let b = '';
  winGpuProc.stdout.on('data', d => {
    b += d.toString(); const ls = b.split(/\r?\n/); b = ls.pop();
    for (const l of ls) { try { const j = JSON.parse(l); winGpu = { util: j.util, temp: null, vramUsed: j.vramUsed, vramTotal: j.vramTotal || j.vramUsed, name: j.name, eng: j.eng }; } catch { } }
  });
  winGpuProc.on('close', () => { winGpuProc = null; });
}
function toggleMini() {
  if (mini && !mini.isDestroyed()) { mini.isVisible() ? mini.hide() : mini.show(); return; }
  const wa = screen.getPrimaryDisplay().workArea;
  mini = new BrowserWindow({ width: 270, height: 200, x: wa.x + wa.width - 290, y: wa.y + wa.height - 220, frame: false, alwaysOnTop: true, skipTaskbar: true, resizable: false, backgroundColor: '#1d2024', webPreferences: { preload: path.join(__dirname, 'preload.js') } });
  mini.loadFile(path.join(__dirname, 'mini.html'));
}
ipcMain.on('mini:resize', (_, h) => {
  if (!mini || mini.isDestroyed() || !(h > 0)) return;
  const b = mini.getBounds(), wa = screen.getDisplayMatching(b).workArea;
  const H = Math.min(Math.ceil(h), wa.height - 20);
  if (Math.abs(H - b.height) < 2) return;
  const y = Math.min(b.y, wa.y + wa.height - H - 10); // mantém dentro da tela
  mini.setBounds({ x: b.x, y: Math.max(wa.y, y), width: b.width, height: H });
});
ipcMain.on('mini:close', () => mini && mini.hide());
ipcMain.on('mini:open', () => { mini && mini.hide(); showWin(); });
let noticed = false;
function hideToTray() {
  win.hide();
  if (!noticed) {
    noticed = true;
    new Notification({ title: 'NMonitor continua em execução', body: 'O app foi para a bandeja do sistema. Clique no ícone para abrir ou use Sair no menu para encerrar.' }).show();
  }
}
function showWin() { if (win) { win.show(); win.restore(); win.focus(); } }
function makeTray() {
  const n = 16, buf = Buffer.alloc(n * n * 4);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const d = Math.hypot(x - 7.5, y - 7.5), i = (y * n + x) * 4;
    if (d <= 7) { buf[i] = 0xb7; buf[i + 1] = 0xe7; buf[i + 2] = 0x6e; buf[i + 3] = 255; }
  }
  tray = new Tray(APP_ICON.isEmpty() ? nativeImage.createFromBitmap(buf, { width: n, height: n }) : APP_ICON.resize({ width: 32, height: 32 }));
  tray.setToolTip('NMonitor');
  tray.on('click', toggleMini);
  tray.on('double-click', showWin);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Abrir NMonitor', click: showWin },
    { label: 'Mini monitor', click: toggleMini },
    { label: 'Alternar overlay (F10)', click: () => toggleOverlay() },
    { type: 'separator' },
    { label: 'Sair', click: () => { quitting = true; app.quit(); } }
  ]));
}
app.on('before-quit', () => { quitting = true; });
app.on('will-quit', () => { saveEnergy(); try { winGpuProc && winGpuProc.kill(); } catch { } });
function sampleGpu() {
  return new Promise(res => {
    execFile('nvidia-smi', ['--query-gpu=utilization.gpu,temperature.gpu,memory.used,memory.total,name', '--format=csv,noheader,nounits'],
      { timeout: 2000, windowsHide: true }, (err, out) => {
        if (err) { startWinGpu(); return res(winGpu); }
        const [u, t, mu, mt, name] = out.trim().split('\n')[0].split(',').map(s => s.trim());
        res({ util: +u, temp: +t, vramUsed: +mu, vramTotal: +mt, name });
      });
  });
}
let gpuName = null;
setInterval(async () => {
  const cores = sampleCpu();
  const cpu = Math.round(cores.reduce((a, b) => a + b, 0) / cores.length);
  const ram = Math.round(100 * (1 - os.freemem() / os.totalmem()));
  const g = await sampleGpu();
  if (g) gpuName = g.name;
  Object.assign(latest, { cpu, ram, gpu: g ? g.util : null, gpuTemp: g ? g.temp : null, vram: g ? { used: g.vramUsed, total: g.vramTotal } : null });
  if (lhm.gpuTemp != null) latest.gpuTemp = lhm.gpuTemp; latest.cpuTemp = lhm.cpuTemp; latest.lhm = lhm.ok;
  const en = estimateEnergy(cpu, latest.gpu, lhm); latest.watts = en.watts; Object.assign(latest, { cpuW: en.cpuW, gpuW: en.gpuW, cpuMhz: os.cpus()[0].speed, ramUsed: os.totalmem() - os.freemem(), ramTotal: os.totalmem() });
  const payload = { ...latest, energy: en, cores, gpuName, gpuEng: g && g.eng || null, cpuMhz: os.cpus()[0].speed, cpuName: os.cpus()[0].model.trim(), ramTotal: os.totalmem(), ramUsed: os.totalmem() - os.freemem() };
  send('stats', payload);
  if (mini && !mini.isDestroyed() && mini.isVisible()) mini.webContents.send('stats', payload);
  sendOverlay();
}, 1000);

setInterval(async () => {
  try {
    const p = await si.processes();
    const list = p.list.map(x => ({ pid: x.pid, name: x.name, cpu: +x.cpu.toFixed(1), mem: Math.round(x.memRss / 1024) }))
      .sort((a, b) => b.cpu - a.cpu);
    send('procs', list);
  } catch { }
}, 3000);

// ---------- Velocidade por programa (ETW Kernel-Network via logman/tracerpt; exige administrador) ----------
const ETW = { status: 'init', speeds: {}, sess: 'nmon_net' };
const ETW_GUID = '{7DD42A49-5329-4832-8DFD-43D979153A88}';
const ETW_SEND = new Set([10, 26, 42, 58]), ETW_RECV = new Set([11, 27, 43, 59]);
const runP = (cmd, args) => new Promise(res => execFile(cmd, args, { windowsHide: true, maxBuffer: 64 * 1024 * 1024 }, (err, out, eo) => res({ err, out: String(out || ''), eo: String(eo || '') })));
const sleepMs = ms => new Promise(r => setTimeout(r, ms));
const IP4 = /^\d{1,3}(\.\d{1,3}){3}$/;
const isPubIp = v => IP4.test(v) && !isPrivate(v) && !/^(2[2-5]\d)\./.test(v);
function remoteFromEtw(c, snd) {
  for (let k = 21; k < 28 && k < c.length - 3; k++) {
    const d = String(c[k]).replace(/"/g, '').trim(), s = String(c[k + 1]).replace(/"/g, '').trim();
    if (!IP4.test(d) || !IP4.test(s)) continue;
    const dp = Number(String(c[k + 2]).trim()) || 0, sp = Number(String(c[k + 3]).trim()) || 0;
    const dPub = isPubIp(d), sPub = isPubIp(s);
    if (dPub && !sPub) return { ip: d, port: dp };
    if (sPub && !dPub) return { ip: s, port: sp };
    if (dPub && sPub) return snd ? { ip: d, port: dp } : { ip: s, port: sp };
    return { ip: '', port: 0 };
  }
  return { ip: '', port: 0 };
}
async function parseEtl(f, dt) {
  const csv = f.replace(/\.etl$/i, '.csv');
  await runP('tracerpt', [f, '-of', 'CSV', '-o', csv, '-y']);
  let txt;
  try { txt = fs.readFileSync(csv, 'latin1'); } catch { ETW.status = 'erro: tracerpt não gerou saída'; return; }
  const acc = {}; let sampled = false;
  for (const l of txt.split('\n')) {
    const c = l.split(',');
    const id = parseInt(c[2], 10);
    const snd = ETW_SEND.has(id), rcv = ETW_RECV.has(id);
    if (!snd && !rcv) continue;
    let pid = Number(String(c[19]).replace(/"/g, '').trim());
    const size = Number(String(c[20]).replace(/"/g, '').trim());
    if (!(size >= 0)) continue;
    if (!isFinite(pid) || pid < 0) pid = Number(String(c[9]).trim());
    const a = acc[pid] || (acc[pid] = { d: 0, u: 0, c: {} });
    if (snd) a.u += size; else a.d += size;
    // destino remoto: nos eventos de recebimento "daddr" pode ser o IP local; por isso olhamos
    // daddr e saddr e usamos o endereço NÃO privado como remoto (e a porta correspondente).
    const rm = remoteFromEtw(c, snd);
    const rip = rm.ip, rport = rm.port;
    const sk = snd ? 'S' : 'R';
    if (!sampled || !sampled[sk]) { sampled = sampled || {}; sampled[sk] = true; try { fs.writeFileSync(path.join(app.getPath('userData'), 'etw-sample-' + sk + '.txt'), l.slice(0, 600)); } catch { } }
    if (rip) { const x = a.c[rip] || (a.c[rip] = { d: 0, u: 0, port: rport, pr: {} }); x.pr[(id === 42 || id === 58) ? 'UDP' : 'TCP'] = 1; if (snd) x.u += size; else x.d += size; }
  }
  const sp = {};
  for (const [pid, v] of Object.entries(acc)) { const cc = {}; for (const [ip, x] of Object.entries(v.c)) cc[ip] = { d: x.d / dt, u: x.u / dt, port: x.port, protos: Object.keys(x.pr) }; sp[pid] = { d: v.d / dt, u: v.u / dt, c: cc }; }
  ETW.speeds = sp; ETW.status = 'ok';
  try { fs.unlinkSync(f); fs.unlinkSync(csv); } catch { }
}
async function etwLoop() {
  const adm = await runP('net', ['session']);
  if (adm.err) { ETW.status = 'admin'; return; }
  await runP('logman', ['stop', ETW.sess, '-ets']);
  let n = 0; const tmp = app.getPath('temp');
  ETW.status = 'starting';
  while (!quitting) {
    const f = path.join(tmp, 'nmon_net_' + process.pid + '_' + (n++ % 4) + '.etl');
    try { fs.unlinkSync(f); } catch { }
    const st = await runP('logman', ['start', ETW.sess, '-p', ETW_GUID, '0x30', '0x5', '-o', f, '-ets']);
    if (st.err) { ETW.status = 'erro: ' + (st.out + st.eo).trim().split('\n')[0].slice(0, 140); await sleepMs(10000); continue; }
    const t0 = Date.now(); await sleepMs(4000);
    await runP('logman', ['stop', ETW.sess, '-ets']);
    parseEtl(f, Math.max(1, (Date.now() - t0) / 1000));
  }
}
app.whenReady().then(etwLoop);
app.on('will-quit', () => { try { require('child_process').execFileSync('logman', ['stop', ETW.sess, '-ets'], { windowsHide: true, timeout: 3000 }); } catch { } });

// ---------- Reiniciar como administrador ----------
ipcMain.handle('app:relaunchAdmin', () => new Promise(resolve => {
  const q = s => "'" + String(s).replace(/'/g, "''") + "'";
  const args = app.isPackaged ? '' : ' -ArgumentList ' + q(app.getAppPath());
  app.releaseSingleInstanceLock();
  execFile('powershell', ['-NoProfile', '-Command', 'Start-Process -FilePath ' + q(process.execPath) + args + ' -Verb RunAs'], { windowsHide: true }, err => {
    if (err) { app.requestSingleInstanceLock(); return resolve({ ok: false }); } // UAC recusado
    resolve({ ok: true });
    setTimeout(() => { quitting = true; app.quit(); }, 600);
  });
}));

// ---------- Rede (conexões ativas) ----------
const dnsCache = new Map();
function resolveHost(ip) {
  if (dnsCache.has(ip)) return dnsCache.get(ip);
  dnsCache.set(ip, '');
  const t = new Promise((_, rej) => setTimeout(() => rej(), 2500));
  Promise.race([dns.reverse(ip), t]).then(h => dnsCache.set(ip, h[0] || '')).catch(() => dnsCache.set(ip, ''));
  return '';
}
const isPrivate = ip => /^(127\.|10\.|192\.168\.|169\.254\.|0\.0\.0\.0|172\.(1[6-9]|2\d|3[01])\.)/.test(ip) || ip === '::1' || ip.startsWith('fe80') || ip === '*';
function run(cmd, args) {
  return new Promise(res => execFile(cmd, args, { maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (e, out) => res(out || '')));
}
async function sampleNet() {
  const [ns, tl] = await Promise.all([run('netstat', ['-ano', '-p', 'TCP']), run('tasklist', ['/fo', 'csv', '/nh'])]);
  const names = {};
  tl.split('\n').forEach(l => { const m = l.match(/^"([^"]+)","(\d+)"/); if (m) names[m[2]] = m[1]; });
  const rows = [];
  for (const l of ns.split('\n')) {
    const m = l.trim().match(/^TCP\s+(\S+):(\d+)\s+(\S+):(\d+)\s+(\S+)\s+(\d+)$/);
    if (!m) continue;
    const [, la, lp, ra, rp, st, pid] = m;
    if (st !== 'ESTABLISHED' || isPrivate(ra.replace(/[\[\]]/g, ''))) continue;
    rows.push({ pid: +pid, proc: names[pid] || '?', local: `${la}:${lp}`, ip: ra.replace(/[\[\]]/g, ''), port: +rp, host: resolveHost(ra.replace(/[\[\]]/g, '')) });
  }
  rows.sort((a, b) => a.proc.localeCompare(b.proc));
  const speeds = Object.entries(ETW.speeds).map(([pid, v]) => ({ pid: +pid, name: names[pid] || (+pid === 4 ? 'System' : 'PID ' + pid), d: v.d, u: v.u, c: Object.fromEntries(Object.entries(v.c || {}).filter(([, x]) => x.d + x.u > 0).map(([ip, x]) => [ip, { ...x, host: dnsCache.get(ip) ?? resolveHost(ip) }])) }));
  send('net', { rows, speeds, etw: ETW.status });
}
setInterval(sampleNet, 2500);

// ---------- MTR (tracert em rodadas, estatísticas por salto) ----------
let mtr = null;
function mtrSave(host, reason, rows, round) {
  const d = path.join(app.getPath('userData'), 'mtr-logs'); fs.mkdirSync(d, { recursive: true });
  const ts = new Date(); const pad = n => String(n).padStart(2, '0');
  const name = 'mtr-' + host.replace(/[^A-Za-z0-9.\-]/g, '_') + '-' + ts.getFullYear() + pad(ts.getMonth() + 1) + pad(ts.getDate()) + '-' + pad(ts.getHours()) + pad(ts.getMinutes()) + pad(ts.getSeconds()) + '.txt';
  const f = path.join(d, name);
  const lines = ['NMonitor - MTR salvo automaticamente', 'Data: ' + ts.toLocaleString('pt-BR'), 'Destino: ' + host, 'Motivo: ' + reason, 'Rodada: ' + round, '',
    '#'.padEnd(4) + 'IP'.padEnd(18) + 'Host'.padEnd(36) + 'Perda'.padEnd(8) + 'Env'.padEnd(6) + 'Ultimo'.padEnd(8) + 'Media'.padEnd(8) + 'Melhor'.padEnd(8) + 'Pior'];
  for (const h of rows) lines.push(String(h.hop).padEnd(4) + (h.ip || '???').padEnd(18) + String(h.host || '').slice(0, 34).padEnd(36) + (h.loss + '%').padEnd(8) + String(h.sent).padEnd(6) + String(h.last ?? '-').padEnd(8) + String(h.avg ?? '-').padEnd(8) + String(h.best ?? '-').padEnd(8) + String(h.worst ?? '-'));
  fs.writeFileSync(f, lines.join('\r\n'));
  return f;
}
function startMtr(host, opts) {
  stopMtr();
  if (!/^[A-Za-z0-9.\-:]{1,253}$/.test(host)) return send('mtr:error', 'Destino inválido');
  const timeout = [100, 250, 500, 1000, 2000].includes(+(opts || {}).timeout) ? +opts.timeout : 1000;
  const autosave = !!(opts || {}).autosave;
  const hops = {}; // n -> {ip,sent,recv,last,best,worst,sum}
  mtr = { stop: false, proc: null };
  const cur = mtr;
  const st = { running: true, round: 0, hop: 0, timeout, startedAt: Date.now(), roundStart: 0, lastRoundMs: null, saved: 0 };
  let lastSave = 0, lastSig = '';
  const status = () => send('mtr:status', { ...st });
  const rows = () => Object.entries(hops).map(([n, h]) => ({
    hop: +n, ip: h.ip, host: h.ip ? (dnsCache.get(h.ip) ?? resolveHost(h.ip)) : '', loss: h.sent ? Math.round(100 * (1 - h.recv / h.sent)) : 0,
    sent: h.sent, last: h.last, avg: h.recv ? +(h.sum / h.recv).toFixed(1) : null, best: h.best, worst: h.worst
  })).sort((a, b) => a.hop - b.hop);
  const push = () => {
    const r = rows(); send('mtr:data', r);
    if (autosave && Date.now() - lastSave > 30000 && r.length) {
      // só salva quando a perda afeta a conexão: perda no 1º salto (rede local) ou chegando ao destino
      const first = r[0], dest = r[r.length - 1];
      const lost = h => h.sent - Math.round(h.sent * (100 - h.loss) / 100);
      let why = '', hop = 0, sig = '';
      if (first.ip && first.sent >= 6 && first.loss >= 5) { why = 'perda de ' + first.loss + '% no 1º salto (rede local), afeta toda a conexão'; hop = first.hop; sig = 'f' + lost(first); }
      else if (r.length > 1 && dest.ip && dest.sent >= 6 && dest.loss >= 5 && dest.loss < 100) { why = 'perda de ' + dest.loss + '% chegando ao destino (salto ' + dest.hop + ')'; hop = dest.hop; sig = 'd' + lost(dest); }
      if (why && sig !== lastSig) {
        lastSave = Date.now(); lastSig = sig;
        try { const f = mtrSave(host, why, r, st.round); st.saved++; send('mtr:saved', { file: f, hop, count: st.saved, why }); } catch (e) { send('mtr:error', 'Falha ao salvar: ' + e.message); }
      }
    }
  };
  const round = () => {
    if (cur.stop) return;
    st.round++; st.hop = 0; st.roundStart = Date.now(); status();
    const p = spawn('tracert', ['-d', '-4', '-h', '30', '-w', String(timeout), host], { windowsHide: true });
    cur.proc = p;
    let buf = '';
    p.stdout.on('data', d => {
      buf += d.toString('latin1');
      const lines = buf.split(/\r?\n/); buf = lines.pop();
      for (const l of lines) {
        const mm = l.match(/^\s*(\d+)\s+(.*)$/);
        if (!mm) continue;
        const n = +mm[1];
        const probes = [...mm[2].matchAll(/(<?\d+)\s*ms|\*/g)];
        if (!probes.length) continue;
        st.hop = n;
        const h = hops[n] || (hops[n] = { ip: '', sent: 0, recv: 0, last: null, best: null, worst: null, sum: 0 });
        const ip = (mm[2].match(/(\d+\.\d+\.\d+\.\d+)\s*$/) || [])[1];
        if (ip) h.ip = ip;
        for (const pr of probes.slice(0, 3)) {
          h.sent++;
          if (pr[1]) {
            const v = parseInt(pr[1].replace('<', ''), 10);
            h.recv++; h.last = v; h.sum += v; h.best = h.best === null ? v : Math.min(h.best, v); h.worst = Math.max(h.worst ?? 0, v);
          }
        }
      }
      status(); push();
    });
    p.on('close', () => { st.lastRoundMs = Date.now() - st.roundStart; push(); status(); if (!cur.stop) setTimeout(round, 300); });
  };
  round();
}
function stopMtr() {
  if (!mtr) return;
  send('mtr:status', { running: false });
  mtr.stop = true;
  try { mtr.proc && mtr.proc.kill(); } catch { }
  mtr = null;
}

// ---------- FPS via PresentMon (ETW) ----------
let pm = null;
function findPresentMon() {
  const dirs = toolDirs();
  for (const d of dirs) {
    try { const f = fs.readdirSync(d).find(n => /^presentmon.*\.exe$/i.test(n)); if (f) return path.join(d, f); } catch { }
  }
  return null;
}
const IGNORE = new Set(['dwm.exe', 'explorer.exe', 'electron.exe', 'nmonitor.exe', 'searchhost.exe', 'shellexperiencehost.exe', 'startmenuexperiencehost.exe', 'applicationframehost.exe', 'textinputhost.exe']);
// Janela em foco (PID), para medir o FPS só da aplicação em uso
let fgProc = null, fgPid = 0;
function startFg() {
  if (fgProc) return;
  fgProc = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'fg.ps1')], { windowsHide: true });
  let b = '';
  fgProc.stdout.on('data', d => { b += d.toString(); const ls = b.split(/\r?\n/); b = ls.pop(); for (const l of ls) { const n = parseInt(l, 10); if (n >= 0) fgPid = n; } });
  fgProc.on('close', () => { fgProc = null; });
}
function stopFg() { if (fgProc) { try { fgProc.kill(); } catch { } fgProc = null; } fgPid = 0; }
app.on('will-quit', stopFg);

let fpsSeen = []; // aplicações que estão apresentando quadros agora (para escolher no app)
function startFps() {
  const exe = findPresentMon();
  if (!exe) { latest.fpsStatus = 'nopm'; return; }
  startFg();
  const frames = new Map(); // pid -> { app, sc: Map(swapchain -> [{t, ms}]) }
  let cols = null, lastGood = 0;
  pm = spawn(exe, ['--output_stdout', '--no_console_stats', '--stop_existing_session'], { windowsHide: true });
  latest.fpsStatus = 'running';
  let buf = '';
  pm.stdout.on('data', d => {
    buf += d.toString();
    const lines = buf.split(/\r?\n/); buf = lines.pop();
    for (const l of lines) {
      const f = l.split(',');
      if (!cols) {
        if (f.includes('Application')) cols = { app: f.indexOf('Application'), pid: f.indexOf('ProcessID'), sc: f.indexOf('SwapChainAddress'), ms: f.includes('MsBetweenPresents') ? f.indexOf('MsBetweenPresents') : f.indexOf('FrameTime') };
        continue;
      }
      const appName = f[cols.app], ms = parseFloat(f[cols.ms]);
      if (!appName || !(ms > 0) || IGNORE.has(appName.toLowerCase())) continue;
      const pid = cols.pid >= 0 ? parseInt(f[cols.pid], 10) || 0 : 0;
      let e = frames.get(pid); if (!e) frames.set(pid, e = { app: appName, sc: new Map() });
      const k = cols.sc >= 0 ? f[cols.sc] : '';
      const arr = e.sc.get(k) || []; arr.push({ t: Date.now(), ms }); e.sc.set(k, arr);
    }
  });
  pm.stderr.on('data', d => { if (/access|admin|privilege/i.test(d.toString())) latest.fpsStatus = 'admin'; });
  pm.on('close', () => { pm = null; if (latest.fpsStatus === 'running') latest.fpsStatus = 'stopped'; });
  const tick = setInterval(() => {
    if (!pm) return clearInterval(tick);
    const now = Date.now(), live = new Map(); // pid -> { app, arr } (swapchain com mais quadros)
    for (const [pid, e] of frames) {
      let best = null;
      for (const [k, arr] of e.sc) {
        while (arr.length && now - arr[0].t > 1000) arr.shift();
        if (!arr.length) { e.sc.delete(k); continue; }
        if (!best || arr.length > best.length) best = arr;
      }
      if (!best) { frames.delete(pid); continue; }
      live.set(pid, { app: e.app, arr: best });
    }
    fpsSeen = [...new Set([...live.values()].map(v => v.app))];
    let pick = null;
    const target = (prefs.fpsTarget || 'auto').toLowerCase();
    if (target !== 'auto') {
      for (const v of live.values()) if (v.app.toLowerCase() === target && (!pick || v.arr.length > pick.arr.length)) pick = v;
    } else {
      // automático: aplicação em foco; se ela não gera quadros (ex.: foco no NMonitor ou em outro monitor), mantém o último jogo/app que estava ativo
      if (live.has(fgPid)) { pick = live.get(fgPid); lastGood = fgPid; }
      else if (live.has(lastGood)) pick = live.get(lastGood);
    }
    if (pick) { latest.fps = pick.arr.length; latest.frameMs = +(pick.arr.reduce((s, x) => s + x.ms, 0) / pick.arr.length).toFixed(1); latest.fpsApp = pick.app; }
    else { latest.fps = null; latest.frameMs = null; latest.fpsApp = null; }
  }, 500);
}
function stopFps() { if (pm) { try { pm.kill(); } catch { } pm = null; } stopFg(); fpsSeen = []; latest.fps = null; latest.frameMs = null; latest.fpsApp = null; }

// ---------- Overlay ----------
function placeOverlay() {
  if (!overlay) return;
  const wa = screen.getPrimaryDisplay().bounds;
  const line = state.layout === 'line', sc = state.scale || 1, m = 12, e = state.edge;
  const horiz = line && (e === 'top' || e === 'bottom'), vert = line && !horiz;
  const w = Math.round((horiz ? 760 : vert ? 200 : 240) * sc), h = Math.round((horiz ? 70 : vert ? 300 : 260) * sc);
  const W = Math.min(w, wa.width - 24), Hh = Math.min(h, wa.height - 24);
  let x, y;
  if (horiz) { x = wa.x + Math.round((wa.width - W) / 2); y = e === 'top' ? wa.y + m : wa.y + wa.height - Hh - m; }
  else if (vert) { x = e === 'left' ? wa.x + m : wa.x + wa.width - W - m; y = wa.y + Math.round((wa.height - Hh) / 2); }
  else { x = state.corner.includes('r') ? wa.x + wa.width - W - m : wa.x + m; y = state.corner.includes('b') ? wa.y + wa.height - Hh - m : wa.y + m; }
  if (state.pos) { x = state.pos.x; y = state.pos.y; }
  overlay.setBounds({ x, y, width: W, height: Hh });
}
let ovTop = null;
function toggleOverlay(on) {
  state.overlayOn = on ?? !state.overlayOn;
  if (state.overlayOn) {
    overlay = new BrowserWindow({
      width: 220, height: 150, frame: false, transparent: true, alwaysOnTop: true, focusable: false, skipTaskbar: true, hasShadow: false, resizable: false,
      webPreferences: { preload: path.join(__dirname, 'preload.js') }
    });
    overlay.setAlwaysOnTop(true, 'screen-saver');
    overlay.setIgnoreMouseEvents(true, { forward: true });
    clearInterval(ovTop); ovTop = setInterval(() => { if (overlay && !overlay.isDestroyed()) { overlay.setAlwaysOnTop(true, 'screen-saver', 1); overlay.moveTop(); if (!overlay.isVisible()) overlay.showInactive(); } }, 1500);
    overlay.loadFile(path.join(__dirname, 'overlay.html'));
    placeOverlay();
    if (!pm) startFps();
  } else {
    state.moving = false; clearInterval(ovTop);
    if (overlay) overlay.destroy(); overlay = null;
    stopFps();
  }
  send('state', publicState());
}
const publicState = () => ({ ...state, pm: !!findPresentMon(), fpsStatus: latest.fpsStatus, toolsDir: userTools() });

// ---------- Componentes extras (download opcional) ----------
const extrasScript = () => app.isPackaged ? path.join(process.resourcesPath, 'extras.ps1') : path.join(__dirname, '..', 'build', 'extras.ps1');
const findTool = rel => { for (const d of toolDirs()) { const f = path.join(d, rel); if (fs.existsSync(f)) return f; } return null; };
const extrasStatus = () => ({ lhm: !!findTool(path.join('LibreHardwareMonitor', 'LibreHardwareMonitor.exe')), speedtest: !!findTool(path.join('speedtest', 'speedtest.exe')), presentmon: !!findPresentMon(), dir: userTools() });
const extrasBusy = new Set();
ipcMain.handle('extras:status', () => extrasStatus());
async function freeLhmForUpdate() {
  // os arquivos do LibreHardwareMonitor ficam travados enquanto ele roda: fecha antes de atualizar
  stopLhm();
  const run = async () => (await runP('tasklist', ['/fi', 'imagename eq LibreHardwareMonitor.exe', '/fo', 'csv', '/nh'])).out.toLowerCase().includes('librehardwaremonitor.exe');
  if (!(await run())) return true;
  await runP('taskkill', ['/im', 'LibreHardwareMonitor.exe', '/f']);
  await sleepMs(800);
  return !(await run());
}
ipcMain.handle('extras:install', async (_, id) => {
  let reopen = false;
  if (id === 'lhm' && lhmExePath()) {
    reopen = true;
    if (!(await freeLhmForUpdate())) return { ok: false, error: 'Feche o LibreHardwareMonitor (ele está aberto como administrador) e tente de novo.', status: extrasStatus() };
  }
  const r = await installExtra(id);
  if (reopen) autoStartLhm();
  return r;
});
const installExtra = id => new Promise(resolve => {
  if (!['lhm', 'speedtest', 'presentmon'].includes(id) || extrasBusy.has(id)) return resolve({ ok: false, error: 'indisponível' });
  extrasBusy.add(id);
  let out = '';
  const p = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', extrasScript(), '-Id', id, '-Dest', userTools()], { windowsHide: true });
  p.stdout.on('data', d => { out += d; });
  p.on('error', e => { extrasBusy.delete(id); resolve({ ok: false, error: e.message }); });
  p.on('close', code => {
    extrasBusy.delete(id);
    const ok = code === 0 && /\bOK\b/.test(out);
    if (ok && id === 'presentmon' && !pm) startFps();
    if (ok && id === 'lhm') autoStartLhm();
    if (ok) srvCache = null;
    resolve({ ok, error: ok ? null : (out.split('\n').filter(l => /^ERRO/.test(l)).pop() || 'falha no download').trim(), status: extrasStatus() });
  });
});
// ---------- LibreHardwareMonitor junto com o NMonitor ----------
const prefsFile = () => path.join(app.getPath('userData'), 'prefs.json');
const prefs = { autoLhm: true, autoStart: false, fpsTarget: 'auto' };
try { Object.assign(prefs, JSON.parse(fs.readFileSync(prefsFile(), 'utf8'))); } catch { }
const savePrefs = () => { try { fs.writeFileSync(prefsFile(), JSON.stringify(prefs)); } catch { } };
let lhmChild = null, lhmAuto = 'off'; // off | running | external | needadmin | notinstalled
const lhmExePath = () => findTool(path.join('LibreHardwareMonitor', 'LibreHardwareMonitor.exe'));
async function autoStartLhm() {
  if (!prefs.autoLhm) { lhmAuto = 'off'; return; }
  if (lhmChild) { lhmAuto = 'running'; return; }
  const exe = lhmExePath();
  if (!exe) { lhmAuto = 'notinstalled'; return; }
  const tl = await runP('tasklist', ['/fi', 'imagename eq LibreHardwareMonitor.exe', '/fo', 'csv', '/nh']);
  if (tl.out.toLowerCase().includes('librehardwaremonitor.exe')) { lhmAuto = 'external'; return; } // já aberto por você: não mexe
  if ((await runP('net', ['session'])).err) { lhmAuto = 'needadmin'; return; } // sem admin o LHM não leria os sensores
  lhmChild = spawn(exe, [], { cwd: path.dirname(exe), stdio: 'ignore' });
  lhmChild.on('error', () => { lhmChild = null; lhmAuto = 'notinstalled'; });
  lhmChild.on('close', () => { lhmChild = null; if (lhmAuto === 'running') lhmAuto = 'off'; });
  lhmAuto = 'running';
}
function stopLhm() {
  if (!lhmChild) return;
  try { require('child_process').execFileSync('taskkill', ['/pid', String(lhmChild.pid), '/t', '/f'], { windowsHide: true, timeout: 3000 }); } catch { }
  lhmChild = null;
}
app.whenReady().then(() => setTimeout(autoStartLhm, 1500));
app.on('will-quit', stopLhm);
ipcMain.handle('prefs:autoLhm', async (_, v) => { prefs.autoLhm = !!v; savePrefs(); if (prefs.autoLhm) await autoStartLhm(); else { stopLhm(); lhmAuto = 'off'; } return { autoLhm: prefs.autoLhm, lhmAuto }; });
ipcMain.handle('prefs:get', () => ({ autoLhm: prefs.autoLhm, lhmAuto }));
// ---------- Iniciar com o Windows ----------
// O NMonitor exige administrador; uma entrada comum de inicialização não consegue elevar sozinha.
// Por isso usa-se uma tarefa agendada "ao entrar" com privilégios mais altos (sem aviso do UAC).
const TASK = 'NMonitor';
const psq = s => "'" + String(s).replace(/'/g, "''") + "'";
async function setAutoStart(on) {
  let ps;
  if (on) {
    const exe = process.execPath, argStr = (app.isPackaged ? '' : '"' + app.getAppPath() + '" ') + '--hidden';
    ps = `$ErrorActionPreference='Stop';$u=[Security.Principal.WindowsIdentity]::GetCurrent().Name;` +
      `$a=New-ScheduledTaskAction -Execute ${psq(exe)} -Argument ${psq(argStr)} -WorkingDirectory ${psq(path.dirname(exe))};` +
      `$t=New-ScheduledTaskTrigger -AtLogOn -User $u;$t.Delay='PT15S';` +
      `$p=New-ScheduledTaskPrincipal -UserId $u -LogonType Interactive -RunLevel Highest;` +
      `$s=New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable;` +
      `Register-ScheduledTask -TaskName ${psq(TASK)} -Action $a -Trigger $t -Principal $p -Settings $s -Force|Out-Null`;
  } else ps = `Unregister-ScheduledTask -TaskName ${psq(TASK)} -Confirm:$false -ErrorAction SilentlyContinue`;
  const r = await runP('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps]);
  if (r.err && on) return { ok: false, error: (r.eo || r.out || r.err.message).trim().split('\n')[0].slice(0, 160) };
  return { ok: true };
}
async function autoStartEnabled() {
  const r = await runP('schtasks', ['/query', '/tn', TASK]);
  return !r.err;
}
ipcMain.handle('autostart:get', async () => ({ on: await autoStartEnabled() }));
ipcMain.handle('autostart:set', async (_, v) => {
  const r = await setAutoStart(!!v);
  if (r.ok) { prefs.autoStart = !!v; savePrefs(); }
  return { ...r, on: await autoStartEnabled() };
});
// mantém o caminho da tarefa atualizado (após atualizar/mover o app)
app.whenReady().then(() => { if (prefs.autoStart) setAutoStart(true); });

// ---------- Aplicação do FPS ----------
ipcMain.handle('fps:apps', () => ({ target: prefs.fpsTarget || 'auto', seen: fpsSeen, current: latest.fpsApp }));
ipcMain.handle('fps:setTarget', (_, t) => { prefs.fpsTarget = String(t || 'auto').slice(0, 120); savePrefs(); return { target: prefs.fpsTarget }; });
ipcMain.handle('extras:launchLhm', () => new Promise(resolve => {
  const exe = findTool(path.join('LibreHardwareMonitor', 'LibreHardwareMonitor.exe'));
  if (!exe) return resolve({ ok: false });
  execFile('powershell', ['-NoProfile', '-Command', `Start-Process -FilePath '${exe.replace(/'/g, "''")}' -Verb RunAs -WorkingDirectory '${path.dirname(exe).replace(/'/g, "''")}'`], { windowsHide: true }, err => resolve({ ok: !err }));
}));
ipcMain.on('extras:openfolder', () => { fs.mkdirSync(userTools(), { recursive: true }); shell.openPath(userTools()); });

app.whenReady().then(() => { if (!energy.hw) runDetect(); });
ipcMain.handle('state:get', () => publicState());
ipcMain.handle('overlay:toggle', (_, on) => { toggleOverlay(on); return publicState(); });
ipcMain.handle('overlay:set', (_, patch) => {
  if (patch.corner) { state.corner = patch.corner; state.pos = null; }
  if (patch.edge) { state.edge = patch.edge; state.pos = null; }
  if (patch.layout) state.pos = null;
  if (patch.opacity != null) state.opacity = Math.min(1, Math.max(0.2, +patch.opacity));
  if (patch.bg != null) state.bg = Math.min(1, Math.max(0, +patch.bg));
  if (patch.scale) state.scale = patch.scale;
  if (patch.layout) state.layout = patch.layout;
  if (patch.modes) Object.assign(state.modes, patch.modes);
  if (patch.show) Object.assign(state.show, patch.show);
  placeOverlay(); sendOverlay(); return publicState();
});
ipcMain.handle('tray:set', (_, v) => { state.toTray = !!v; return publicState(); });
ipcMain.handle('energy:set', (_, p) => { const t = parseFloat(String(p && p.tariff).replace(',', '.')); if (isFinite(t) && t >= 0) energy.settings.tariff = t; saveEnergy(); return energy.settings; });
ipcMain.handle('energy:detect', async () => { await runDetect(); return { settings: energy.settings, hw: energy.hw }; });
function setMove(on) {
  if (!overlay || overlay.isDestroyed()) { state.moving = false; return; }
  state.moving = on;
  overlay.setIgnoreMouseEvents(!on, { forward: true });
  if (!on) { const b = overlay.getBounds(); state.pos = { x: b.x, y: b.y }; }
  sendOverlay(); send('state', publicState());
}
ipcMain.handle('overlay:move', (_, on) => { setMove(!!on); return publicState(); });
ipcMain.on('overlay:interactive', (_, v) => { if (overlay && !overlay.isDestroyed()) overlay.setIgnoreMouseEvents(!v, { forward: true }); });
ipcMain.on('overlay:off', () => toggleOverlay(false));
ipcMain.on('theme:set', (_, t) => { if (win && !win.isDestroyed() && win.setTitleBarOverlay) win.setTitleBarOverlay(t === 'light' ? { color: '#f1f2f6', symbolColor: '#1b1e25', height: 40 } : { color: '#1a1b1e', symbolColor: '#e8eaf0', height: 40 }); });
// ---------- Teste de velocidade (Cloudflare) e informações da conexão ----------
const CF = 'https://speed.cloudflare.com';
let speedProc = null;
const STX = () => { for (const d of toolDirs()) { const f = path.join(d, 'speedtest', 'speedtest.exe'); if (fs.existsSync(f)) return f; } return path.join(userTools(), 'speedtest', 'speedtest.exe'); };
const STA = ['--accept-license', '--accept-gdpr'];
let srvCache = null;
ipcMain.handle('speed:servers', async () => {
  if (srvCache) return srvCache;
  if (!fs.existsSync(STX())) return { error: 'speedtest.exe não encontrado. Coloque em ' + path.join(userTools(), 'speedtest') };
  const r = await runP(STX(), [...STA, '-L', '-f', 'json']);
  try { const j = JSON.parse(r.out.slice(r.out.indexOf('{'))); return (srvCache = { servers: j.servers || [] }); } catch { return { error: 'não foi possível listar os servidores' }; }
});
async function speedTest(serverId) {
  if (speedProc) return;
  const R = { ping: 0, jitter: 0, dl: 0, ul: 0, loss: null, prog: 0, ip: '', ip4: '', ip6: '', isp4: '', srv: '', loc: '', colo: '' };
  const emit = (phase, extra) => send('speed', Object.assign({ phase }, R, extra));
  if (!fs.existsSync(STX())) { emit('error', { error: 'speedtest.exe não encontrado. Coloque em ' + path.join(userTools(), 'speedtest') }); return; }
  emit('trace');
  [R.ip4, R.ip6] = await Promise.all([pubIp('https://1.1.1.1/cdn-cgi/trace'), pubIp('https://[2606:4700:4700::1111]/cdn-cgi/trace')]);
  R.ip = R.ip4 || R.ip6; R.isp4 = await ipInfo(R.ip4 || '');
  const args = [...STA, '-f', 'jsonl']; if (serverId) args.push('-s', String(serverId));
  const p = speedProc = spawn(STX(), args, { windowsHide: true });
  let buf = '', done = false, errTxt = '';
  const mbps = o => (o && o.bandwidth ? o.bandwidth * 8 / 1e6 : 0);
  const onLine = l => {
    let j; try { j = JSON.parse(l); } catch { return; }
    if (j.server && j.server.name) R.srv = j.server.name + (j.server.location ? ' · ' + j.server.location : '') + (j.server.country ? ', ' + j.server.country : '');
    if (j.type === 'ping') { R.ping = j.ping.latency; R.jitter = j.ping.jitter; R.prog = j.ping.progress || 0; emit('ping'); }
    else if (j.type === 'download') { R.dl = mbps(j.download); R.prog = j.download.progress || 0; emit('dl'); }
    else if (j.type === 'upload') { R.ul = mbps(j.upload); R.prog = j.upload.progress || 0; emit('ul'); }
    else if (j.type === 'result') {
      R.ping = j.ping.latency; R.jitter = j.ping.jitter; R.dl = mbps(j.download); R.ul = mbps(j.upload); R.loss = j.packetLoss == null ? null : j.packetLoss;
      if (j.server) R.srv = j.server.name + (j.server.location ? ' · ' + j.server.location : '') + (j.server.country ? ', ' + j.server.country : '');
      if (j.isp) R.isp4 = R.isp4 || j.isp;
      if (j.interface && j.interface.externalIp && !R.ip) R.ip = j.interface.externalIp;
      done = true; emit('done', { time: Date.now() });
    } else if (j.type === 'log' && /error/i.test(j.level || '')) errTxt = j.message || errTxt;
  };
  p.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { onLine(buf.slice(0, i).trim()); buf = buf.slice(i + 1); } });
  p.stderr.on('data', d => { errTxt = String(d).trim().slice(0, 160) || errTxt; });
  p.on('close', () => { speedProc = null; if (!done) emit('error', { error: errTxt || 'teste cancelado' }); });
  p.on('error', e => { speedProc = null; emit('error', { error: e.message }); });
}
ipcMain.on('speed:start', (_, id) => speedTest(id));
ipcMain.on('speed:stop', () => { if (speedProc) speedProc.kill(); });

const pingHost = h => new Promise(res => execFile('ping', ['-n', '4', '-w', '1500', h], { windowsHide: true }, (e, out) => {
  const o = String(out || ''); const ms = [...o.matchAll(/(?:=|<)\s*(\d+)\s*ms/gi)].map(m => +m[1]).filter((v, i) => i < 4);
  const loss = (o.match(/\((\d+)%/) || [])[1];
  res({ avg: ms.length ? ms.reduce((a, b) => a + b, 0) / ms.length : null, loss: loss == null ? null : +loss });
}));
const ipCache = {};
const isPriv = ip => /^(10.|192.168.|172.(1[6-9]|2d|3[01]).|169.254.|127.|fe80:|fc|fd|::1)/i.test(ip);
const KNOWN_DNS = [[/^(1.1.1.1|1.0.0.1|2606:4700:4700::)/, 'Cloudflare'], [/^(8.8.8.8|8.8.4.4|2001:4860:4860::)/, 'Google Public DNS'], [/^(9.9.9.|149.112.112.|2620:fe::)/, 'Quad9'], [/^(208.67.22[02].22[02]|2620:119:)/, 'OpenDNS (Cisco)'], [/^(94.140.1[45].|2a10:50c0:)/, 'AdGuard DNS']];
async function ipInfo(ip) {
  if (!ip) return '';
  if (ipCache[ip]) return ipCache[ip];
  let label = '';
  if (isPriv(ip)) label = 'rede local (roteador repassa ao provedor)';
  else {
    const k = KNOWN_DNS.find(([re]) => re.test(ip));
    if (k) label = k[1];
    else try {
      const j = await (await fetch('https://ipwho.is/' + encodeURIComponent(ip) + '?fields=success,country,city,connection', { signal: AbortSignal.timeout(5000) })).json();
      if (j.success !== false && j.connection) { const c = j.connection; label = (c.isp || c.org || '?') + (c.asn ? ' (AS' + c.asn + ')' : '') + (j.city ? ' · ' + j.city : '') + (j.country ? ', ' + j.country : ''); }
    } catch { }
  }
  if (label) ipCache[ip] = label;
  return label;
}
const COLO = { GRU:'São Paulo, BR', GIG:'Rio de Janeiro, BR', VIX:'Vitória, BR', CNF:'Belo Horizonte, BR', BSB:'Brasília, BR', CWB:'Curitiba, BR', POA:'Porto Alegre, BR', FOR:'Fortaleza, BR', REC:'Recife, BR', SSA:'Salvador, BR', FLN:'Florianópolis, BR', CGB:'Cuiabá, BR', GYN:'Goiânia, BR', MAO:'Manaus, BR', BEL:'Belém, BR', CAW:'Campos, BR', SJP:'São José do Rio Preto, BR', QWJ:'Americana, BR', AEP:'Buenos Aires, AR', EZE:'Buenos Aires, AR', SCL:'Santiago, CL', LIM:'Lima, PE', BOG:'Bogotá, CO', MIA:'Miami, US', ATL:'Atlanta, US', IAD:'Ashburn, US', EWR:'Newark, US', ORD:'Chicago, US', DFW:'Dallas, US', LAX:'Los Angeles, US', LIS:'Lisboa, PT', MAD:'Madri, ES', LHR:'Londres, GB', FRA:'Frankfurt, DE', CDG:'Paris, FR', AMS:'Amsterdã, NL' };
const colName = async code => COLO[code] || '';
const pubIp = async u => { try { const tx = await (await fetch(u, { signal: AbortSignal.timeout(4000), cache: 'no-store' })).text(); return (tx.match(/^ip=(.*)$/m) || [])[1] || ''; } catch { return ''; } };
ipcMain.handle('net:info', async () => {
  const ps = `$ErrorActionPreference='SilentlyContinue';$c=Get-NetIPConfiguration|Where-Object{$_.IPv4DefaultGateway}|Select-Object -First 1;if(-not $c){'{}';exit};$a=Get-NetAdapter -InterfaceIndex $c.InterfaceIndex;$s=Get-NetAdapterStatistics -Name $a.Name;$d=(Get-DnsClientServerAddress -InterfaceIndex $c.InterfaceIndex -AddressFamily IPv4).ServerAddresses;$d6=(Get-DnsClientServerAddress -InterfaceIndex $c.InterfaceIndex -AddressFamily IPv6).ServerAddresses;[pscustomobject]@{name=$a.Name;desc=$a.InterfaceDescription;media=$a.PhysicalMediaType;link=$a.LinkSpeed;mac=$a.MacAddress;ip=($c.IPv4Address|Select-Object -First 1).IPAddress;prefix=($c.IPv4Address|Select-Object -First 1).PrefixLength;gw=($c.IPv4DefaultGateway|Select-Object -First 1).NextHop;dns=@($d);dns6=@($d6);rx=$s.ReceivedBytes;tx=$s.SentBytes}|ConvertTo-Json -Compress`;
  const r = await runP('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps]);
  let info = {}; try { info = JSON.parse(r.out); } catch { }
  const wl = await runP('netsh', ['wlan', 'show', 'interfaces']);
  const kv = {}; for (const l of wl.out.split('\n')) { const m = l.match(/^\s*([^:]+?)\s*:\s*(.+?)\s*$/); if (m && !(m[1] in kv)) kv[m[1].toLowerCase()] = m[2]; }
  const pick = (...ks) => { for (const k of ks) for (const [a, v] of Object.entries(kv)) if (a.startsWith(k)) return v; return ''; };
  if (/802\.11|wi-?fi|wireless/i.test((info.media || '') + (info.desc || '')) && kv.ssid) {
    const ch = +pick('canal', 'channel');
    info.wifi = { ssid: pick('ssid'), signal: pick('sinal', 'signal'), channel: ch, band: ch > 14 ? '5 GHz' : ch ? '2,4 GHz' : '', radio: pick('tipo de r', 'radio type'), auth: pick('autentica', 'authentication') };
  }
  const [pg, pi, p4, p6] = await Promise.all([info.gw ? pingHost(info.gw) : null, pingHost('1.1.1.1'), pubIp('https://1.1.1.1/cdn-cgi/trace'), pubIp('https://[2606:4700:4700::1111]/cdn-cgi/trace')]);
  info.pub4 = p4; info.pub6 = p6;
  const dl = [...(info.dns || []), ...(info.dns6 || [])];
  const [l4, l6, ...ld] = await Promise.all([ipInfo(p4), ipInfo(p6), ...dl.map(ipInfo)]);
  info.l4 = l4; info.l6 = l6; info.dnsL = dl.map((ip, i) => ({ ip, label: ld[i] }));
  info.pingGw = pg; info.pingNet = pi;
  return info;
});

ipcMain.on('mtr:start', (_, host, opts) => startMtr(String(host).trim(), opts));
ipcMain.on('mtr:openlogs', () => { const d = path.join(app.getPath('userData'), 'mtr-logs'); fs.mkdirSync(d, { recursive: true }); shell.openPath(d); });
ipcMain.on('mtr:stop', stopMtr);

app.whenReady().then(() => {
  win = new BrowserWindow({
    width: 1180, height: 780, titleBarStyle: 'hidden', titleBarOverlay: { color: '#1a1b1e', symbolColor: '#e8eaf0', height: 40 },
     show: !process.argv.includes('--hidden'), minWidth: 900, minHeight: 600, backgroundColor: '#1a1b1e', title: 'NMonitor', icon: APP_ICON, autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js') }
  });
  win.loadFile(path.join(__dirname, 'index.html'));
  win.on('minimize', e => { if (state.toTray) { e.preventDefault(); hideToTray(); } });
  win.on('close', e => { if (state.toTray && !quitting) { e.preventDefault(); hideToTray(); } });
  win.on('closed', () => { stopMtr(); stopFps(); app.quit(); });
  makeTray();
  globalShortcut.register('F10', () => toggleOverlay());
  globalShortcut.register('F9', () => { if (state.overlayOn) setMove(!state.moving); });
});
app.on('will-quit', () => { globalShortcut.unregisterAll(); stopMtr(); stopFps(); });

// captura de tela para testes: NM_SHOT=caminho.png electron .
if (process.env.NM_SHOT) app.whenReady().then(() => setTimeout(async () => {
  const pages = (process.env.NM_PAGES || 'ov').split(',');
  for (const p of pages) {
    await win.webContents.executeJavaScript(p === 'chartsA' ? "show('ov');CP={'k-cpu':'gauge','k-gpu':'bars','k-ram':'value',hist:'bars',net:'value',cores:'heat',pw:'area'};redraw()" : p === 'chartsB' ? "show('ov');CP={'k-cpu':'line','k-gpu':'area','k-ram':'gauge',hist:'value',net:'value',cores:'rings',pw:'value'};redraw()" : p === 'netopen' ? "show('net');openProg.add('RiotClientServices.exe');openProg.add('steam.exe');renderNet()" : p === 'ovlline' ? "show('ovl');api.setOverlay({layout:'line'}).then(renderState)" : p === 'ovlblock' ? "api.setOverlay({layout:'block'}).then(renderState)" : p === 'prlist' ? "show('pr');setPView('list')" : p === 'prcat' ? "show('pr');setPView('cat');open.add('Desenvolvimento');renderCats()" : `show('${p}')`);
    await new Promise(r => setTimeout(r, 1500));
    const img = await win.webContents.capturePage();
    fs.writeFileSync(process.env.NM_SHOT.replace('.png', '-' + p + '.png'), img.toPNG());
  }
  quitting = true; app.quit();
}, 9000));
