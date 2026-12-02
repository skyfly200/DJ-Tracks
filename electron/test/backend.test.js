// Run with: npm test   (needs Python 3 on PATH; uses port 8765)
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Backend, findPython, isLibraryDir, ping, pythonCandidates } = require('../backend');

const REPO = path.resolve(__dirname, '..', '..');

test('repo root is a library folder', () => {
  assert.ok(isLibraryDir(REPO));
  assert.ok(!isLibraryDir(os.tmpdir()));
  assert.ok(!isLibraryDir(undefined));
});

test('explicit interpreters come before PATH lookups', () => {
  const list = pythonCandidates({ libraryDir: REPO, pythonPath: '/saved/python', env: { DJ_TRACKS_PYTHON: '/env/python' } });
  assert.deepStrictEqual(list.slice(0, 2).map((c) => c.cmd), ['/env/python', '/saved/python']);
});

test('a library venv is preferred over the system Python', () => {
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'djt-'));
  const exe = process.platform === 'win32' ? path.join(lib, '.venv', 'Scripts', 'python.exe') : path.join(lib, '.venv', 'bin', 'python');
  fs.mkdirSync(path.dirname(exe), { recursive: true });
  fs.writeFileSync(exe, '');
  assert.strictEqual(pythonCandidates({ libraryDir: lib, env: {} })[0].cmd, exe);
});

test('finds a Python 3 on this machine', () => {
  const py = findPython({ libraryDir: REPO, env: {} });
  assert.ok(py, 'no python found');
  assert.match(py.version, /^Python 3\./);
});

test('starts the real dashboard server, then stops it', async () => {
  assert.strictEqual(await ping(), false, 'port 8765 is already in use');
  const b = new Backend({ libraryDir: REPO });
  const r = await b.start();
  assert.strictEqual(r.reused, false);
  assert.ok(await ping());
  // a second shell reuses the running server instead of starting another
  const again = await new Backend({ libraryDir: REPO }).start();
  assert.strictEqual(again.reused, true);
  b.stop();
  for (let i = 0; i < 20 && await ping(); i++) await new Promise((res) => setTimeout(res, 200));
  assert.strictEqual(await ping(), false);
});

test('reports the error when the server crashes on start', async () => {
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'djt-'));
  fs.mkdirSync(path.join(lib, 'code', 'app'), { recursive: true });
  fs.writeFileSync(path.join(lib, 'code', 'app', 'dashboard_server.py'), 'raise SystemExit("boom: missing package")\n');
  const b = new Backend({ libraryDir: lib });
  await assert.rejects(b.start(), (e) => e.code === 'EXITED' && /boom: missing package/.test(e.message));
});

test('output arriving after the backend exits is logged, not written to a closed log', async () => {
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'djt-'));
  fs.mkdirSync(path.join(lib, 'code', 'app'), { recursive: true });
  // a server that exits at once while a job it started still holds its output pipe
  fs.writeFileSync(path.join(lib, 'code', 'app', 'dashboard_server.py'), [
    'import subprocess, sys',
    'job = "import time\\nfor i in range(30):\\n    print(\'late output\', i, flush=True)\\n    time.sleep(0.05)"',
    'subprocess.Popen([sys.executable, "-c", job], stdout=sys.stdout, stderr=sys.stderr)',
    'raise SystemExit(3)',
    '',
  ].join('\n'));
  const logFile = path.join(lib, 'backend.log');
  const b = new Backend({ libraryDir: lib, logFile });
  await assert.rejects(b.start(), (e) => e.code === 'EXITED');
  await new Promise((res) => setTimeout(res, 3000));
  const log = fs.readFileSync(logFile, 'utf8');
  assert.match(log, /backend exited unexpectedly \(code 3, signal null\)/);
  assert.match(log, /late output 29/);
});
