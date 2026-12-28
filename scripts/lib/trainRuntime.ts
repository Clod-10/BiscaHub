import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  decodeQuantizedMlp,
  encodeQuantizedTensor,
  forwardLeakyMlpScalar,
  type DecodedMlp,
  type QuantizedMlpWeights,
} from '../../src/games/rlMlp';

export interface FloatMlp {
  inputDim: number;
  hidden1: number;
  hidden2: number;
  outputDim: number;
  w1: Float32Array;
  b1: Float32Array;
  w2: Float32Array;
  b2: Float32Array;
  w3: Float32Array;
  b3: Float32Array;
}

export interface SerializedFloatMlp {
  inputDim: number;
  hidden1: number;
  hidden2: number;
  outputDim: number;
  w1: number[];
  b1: number[];
  w2: number[];
  b2: number[];
  w3: number[];
  b3: number[];
}

export interface DecisionGroup {
  m: number;
  features: Float32Array;
  targets: Float32Array;
}

export interface TrainState {
  version: 2;
  game: 'tressette' | 'bisca';
  hidden1: number;
  hidden2: number;
  completedGen: number;
  partial?: { gen: number; playDone: boolean };
}

export function parseArgs(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const a of argv) {
    if (!a.startsWith('--')) continue;
    const eq = a.indexOf('=');
    if (eq >= 0) {
      out[a.slice(2, eq)] = a.slice(eq + 1);
    } else {
      out[a.slice(2)] = 'true';
    }
  }
  return out;
}

export function defaultWorkers(): number {
  return Math.max(1, os.cpus().length - 1);
}

export function spawnTsxWorker(scriptRelPath: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const tsxCli = path.resolve('node_modules/tsx/dist/cli.mjs');
    const scriptPath = path.resolve(scriptRelPath);
    const child = spawn(process.execPath, [tsxCli, scriptPath, ...args], {
      stdio: 'inherit',
    });
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Worker ${scriptRelPath} exited with code ${code}`));
    });
    child.on('error', reject);
  });
}

export async function runPool<T>(
  tasks: (() => Promise<T>)[],
  concurrency: number
): Promise<T[]> {
  const limit = Math.max(1, Math.min(concurrency, tasks.length || 1));
  const results = new Array<T>(tasks.length);
  let nextIdx = 0;

  async function worker(): Promise<void> {
    while (true) {
      const idx = nextIdx++;
      if (idx >= tasks.length) return;
      results[idx] = await tasks[idx]();
    }
  }

  const runners: Promise<void>[] = [];
  for (let i = 0; i < limit; i++) {
    runners.push(worker());
  }
  await Promise.all(runners);
  return results;
}

export function atomicWriteFile(filePath: string, data: string | Uint8Array): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, data);
  fs.renameSync(tmpPath, filePath);
}

export function saveJsonAtomic(filePath: string, obj: unknown): void {
  atomicWriteFile(filePath, JSON.stringify(obj));
}

export function loadJson<T>(filePath: string): T | null {
  if (!fs.existsSync(filePath)) return null;
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
}

export function isShardValid(filePath: string): boolean {
  try {
    return fs.statSync(filePath).size > 4;
  } catch {
    return false;
  }
}

export function writeGroupsBinary(
  filePath: string,
  dim: number,
  groups: readonly DecisionGroup[]
): void {
  let totalInts = 1;
  let totalFloats = 0;
  for (const g of groups) {
    totalInts += 1;
    totalFloats += g.m * dim + g.m;
  }
  const buf = Buffer.allocUnsafe(totalInts * 4 + totalFloats * 4);
  let off = 0;
  buf.writeInt32LE(groups.length, off);
  off += 4;
  for (const g of groups) {
    buf.writeInt32LE(g.m, off);
    off += 4;
    const fBytes = new Uint8Array(g.features.buffer, g.features.byteOffset, g.features.byteLength);
    buf.set(fBytes, off);
    off += fBytes.byteLength;
    const tBytes = new Uint8Array(g.targets.buffer, g.targets.byteOffset, g.targets.byteLength);
    buf.set(tBytes, off);
    off += tBytes.byteLength;
  }
  atomicWriteFile(filePath, buf);
}

export function readGroupsBinaryFast(filePath: string, dim: number): DecisionGroup[] {
  const buf = fs.readFileSync(filePath);
  const ab = buf.buffer;
  const base = buf.byteOffset;
  let off = 0;
  const count = buf.readInt32LE(off);
  off += 4;
  const groups: DecisionGroup[] = new Array(count);
  for (let i = 0; i < count; i++) {
    const m = buf.readInt32LE(off);
    off += 4;
    const featCount = m * dim;
    const featBytes = featCount * 4;
    const features = new Float32Array(ab.slice(base + off, base + off + featBytes));
    off += featBytes;
    const targetBytes = m * 4;
    const targets = new Float32Array(ab.slice(base + off, base + off + targetBytes));
    off += targetBytes;
    groups[i] = { m, features, targets };
  }
  return groups;
}

export function toDecodedMlp(m: FloatMlp): DecodedMlp {
  return {
    ...m,
    h1: new Float32Array(m.hidden1),
    h2: new Float32Array(m.hidden2),
  };
}

export function serializeFloatMlp(mlp: FloatMlp): SerializedFloatMlp {
  return {
    inputDim: mlp.inputDim,
    hidden1: mlp.hidden1,
    hidden2: mlp.hidden2,
    outputDim: mlp.outputDim,
    w1: Array.from(mlp.w1),
    b1: Array.from(mlp.b1),
    w2: Array.from(mlp.w2),
    b2: Array.from(mlp.b2),
    w3: Array.from(mlp.w3),
    b3: Array.from(mlp.b3),
  };
}

export function deserializeFloatMlp(raw: SerializedFloatMlp): FloatMlp {
  return {
    inputDim: raw.inputDim,
    hidden1: raw.hidden1,
    hidden2: raw.hidden2,
    outputDim: raw.outputDim,
    w1: Float32Array.from(raw.w1),
    b1: Float32Array.from(raw.b1),
    w2: Float32Array.from(raw.w2),
    b2: Float32Array.from(raw.b2),
    w3: Float32Array.from(raw.w3),
    b3: Float32Array.from(raw.b3),
  };
}

export function saveFloatMlpJson(filePath: string, mlp: FloatMlp): void {
  saveJsonAtomic(filePath, serializeFloatMlp(mlp));
}

export function loadFloatMlpJson(filePath: string | undefined): FloatMlp | null {
  if (!filePath || !fs.existsSync(filePath)) return null;
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as SerializedFloatMlp;
  return deserializeFloatMlp(raw);
}

export function quantizeMlp(mlp: FloatMlp): QuantizedMlpWeights {
  const quantized: QuantizedMlpWeights = {
    inputDim: mlp.inputDim,
    hidden1: mlp.hidden1,
    hidden2: mlp.hidden2,
    outputDim: mlp.outputDim,
    w1: encodeQuantizedTensor(mlp.w1),
    b1: encodeQuantizedTensor(mlp.b1),
    w2: encodeQuantizedTensor(mlp.w2),
    b2: encodeQuantizedTensor(mlp.b2),
    w3: encodeQuantizedTensor(mlp.w3),
    b3: encodeQuantizedTensor(mlp.b3),
  };
  const dec = decodeQuantizedMlp(quantized);
  const testOut = forwardLeakyMlpScalar(dec, new Float32Array(mlp.inputDim).fill(0.25));
  if (!Number.isFinite(testOut)) {
    throw new Error('Quantized MLP produced non-finite output!');
  }
  return quantized;
}

export function assertMlpFinite(mlp: FloatMlp, label: string): void {
  const arrays = [mlp.w1, mlp.b1, mlp.w2, mlp.b2, mlp.w3, mlp.b3];
  for (const arr of arrays) {
    for (let i = 0; i < arr.length; i++) {
      if (!Number.isFinite(arr[i])) {
        throw new Error(`Non-finite weight detected in ${label} at index ${i}`);
      }
    }
  }
}

export function loadTrainState(dir: string): TrainState | null {
  return loadJson<TrainState>(path.join(dir, 'state.json'));
}

export function saveTrainState(dir: string, state: TrainState): void {
  saveJsonAtomic(path.join(dir, 'state.json'), state);
}

export function sampleReplayGroups(
  groups: DecisionGroup[],
  fraction: number,
  seed: number
): DecisionGroup[] {
  if (fraction <= 0 || groups.length === 0) return [];
  const keep = Math.floor(groups.length * fraction);
  if (keep <= 0) return [];
  let s = seed >>> 0;
  const rng = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out: DecisionGroup[] = [];
  for (let i = 0; i < groups.length; i++) {
    const remaining = groups.length - i;
    const needed = keep - out.length;
    if (needed <= 0) break;
    if (rng() * remaining < needed) {
      out.push(groups[i]);
    }
  }
  return out;
}

export function floatMlpFromQuantized(q: QuantizedMlpWeights): FloatMlp {
  const dec = decodeQuantizedMlp(q);
  return {
    inputDim: dec.inputDim,
    hidden1: dec.hidden1,
    hidden2: dec.hidden2,
    outputDim: dec.outputDim,
    w1: new Float32Array(dec.w1),
    b1: new Float32Array(dec.b1),
    w2: new Float32Array(dec.w2),
    b2: new Float32Array(dec.b2),
    w3: new Float32Array(dec.w3),
    b3: new Float32Array(dec.b3),
  };
}

export function spawnPython(scriptRelPath: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const pyBin =
      process.env.MAESTRO_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
    const scriptPath = path.resolve(scriptRelPath);
    const child = spawn(pyBin, [scriptPath, ...args], {
      stdio: 'inherit',
    });
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Python ${scriptRelPath} exited with code ${code}`));
    });
    child.on('error', reject);
  });
}

export function writeScalarSamplesBinary(
  filePath: string,
  dim: number,
  features: Float32Array,
  targets: Float32Array,
  count: number
): void {
  const featBytesLen = count * dim * 4;
  const targBytesLen = count * 4;
  const buf = Buffer.allocUnsafe(4 + featBytesLen + targBytesLen);
  buf.writeInt32LE(count, 0);
  if (count > 0) {
    const fBytes = new Uint8Array(features.buffer, features.byteOffset, featBytesLen);
    buf.set(fBytes, 4);
    const tBytes = new Uint8Array(targets.buffer, targets.byteOffset, targBytesLen);
    buf.set(tBytes, 4 + featBytesLen);
  }
  atomicWriteFile(filePath, buf);
}

export function readScalarSamplesBinary(
  filePath: string,
  dim: number
): { count: number; features: Float32Array; targets: Float32Array } {
  const buf = fs.readFileSync(filePath);
  const ab = buf.buffer;
  const base = buf.byteOffset;
  const count = buf.readInt32LE(0);
  const featBytes = count * dim * 4;
  const targBytes = count * 4;
  const features = new Float32Array(ab.slice(base + 4, base + 4 + featBytes));
  const targets = new Float32Array(ab.slice(base + 4 + featBytes, base + 4 + featBytes + targBytes));
  return { count, features, targets };
}

export function createSmokeQuantizedResMlp(
  inputDim: number,
  hidden1: number,
  hidden2: number,
  hidden3: number,
  seed: number = 1337
): QuantizedMlpWeights {
  let s = seed >>> 0;
  const rand = (scale: number) => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1) * scale;
  };
  const make = (len: number, scale: number) => {
    const arr = new Float32Array(len);
    for (let i = 0; i < len; i++) arr[i] = rand(scale);
    return encodeQuantizedTensor(arr);
  };
  const ones = (len: number) => encodeQuantizedTensor(new Float32Array(len).fill(1.0));
  const zeros = (len: number) => encodeQuantizedTensor(new Float32Array(len).fill(0.0));
  const hasH3 = hidden3 > 0;
  const out: QuantizedMlpWeights = {
    inputDim,
    hidden1,
    hidden2,
    outputDim: 1,
    residual12: hidden1 === hidden2,
    w1: make(hidden1 * inputDim, Math.sqrt(1 / Math.max(1, inputDim)) * 0.5),
    b1: zeros(hidden1),
    w2: make(hidden2 * hidden1, Math.sqrt(1 / Math.max(1, hidden1)) * 0.5),
    b2: zeros(hidden2),
    w3: make(hasH3 ? hidden3 * hidden2 : hidden2, Math.sqrt(1 / Math.max(1, hidden2)) * 0.5),
    b3: zeros(hasH3 ? hidden3 : 1),
    ln1g: ones(hidden1),
    ln1b: zeros(hidden1),
    ln2g: ones(hidden2),
    ln2b: zeros(hidden2),
  };
  if (hasH3) {
    out.hidden3 = hidden3;
    out.w4 = make(hidden3, Math.sqrt(1 / Math.max(1, hidden3)) * 0.5);
    out.b4 = zeros(1);
    out.ln3g = ones(hidden3);
    out.ln3b = zeros(hidden3);
  }
  return out;
}

export function averageFloatMlps(mlps: readonly FloatMlp[]): FloatMlp {
  if (mlps.length === 0) {
    throw new Error('averageFloatMlps requires at least one MLP');
  }
  const ref = mlps[0];
  for (let m = 1; m < mlps.length; m++) {
    const cur = mlps[m];
    if (
      cur.inputDim !== ref.inputDim ||
      cur.hidden1 !== ref.hidden1 ||
      cur.hidden2 !== ref.hidden2 ||
      cur.outputDim !== ref.outputDim
    ) {
      throw new Error('averageFloatMlps: mismatched MLP architecture dimensions');
    }
  }
  const inv = 1 / mlps.length;
  const avgArr = (pick: (x: FloatMlp) => Float32Array): Float32Array => {
    const len = pick(ref).length;
    const out = new Float32Array(len);
    for (let m = 0; m < mlps.length; m++) {
      const src = pick(mlps[m]);
      for (let i = 0; i < len; i++) {
        out[i] += src[i];
      }
    }
    for (let i = 0; i < len; i++) out[i] *= inv;
    return out;
  };
  return {
    inputDim: ref.inputDim,
    hidden1: ref.hidden1,
    hidden2: ref.hidden2,
    outputDim: ref.outputDim,
    w1: avgArr((x) => x.w1),
    b1: avgArr((x) => x.b1),
    w2: avgArr((x) => x.w2),
    b2: avgArr((x) => x.b2),
    w3: avgArr((x) => x.w3),
    b3: avgArr((x) => x.b3),
  };
}
