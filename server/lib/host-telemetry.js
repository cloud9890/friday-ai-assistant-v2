/* ==========================================================================
   F.R.I.D.A.Y. // SERVER LIB — REAL HOST TELEMETRY
   Computes genuine OS-level CPU %, RAM %, Disk %, and uptime with zero
   simulated or fallback fake numbers. Uses a sliding CPU delta sample so
   live HUD polling gets accurate instantaneous CPU usage without blocking.
   ========================================================================== */

import fs from 'fs';
import os from 'os';
import { homeDir } from './paths.js';

let prevSample = null;

function takeCpuTotals() {
  const cpus = os.cpus();
  if (!Array.isArray(cpus) || cpus.length === 0) return null;
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    for (const v of Object.values(cpu.times)) total += v;
    idle += cpu.times.idle;
  }
  return { idle, total, cores: cpus.length, model: cpus[0]?.model || null };
}

function sampleCpuPercent() {
  const now = takeCpuTotals();
  if (!now) return { percent: null, cores: null, model: null };
  let percent = null;
  if (prevSample) {
    const dTotal = now.total - prevSample.total;
    const dIdle = now.idle - prevSample.idle;
    if (dTotal > 0) {
      percent = Math.max(0, Math.min(100, Math.round((1 - dIdle / dTotal) * 100)));
    }
  }
  prevSample = now;
  return { percent, cores: now.cores, model: now.model };
}

function sampleDisk() {
  try {
    if (typeof fs.statfsSync !== 'function') return null;
    const st = fs.statfsSync(homeDir);
    const total = Number(st.blocks) * Number(st.bsize);
    const free = Number(st.bavail) * Number(st.bsize);
    if (!Number.isFinite(total) || total <= 0) return null;
    const used = Math.max(0, total - free);
    return {
      totalGB: +(total / (1024 ** 3)).toFixed(1),
      freeGB: +(free / (1024 ** 3)).toFixed(1),
      usedGB: +(used / (1024 ** 3)).toFixed(1),
      percent: Math.round((used / total) * 100)
    };
  } catch {
    return null;
  }
}

export function getHostTelemetry() {
  const cpu = sampleCpuPercent();
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = Math.max(0, totalMem - freeMem);
  const memPercent = totalMem > 0 ? Math.round((usedMem / totalMem) * 100) : null;

  return {
    ts: new Date().toISOString(),
    hostname: os.hostname(),
    platform: process.platform,
    arch: process.arch,
    uptimeSec: Math.floor(os.uptime()),
    cpu: {
      percent: cpu.percent,
      cores: cpu.cores,
      model: cpu.model,
      loadAvg1m: process.platform === 'win32' ? null : +(os.loadavg()[0] || 0).toFixed(2)
    },
    memory: {
      totalGB: +(totalMem / (1024 ** 3)).toFixed(1),
      usedGB: +(usedMem / (1024 ** 3)).toFixed(1),
      freeGB: +(freeMem / (1024 ** 3)).toFixed(1),
      percent: memPercent
    },
    disk: sampleDisk()
  };
}

// Take initial baseline sample on module import so the first HTTP request already has a delta.
sampleCpuTotalsInit();
function sampleCpuTotalsInit() {
  prevSample = takeCpuTotals();
}
