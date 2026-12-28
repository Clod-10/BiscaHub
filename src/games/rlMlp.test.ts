import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeQuantizedMlp,
  encodeQuantizedTensor,
  forwardLeakyMlpBatchSharedPrefix,
  forwardLeakyMlpScalar,
  type QuantizedMlpWeights,
} from './rlMlp';

function makeSeededArr(len: number, seed: number, scale: number): Float32Array {
  let s = seed >>> 0;
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    out[i] = ((((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1) * scale;
  }
  return out;
}

test('rlMlp preserves 2-layer legacy behavior and supports 3-layer residual LayerNorm MLP + shared-prefix parity', () => {
  // 1. Legacy 2-layer check
  const legacyWeights: QuantizedMlpWeights = {
    inputDim: 12,
    hidden1: 8,
    hidden2: 6,
    outputDim: 1,
    w1: encodeQuantizedTensor(makeSeededArr(12 * 8, 11, 0.3)),
    b1: encodeQuantizedTensor(makeSeededArr(8, 12, 0.1)),
    w2: encodeQuantizedTensor(makeSeededArr(8 * 6, 13, 0.3)),
    b2: encodeQuantizedTensor(makeSeededArr(6, 14, 0.1)),
    w3: encodeQuantizedTensor(makeSeededArr(6, 15, 0.3)),
    b3: encodeQuantizedTensor(makeSeededArr(1, 16, 0.1)),
  };
  const legacyNet = decodeQuantizedMlp(legacyWeights);
  const legacyPrefix = makeSeededArr(8, 17, 1.0);
  const legacySuffixes = makeSeededArr(4 * 4, 18, 1.0);
  const legacyBatchOut = new Float64Array(4);
  forwardLeakyMlpBatchSharedPrefix(legacyNet, legacyPrefix, 8, 4, legacySuffixes, 4, legacyBatchOut);
  for (let c = 0; c < 4; c++) {
    const full = new Float32Array(12);
    full.set(legacyPrefix, 0);
    full.set(legacySuffixes.subarray(c * 4, c * 4 + 4), 8);
    const scalar = forwardLeakyMlpScalar(legacyNet, full);
    assert.ok(Number.isFinite(scalar));
    assert.ok(
      Math.abs(legacyBatchOut[c] - scalar) < 1e-5,
      `legacy shared-prefix mismatch cand=${c}: batch=${legacyBatchOut[c]} scalar=${scalar}`
    );
  }

  // 2. 3-layer residual LayerNorm MLP check + quantization error bound
  const inputDim = 20;
  const h1 = 16;
  const h2 = 16;
  const h3 = 8;
  const rawW1 = makeSeededArr(inputDim * h1, 21, 0.25);
  const rawB1 = makeSeededArr(h1, 22, 0.05);
  const rawW2 = makeSeededArr(h1 * h2, 23, 0.25);
  const rawB2 = makeSeededArr(h2, 24, 0.05);
  const rawW3 = makeSeededArr(h2 * h3, 25, 0.25);
  const rawB3 = makeSeededArr(h3, 26, 0.05);
  const rawW4 = makeSeededArr(h3, 27, 0.25);
  const rawB4 = makeSeededArr(1, 28, 0.05);
  const rawLn1g = new Float32Array(h1).fill(1.05);
  const rawLn1b = makeSeededArr(h1, 29, 0.05);
  const rawLn2g = new Float32Array(h2).fill(0.95);
  const rawLn2b = makeSeededArr(h2, 30, 0.05);
  const rawLn3g = new Float32Array(h3).fill(1.0);
  const rawLn3b = makeSeededArr(h3, 31, 0.05);

  const resWeights: QuantizedMlpWeights = {
    inputDim,
    hidden1: h1,
    hidden2: h2,
    hidden3: h3,
    outputDim: 1,
    residual12: true,
    w1: encodeQuantizedTensor(rawW1),
    b1: encodeQuantizedTensor(rawB1),
    w2: encodeQuantizedTensor(rawW2),
    b2: encodeQuantizedTensor(rawB2),
    w3: encodeQuantizedTensor(rawW3),
    b3: encodeQuantizedTensor(rawB3),
    w4: encodeQuantizedTensor(rawW4),
    b4: encodeQuantizedTensor(rawB4),
    ln1g: encodeQuantizedTensor(rawLn1g),
    ln1b: encodeQuantizedTensor(rawLn1b),
    ln2g: encodeQuantizedTensor(rawLn2g),
    ln2b: encodeQuantizedTensor(rawLn2b),
    ln3g: encodeQuantizedTensor(rawLn3g),
    ln3b: encodeQuantizedTensor(rawLn3b),
  };

  const decRes = decodeQuantizedMlp(resWeights);
  const floatRes = {
    ...decRes,
    w1: rawW1,
    b1: rawB1,
    w2: rawW2,
    b2: rawB2,
    w3: rawW3,
    b3: rawB3,
    w4: rawW4,
    b4: rawB4,
    ln1g: rawLn1g,
    ln1b: rawLn1b,
    ln2g: rawLn2g,
    ln2b: rawLn2b,
    ln3g: rawLn3g,
    ln3b: rawLn3b,
    h1: new Float32Array(h1),
    h2: new Float32Array(h2),
    h3: new Float32Array(h3),
    pre1: new Float32Array(h1),
  };

  const prefixLen = 13;
  const suffixLen = 7;
  const count = 5;
  const prefix = makeSeededArr(prefixLen, 41, 1.0);
  const suffixes = makeSeededArr(count * suffixLen, 42, 1.0);
  const batchOut = new Float64Array(count);
  forwardLeakyMlpBatchSharedPrefix(decRes, prefix, prefixLen, suffixLen, suffixes, count, batchOut);

  for (let c = 0; c < count; c++) {
    const full = new Float32Array(inputDim);
    full.set(prefix, 0);
    full.set(suffixes.subarray(c * suffixLen, c * suffixLen + suffixLen), prefixLen);
    const qScalar = forwardLeakyMlpScalar(decRes, full);
    const fScalar = forwardLeakyMlpScalar(floatRes, full);
    assert.ok(Number.isFinite(qScalar));
    assert.ok(
      Math.abs(batchOut[c] - qScalar) < 1e-5,
      `resMLP shared-prefix mismatch cand=${c}: batch=${batchOut[c]} scalar=${qScalar}`
    );
    assert.ok(
      Math.abs(qScalar - fScalar) < 1e-3,
      `resMLP quantization error too large cand=${c}: q=${qScalar} f=${fScalar}`
    );
  }
});
