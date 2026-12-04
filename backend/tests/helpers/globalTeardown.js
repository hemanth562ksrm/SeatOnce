const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');

module.exports = async function globalTeardown() {
  const pg = globalThis.__EMBEDDED_PG__;
  const dataDir = globalThis.__EMBEDDED_PG_DATA_DIR__;

  if (!pg) return;

  if (process.platform === 'win32' && dataDir) {
    const pgCtlPath = path.join(
      __dirname,
      '..',
      '..',
      'node_modules',
      '@embedded-postgres',
      'windows-x64',
      'native',
      'bin',
      'pg_ctl.exe'
    );
    try {
      execFileSync(pgCtlPath, ['-D', dataDir, 'stop', '-m', 'immediate'], {
        stdio: 'ignore',
        timeout: 10000,
      });
    } catch {
      if (pg.process) {
        try {
          pg.process.kill();
        } catch {
          // ignore
        }
      }
    }
    pg.process = undefined;
    fs.rmSync(dataDir, { recursive: true, force: true });
  } else {
    await pg.stop();
    if (dataDir) {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  }
};
