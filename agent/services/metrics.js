import os from 'os';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { readFileSync } from 'fs';

const execFileAsync = promisify(execFile);

// Previous /proc/stat readings for CPU delta: { [key]: { idle, total } }
const prevCpu = {};

function parseProcStat(line) {
  const parts = line.trim().split(/\s+/).slice(1).map(Number);
  const idle = parts[3] + (parts[4] || 0);
  const total = parts.reduce((a, b) => a + b, 0);
  return { idle, total };
}

function cpuPercent(key, idle, total) {
  const prev = prevCpu[key];
  prevCpu[key] = { idle, total };
  if (!prev) return null;
  const dIdle = idle - prev.idle;
  const dTotal = total - prev.total;
  if (dTotal === 0) return 0;
  return Math.round((1 - dIdle / dTotal) * 100);
}

const NVIDIA_SMI_ARGS = ['--query-gpu=utilization.gpu,memory.used,memory.total', '--format=csv,noheader,nounits'];
// How long to stop asking once nvidia-smi is found missing. A driver install
// can add it while the agent runs, so it is re-probed now and then rather
// than never; at this period that is six calls an hour.
export const GPU_REPROBE_MS = 10 * 60 * 1000;

function runNvidiaSmi() {
  return execFileAsync('nvidia-smi', NVIDIA_SMI_ARGS, { encoding: 'utf-8', timeout: 3000 });
}

/**
 * GPU reader for the 5 s metrics push. Most machines (every Mac, most
 * laptops) have no nvidia-smi, and calling it anyway cost a shell and a
 * failed lookup every tick. When the binary is missing (ENOENT, or EACCES
 * for one that cannot be run) it is not called again for GPU_REPROBE_MS.
 * The same applies when it exits non-zero before it has ever worked: that is
 * nvidia-smi installed without a usable driver ("couldn't communicate with
 * the NVIDIA driver"), which does not fix itself between ticks. Once it has
 * produced a reading, any failure is retried on the next tick, as before, and
 * so is a timeout at any point.
 */
export function createGpuReader({ run = runNvidiaSmi, now = Date.now } = {}) {
  let skipUntil = 0;
  let hasWorked = false;
  return async function readGpu() {
    if (now() < skipUntil) return null;
    try {
      const { stdout } = await run();
      const out = stdout.trim();
      hasWorked = true;
      if (!out) return null;
      // Take first GPU line
      const parts = out.split('\n')[0].split(',').map(s => s.trim());
      return {
        utilization: parseInt(parts[0], 10),
        memUsed: parseInt(parts[1], 10) * 1024 * 1024, // MiB -> bytes
        memTotal: parseInt(parts[2], 10) * 1024 * 1024
      };
    } catch (err) {
      const missing = err && (err.code === 'ENOENT' || err.code === 'EACCES');
      const brokenFromStart = !hasWorked && err && typeof err.code === 'number' && !err.killed;
      if (missing || brokenFromStart) {
        skipUntil = now() + GPU_REPROBE_MS;
      }
      return null;
    }
  };
}

const getLocalGpu = createGpuReader();

/**
 * Get local system metrics (CPU, RAM, GPU).
 * Agent version: local only, no SSH remote metrics.
 */
export async function getLocalMetrics() {
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = totalMem - freeMem;

  let cpu = null;
  try {
    const stat = readFileSync('/proc/stat', 'utf-8');
    const firstLine = stat.split('\n')[0];
    const { idle, total } = parseProcStat(firstLine);
    cpu = cpuPercent('local', idle, total);
  } catch {
    const load = os.loadavg()[0];
    const cpuCount = os.cpus().length;
    cpu = Math.round((load / cpuCount) * 100);
  }

  if (cpu === null) {
    const load = os.loadavg()[0];
    const cpuCount = os.cpus().length;
    cpu = Math.round((load / cpuCount) * 100);
  }

  const gpu = await getLocalGpu();

  return {
    ram: { total: totalMem, used: usedMem, available: freeMem },
    cpu,
    gpu
  };
}

export const metricsService = {
  /**
   * Get metrics for this local machine only.
   * In the agent model, each machine has its own agent, so no SSH remote metrics needed.
   */
  async getMetrics() {
    return getLocalMetrics();
  }
};
