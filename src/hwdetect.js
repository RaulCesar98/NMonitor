// Detecta o hardware e estima TDP/consumo base. Nada é enviado para a internet.
const { execFile } = require('child_process');
const si = require('systeminformation');

// ---- CPU: TDP típico (W) a partir do nome do modelo ----
function cpuTdpFromName(name, laptop) {
  const n = String(name || '');
  const fallback = laptop ? 28 : 65;
  // AMD Ryzen
  let m = n.match(/ryzen\s+(?:ai\s+)?[3579]\s+(?:pro\s+)?(\d{4,5})(\w*)/i);
  if (m) {
    const num = m[1], suf = (m[2] || '').toUpperCase(), gen = +num[0], tier = num.slice(1, 4);
    if (/^HX/.test(suf)) return 55;
    if (/^HS/.test(suf)) return 35;
    if (/^H/.test(suf)) return 45;
    if (/^U/.test(suf)) return 15;
    if (/X3D/.test(suf)) return 120;
    if (/^GE|^T/.test(suf)) return 35;
    if (/^X/.test(suf)) {
      const hi = tier[0];
      if (gen <= 5) return +hi >= 8 ? 105 : 65;
      if (gen === 7) return hi === '9' ? 170 : 105;
      return hi === '9' ? (tier.startsWith('95') ? 170 : 120) : 65;
    }
    return 65;
  }
  if (/threadripper/i.test(n)) return 280;
  if (/epyc/i.test(n)) return 200;
  // Intel Core / Core Ultra
  m = n.match(/(?:core\s*(?:ultra\s*)?[3579]|i[3579])[\s-]+(\d{3,5})(\w*)/i);
  if (m) {
    const suf = (m[2] || '').toUpperCase();
    if (/^KS/.test(suf)) return 150;
    if (/^HX/.test(suf)) return 55;
    if (/^HS/.test(suf)) return 35;
    if (/^H/.test(suf)) return 45;
    if (/^P/.test(suf)) return 28;
    if (/^U|^G|^V/.test(suf)) return /^V/.test(suf) ? 30 : 15;
    if (/^T/.test(suf)) return 35;
    if (/^K/.test(suf)) return 125;
    return laptop ? 28 : 65;
  }
  if (/xeon/i.test(n)) return 95;
  if (/pentium|celeron/i.test(n)) return laptop ? 15 : 58;
  return fallback;
}

// ---- GPU: TDP típico (W) quando o nvidia-smi não informa ----
const GPU_TABLE = [
  [/rx\s*9070\s*xt/i, 304], [/rx\s*9070/i, 220], [/rx\s*9060\s*xt/i, 160],
  [/rx\s*7900\s*xtx/i, 355], [/rx\s*7900\s*xt/i, 315], [/rx\s*7900\s*gre/i, 260], [/rx\s*7800/i, 263], [/rx\s*7700/i, 245], [/rx\s*7600\s*xt/i, 190], [/rx\s*7600/i, 165],
  [/rx\s*69[05]0/i, 300], [/rx\s*6800\s*xt/i, 300], [/rx\s*6800/i, 250], [/rx\s*6750/i, 250], [/rx\s*6700/i, 230], [/rx\s*6650/i, 180], [/rx\s*6600\s*xt/i, 160], [/rx\s*6600/i, 132], [/rx\s*6500/i, 107], [/rx\s*6400/i, 53],
  [/rx\s*5700\s*xt/i, 225], [/rx\s*5700/i, 180], [/rx\s*5600/i, 150], [/rx\s*5500/i, 130],
  [/rx\s*(580|590)/i, 185], [/rx\s*(570|480|470)/i, 150], [/rx\s*(560|550)/i, 80],
  [/arc.*b580/i, 190], [/arc.*b570/i, 150], [/arc.*a(770|750)/i, 225], [/arc.*a580/i, 185], [/arc.*a380/i, 75], [/arc.*a3\d0/i, 75]
];
const IGPU = /uhd|iris|hd graphics|intel\(r\) graphics|radeon\(tm\) graphics|radeon\s*\d{3}m|vega\s*\d+|radeon graphics/i;
function gpuTdpFromModel(model, vramMb) {
  const s = String(model || '');
  for (const [re, w] of GPU_TABLE) if (re.test(s)) return { w, src: 'tabela' };
  if (IGPU.test(s) && !/arc|rx\s*\d/i.test(s)) return { w: 10, src: 'integrada' };
  const v = +vramMb || 0;
  const w = v >= 16000 ? 300 : v >= 12000 ? 220 : v >= 8000 ? 180 : v >= 6000 ? 130 : v > 0 ? 75 : 130;
  return { w, src: 'estimado pela VRAM' };
}

const nvidiaPower = () => new Promise(res => {
  execFile('nvidia-smi', ['--query-gpu=name,power.default_limit,power.limit', '--format=csv,noheader,nounits'], { timeout: 4000, windowsHide: true }, (err, out) => {
    if (err) return res(null);
    const r = out.trim().split('\n')[0].split(',').map(s => s.trim());
    const w = parseFloat(r[1]) || parseFloat(r[2]);
    res(isFinite(w) && w > 0 ? { name: r[0], w: Math.round(w) } : null);
  });
});

async function detectHardware() {
  const safe = async (p, d) => { try { return await p; } catch { return d; } };
  const [cpu, gfx, mem, disks, bat, nv] = await Promise.all([
    safe(si.cpu(), {}), safe(si.graphics(), { controllers: [] }), safe(si.memLayout(), []), safe(si.diskLayout(), []), safe(si.battery(), {}), nvidiaPower()
  ]);
  const laptop = !!(bat && bat.hasBattery);
  const cpuName = [cpu.manufacturer, cpu.brand].filter(Boolean).join(' ').trim() || 'CPU desconhecida';
  const cpuTdp = cpuTdpFromName(cpu.brand ? cpu.manufacturer + ' ' + cpu.brand : cpuName, laptop);

  // escolhe a GPU dedicada de maior VRAM (ignora a integrada quando houver as duas)
  const ctrls = (gfx.controllers || []).filter(c => c.model && !/basic|remote|virtual|microsoft/i.test(c.model));
  const dedicated = ctrls.filter(c => !(IGPU.test(c.model) && !/arc|rx\s*\d/i.test(c.model)));
  const pick = (dedicated.length ? dedicated : ctrls).sort((a, b) => (b.vram || 0) - (a.vram || 0))[0];
  let gpuName = pick ? pick.model : (nv ? nv.name : 'GPU não detectada'), gpuTdp, gpuSrc;
  if (nv && (!pick || /nvidia|geforce|rtx|gtx/i.test(pick.model))) { gpuName = nv.name; gpuTdp = nv.w; gpuSrc = 'nvidia-smi'; }
  else if (pick) { const r = gpuTdpFromModel(pick.model, pick.vram); gpuTdp = r.w; gpuSrc = r.src; }
  else { gpuTdp = 0; gpuSrc = 'sem GPU'; }

  const ssd = disks.filter(d => /ssd|nvme/i.test((d.type || '') + (d.interfaceType || ''))).length;
  const hdd = Math.max(0, disks.length - ssd);
  const ramMods = mem.length || 2;
  const base = laptop ? 12 + ramMods * 2 + ssd * 2 : 25 + ramMods * 3 + ssd * 3 + hdd * 7 + 5;
  const eff = laptop ? 90 : 88;

  return {
    settings: { cpuTdp, gpuTdp, base, eff },
    hw: {
      cpuName, gpuName, laptop, ramMods, ssd, hdd, gpuSrc,
      cpuSrc: 'tabela por modelo', detectedAt: Date.now()
    }
  };
}

module.exports = { detectHardware, cpuTdpFromName, gpuTdpFromModel };
