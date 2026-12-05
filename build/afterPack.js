// Embute o ícone e as informações no NMonitor.exe (substitui o ícone padrão do Electron).
const path = require('path');
exports.default = async function (ctx) {
  const { rcedit } = await import('rcedit');
  const exe = path.join(ctx.appOutDir, 'NMonitor.exe');
  await rcedit(exe, {
    icon: path.join(__dirname, 'icon.ico'),
    'requested-execution-level': 'requireAdministrator',
    'version-string': { ProductName: 'NMonitor', FileDescription: 'NMonitor', InternalName: 'NMonitor', OriginalFilename: 'NMonitor.exe' }
  });
};
