// Finds a Python interpreter, starts code/app/dashboard_server.py from the
// DJ Library folder (the repo root, which holds code/ and DJ Tracks/),
// waits for it to answer, and stops it (and the jobs it started) on quit.
// Kept free of Electron imports so it can be tested with plain Node.
'use strict';

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const HOST = '127.0.0.1';
const PORT = 8765; // fixed in dashboard_server.py
// Relative to the DJ Library folder. The server finds the music itself, in
// '<DJ Library>/DJ Tracks'.
const SERVER_SCRIPT = path.join('code', 'app', 'dashboard_server.py');
const IS_WIN = process.platform === 'win32';

function baseUrl() {
  return `http://${HOST}:${PORT}`;
}

function isLibraryDir(dir) {
  return !!dir && fs.existsSync(path.join(dir, SERVER_SCRIPT));
}

// Candidate interpreters, most specific first. Each is { cmd, args } so that
// the Windows launcher can be used as `py -3`.
function pythonCandidates({ libraryDir, pythonPath, env = process.env }) {
  const list = [];
  if (env.DJ_TRACKS_PYTHON) list.push({ cmd: env.DJ_TRACKS_PYTHON, args: [] });
  if (pythonPath) list.push({ cmd: pythonPath, args: [] });
  for (const venv of ['.venv', 'venv', 'env']) {
    const exe = IS_WIN
      ? path.join(libraryDir, venv, 'Scripts', 'python.exe')
      : path.join(libraryDir, venv, 'bin', 'python');
    if (fs.existsSync(exe)) list.push({ cmd: exe, args: [] });
  }
  if (IS_WIN) {
    list.push({ cmd: 'py', args: ['-3'] }, { cmd: 'python', args: [] });
  } else {
    list.push({ cmd: 'python3', args: [] }, { cmd: 'python', args: [] });
  }
  return list;
}

function probePython(candidate) {
  try {
    const r = spawnSync(candidate.cmd, [...candidate.args, '--version'], {
      encoding: 'utf8', timeout: 10000, windowsHide: true,
    });
    if (r.status !== 0) return null;
    const out = `${r.stdout || ''}${r.stderr || ''}`.trim();
    const m = out.match(/Python (\d+)\.(\d+)/);
    if (!m || Number(m[1]) < 3) return null;
    return out;
  } catch {
    return null;
  }
}

function findPython(opts) {
  for (const c of pythonCandidates(opts)) {
    const version = probePython(c);
    if (version) return { ...c, version };
  }
  return null;
}

// Resolves true when something on the port answers like dashboard_server.py.
function ping(timeoutMs = 1500) {
  return new Promise((resolve) => {
    const req = http.get(`${baseUrl()}/api/jobs`, { timeout: timeoutMs }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { body += d; });
      res.on('end', () => {
        try { resolve(res.statusCode === 200 && Array.isArray(JSON.parse(body).jobs)); } catch { resolve(false); }
      });
    });
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Backend {
  constructor({ libraryDir, pythonPath, logFile }) {
    this.libraryDir = libraryDir;
    this.pythonPath = pythonPath;
    this.logFile = logFile;
    this.proc = null;
    this.owned = false;
    this.python = null;
    this.tail = [];
  }

  // Returns { reused: true } when a server is already running on the port
  // (for example one started by hand), otherwise starts our own.
  async start({ timeoutMs = 30000 } = {}) {
    if (await ping()) return { reused: true };
    if (!isLibraryDir(this.libraryDir)) {
      throw new Error(`${SERVER_SCRIPT} was not found in ${this.libraryDir}`);
    }
    this.python = findPython({ libraryDir: this.libraryDir, pythonPath: this.pythonPath });
    if (!this.python) {
      const err = new Error('No Python 3 interpreter was found.');
      err.code = 'NO_PYTHON';
      throw err;
    }

    const log = this.logFile ? fs.createWriteStream(this.logFile, { flags: 'a' }) : null;
    // A failing log file must never take down the app.
    if (log) log.on('error', (e) => console.error(`backend log: ${e.message}`));
    const write = (data) => { if (log && !log.writableEnded) log.write(data); };
    write(`\n--- ${new Date().toISOString()} starting with ${this.python.cmd} (${this.python.version})\n`);

    const proc = spawn(this.python.cmd, [...this.python.args, '-u', '-X', 'utf8', SERVER_SCRIPT], {
      cwd: this.libraryDir,
      env: { ...process.env, PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8' },
      windowsHide: true,
      // Own process group on macOS/Linux so stop() can take the jobs down too.
      detached: !IS_WIN,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.proc = proc;
    this.owned = true;
    const onData = (d) => {
      write(d);
      this.tail.push(...d.toString().split(/\r?\n/).filter(Boolean));
      if (this.tail.length > 40) this.tail.splice(0, this.tail.length - 40);
    };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    let exited = null;
    proc.on('exit', (code, signal) => {
      exited = { code, signal };
      const how = this.proc === proc ? 'exited unexpectedly' : 'stopped by the app'; // stop() clears this.proc first
      const line = `--- ${new Date().toISOString()} backend ${how} (code ${code}, signal ${signal})`;
      write(`${line}\n`);
      if (this.proc === proc) console.error(line);
    });
    proc.on('error', (e) => {
      exited = { error: e };
      write(`--- ${new Date().toISOString()} backend process error: ${e.message}\n`);
      console.error(`backend process error: ${e.message}`);
    });
    // 'exit' can fire while output is still in the pipes (jobs the server
    // started share them), so the log is closed only once the pipes are.
    proc.on('close', () => { if (log) log.end(); });

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (exited) {
        const err = new Error(`The backend stopped while starting.\n\n${this.tail.slice(-15).join('\n')}`);
        err.code = 'EXITED';
        throw err;
      }
      if (await ping()) return { reused: false, python: this.python };
      await sleep(300);
    }
    this.stop();
    throw new Error(`The backend did not answer on ${baseUrl()} within ${Math.round(timeoutMs / 1000)}s.`);
  }

  // Stops the server and every job it spawned (analysis, stem separation).
  stop() {
    const proc = this.proc;
    this.proc = null;
    if (!proc || !this.owned || proc.exitCode !== null) return;
    try {
      if (IS_WIN) {
        spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true });
      } else {
        process.kill(-proc.pid, 'SIGTERM');
      }
    } catch {
      try { proc.kill(); } catch { /* already gone */ }
    }
  }
}

module.exports = { Backend, baseUrl, findPython, isLibraryDir, ping, pythonCandidates, PORT };
