import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  decodeQuantizedMlp,
  forwardLeakyMlpScalar,
  type QuantizedMlpWeights,
} from '../../src/games/rlMlp';
import { spawnPython } from '../lib/trainRuntime';

interface SelfTestPayload {
  weights: QuantizedMlpWeights;
  inputs: number[][];
  outputs: number[];
}

async function main(): Promise<void> {
  const tmpFile = path.join(os.tmpdir(), `biscahub_torch_parity_${Date.now()}.json`);
  try {
    await spawnPython('scripts/train/train_mlp_torch.py', [
      '--mode=self-test',
      `--outJson=${tmpFile}`,
    ]);
    const payload = JSON.parse(fs.readFileSync(tmpFile, 'utf8')) as SelfTestPayload;
    const net = decodeQuantizedMlp(payload.weights);
    let maxDiff = 0;
    for (let i = 0; i < payload.inputs.length; i++) {
      const tsOut = forwardLeakyMlpScalar(net, payload.inputs[i]);
      const pyOut = payload.outputs[i];
      if (!Number.isFinite(tsOut) || !Number.isFinite(pyOut)) {
        throw new Error(`Non-finite parity output at idx=${i}: ts=${tsOut} py=${pyOut}`);
      }
      const diff = Math.abs(tsOut - pyOut);
      if (diff > maxDiff) maxDiff = diff;
    }
    if (maxDiff >= 1e-3) {
      throw new Error(`PyTorch <-> TS parity FAILED: maxDiff=${maxDiff} >= 1e-3`);
    }
    console.log(
      `[parity] OK PyTorch <-> TypeScript ResMLP parity verified (${payload.inputs.length} vectors, maxDiff=${maxDiff.toExponential(3)})`
    );
  } finally {
    try {
      fs.unlinkSync(tmpFile);
    } catch {
      // ignore
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
