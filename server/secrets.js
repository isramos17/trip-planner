import fs from 'node:fs'; import path from 'node:path';
// API keys live in their own file, outside the database, so they never end up in a backup or in the browser.
export class Secrets {
  constructor(dir) { this.f = path.join(dir, 'secrets.json'); try { this.v = JSON.parse(fs.readFileSync(this.f)); } catch { this.v = {}; } }
  get(k) { return process.env[`${k.toUpperCase()}_KEY`] || this.v[k] || ''; }
  set(k, v) { const t = String(v || '').trim(); if (t) this.v[k] = t; else delete this.v[k]; fs.writeFileSync(this.f, JSON.stringify(this.v), { mode: 0o600 }); }
}
