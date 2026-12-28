export interface QuantizedTensor {
  scale: number;
  data: string;
}

export interface QuantizedMlpWeights {
  inputDim: number;
  hidden1: number;
  hidden2: number;
  hidden3?: number;
  outputDim: number;
  w1: QuantizedTensor;
  b1: QuantizedTensor;
  w2: QuantizedTensor;
  b2: QuantizedTensor;
  w3: QuantizedTensor;
  b3: QuantizedTensor;
  w4?: QuantizedTensor;
  b4?: QuantizedTensor;
  ln1g?: QuantizedTensor;
  ln1b?: QuantizedTensor;
  ln2g?: QuantizedTensor;
  ln2b?: QuantizedTensor;
  ln3g?: QuantizedTensor;
  ln3b?: QuantizedTensor;
  residual12?: boolean;
}

export interface DecodedMlp {
  inputDim: number;
  hidden1: number;
  hidden2: number;
  hidden3?: number;
  outputDim: number;
  w1: Float32Array;
  b1: Float32Array;
  w2: Float32Array;
  b2: Float32Array;
  w3: Float32Array;
  b3: Float32Array;
  w4?: Float32Array;
  b4?: Float32Array;
  ln1g?: Float32Array;
  ln1b?: Float32Array;
  ln2g?: Float32Array;
  ln2b?: Float32Array;
  ln3g?: Float32Array;
  ln3b?: Float32Array;
  residual12?: boolean;
  h1: Float32Array;
  h2: Float32Array;
  h3?: Float32Array;
  pre1?: Float32Array;
}

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LOOKUP = (() => {
  const table = new Int16Array(256).fill(-1);
  for (let i = 0; i < B64_ALPHABET.length; i++) {
    table[B64_ALPHABET.charCodeAt(i)] = i;
  }
  return table;
})();

export function encodeQuantizedTensor(values: ArrayLike<number>): QuantizedTensor {
  let maxAbs = 0;
  for (let i = 0; i < values.length; i++) {
    const a = Math.abs(values[i]);
    if (a > maxAbs) maxAbs = a;
  }
  const scale = maxAbs > 1e-12 ? maxAbs / 32767 : 1;
  const invScale = 1 / scale;
  const bytes = new Uint8Array(values.length * 2);
  for (let i = 0; i < values.length; i++) {
    let q = Math.round(values[i] * invScale);
    if (q > 32767) q = 32767;
    else if (q < -32767) q = -32767;
    const u = q & 0xffff;
    bytes[i * 2] = u & 0xff;
    bytes[i * 2 + 1] = (u >>> 8) & 0xff;
  }

  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    const triplet = (b0 << 16) | (b1 << 8) | b2;
    chunks.push(
      B64_ALPHABET[(triplet >>> 18) & 63],
      B64_ALPHABET[(triplet >>> 12) & 63],
      has1 ? B64_ALPHABET[(triplet >>> 6) & 63] : '=',
      has2 ? B64_ALPHABET[triplet & 63] : '='
    );
  }
  return { scale: Number(scale.toExponential(6)), data: chunks.join('') };
}

export function decodeQuantizedTensor(tensor: QuantizedTensor, expectedLen: number): Float32Array {
  const str = tensor.data;
  const byteLen = expectedLen * 2;
  const bytes = new Uint8Array(byteLen);
  let outByte = 0;
  for (let i = 0; i < str.length && outByte < byteLen; i += 4) {
    const c0 = B64_LOOKUP[str.charCodeAt(i)];
    const c1 = B64_LOOKUP[str.charCodeAt(i + 1)];
    const ch2 = str.charCodeAt(i + 2);
    const ch3 = str.charCodeAt(i + 3);
    const c2 = ch2 === 61 ? 0 : B64_LOOKUP[ch2];
    const c3 = ch3 === 61 ? 0 : B64_LOOKUP[ch3];
    const triplet = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (outByte < byteLen) bytes[outByte++] = (triplet >>> 16) & 0xff;
    if (ch2 !== 61 && outByte < byteLen) bytes[outByte++] = (triplet >>> 8) & 0xff;
    if (ch3 !== 61 && outByte < byteLen) bytes[outByte++] = triplet & 0xff;
  }

  const out = new Float32Array(expectedLen);
  const scale = tensor.scale;
  for (let i = 0; i < expectedLen; i++) {
    const u = bytes[i * 2] | (bytes[i * 2 + 1] << 8);
    const s = u >= 0x8000 ? u - 0x10000 : u;
    out[i] = s * scale;
  }
  return out;
}

export function decodeQuantizedMlp(weights: QuantizedMlpWeights): DecodedMlp {
  const { inputDim, hidden1, hidden2, hidden3, outputDim } = weights;
  const hasLayer3 = Boolean(hidden3 && weights.w4 && weights.b4);
  const decoded: DecodedMlp = {
    inputDim,
    hidden1,
    hidden2,
    outputDim,
    w1: decodeQuantizedTensor(weights.w1, hidden1 * inputDim),
    b1: decodeQuantizedTensor(weights.b1, hidden1),
    w2: decodeQuantizedTensor(weights.w2, hidden2 * hidden1),
    b2: decodeQuantizedTensor(weights.b2, hidden2),
    w3: hasLayer3
      ? decodeQuantizedTensor(weights.w3, hidden3! * hidden2)
      : decodeQuantizedTensor(weights.w3, outputDim * hidden2),
    b3: hasLayer3
      ? decodeQuantizedTensor(weights.b3, hidden3!)
      : decodeQuantizedTensor(weights.b3, outputDim),
    h1: new Float32Array(hidden1),
    h2: new Float32Array(hidden2),
    pre1: new Float32Array(hidden1),
  };

  if (weights.residual12) decoded.residual12 = true;

  if (hasLayer3) {
    decoded.hidden3 = hidden3;
    decoded.w4 = decodeQuantizedTensor(weights.w4!, outputDim * hidden3!);
    decoded.b4 = decodeQuantizedTensor(weights.b4!, outputDim);
    decoded.h3 = new Float32Array(hidden3!);
  }

  if (weights.ln1g && weights.ln1b) {
    decoded.ln1g = decodeQuantizedTensor(weights.ln1g, hidden1);
    decoded.ln1b = decodeQuantizedTensor(weights.ln1b, hidden1);
  }
  if (weights.ln2g && weights.ln2b) {
    decoded.ln2g = decodeQuantizedTensor(weights.ln2g, hidden2);
    decoded.ln2b = decodeQuantizedTensor(weights.ln2b, hidden2);
  }
  if (hasLayer3 && weights.ln3g && weights.ln3b) {
    decoded.ln3g = decodeQuantizedTensor(weights.ln3g, hidden3!);
    decoded.ln3b = decodeQuantizedTensor(weights.ln3b, hidden3!);
  }

  return decoded;
}

function applyLayerNormInPlace(
  vec: Float32Array,
  len: number,
  g: Float32Array,
  b: Float32Array
): void {
  let mean = 0;
  for (let i = 0; i < len; i++) mean += vec[i];
  mean /= len;
  let variance = 0;
  for (let i = 0; i < len; i++) {
    const d = vec[i] - mean;
    variance += d * d;
  }
  const invStd = 1 / Math.sqrt(variance / len + 1e-5);
  for (let i = 0; i < len; i++) {
    vec[i] = (vec[i] - mean) * invStd * g[i] + b[i];
  }
}

function finishFromH1Scalar(net: DecodedMlp): number {
  const { hidden1, hidden2, hidden3, w2, b2, w3, b3, w4, b4, ln1g, ln1b, ln2g, ln2b, ln3g, ln3b, residual12, h1, h2, h3 } = net;

  if (ln1g && ln1b) applyLayerNormInPlace(h1, hidden1, ln1g, ln1b);
  for (let j = 0; j < hidden1; j++) {
    const v = h1[j];
    h1[j] = v > 0 ? v : 0.05 * v;
  }

  for (let j = 0; j < hidden2; j++) {
    let sum = b2[j];
    const row = j * hidden1;
    for (let i = 0; i < hidden1; i++) {
      sum += w2[row + i] * h1[i];
    }
    h2[j] = sum;
  }
  if (ln2g && ln2b) applyLayerNormInPlace(h2, hidden2, ln2g, ln2b);
  if (residual12 && hidden1 === hidden2) {
    for (let j = 0; j < hidden2; j++) {
      const v = h2[j] + h1[j];
      h2[j] = v > 0 ? v : 0.05 * v;
    }
  } else {
    for (let j = 0; j < hidden2; j++) {
      const v = h2[j];
      h2[j] = v > 0 ? v : 0.05 * v;
    }
  }

  if (hidden3 && w4 && b4 && h3) {
    for (let j = 0; j < hidden3; j++) {
      let sum = b3[j];
      const row = j * hidden2;
      for (let i = 0; i < hidden2; i++) {
        sum += w3[row + i] * h2[i];
      }
      h3[j] = sum;
    }
    if (ln3g && ln3b) applyLayerNormInPlace(h3, hidden3, ln3g, ln3b);
    for (let j = 0; j < hidden3; j++) {
      const v = h3[j];
      h3[j] = v > 0 ? v : 0.05 * v;
    }
    let out = b4[0];
    for (let i = 0; i < hidden3; i++) {
      out += w4[i] * h3[i];
    }
    return out;
  }

  let out = b3[0];
  for (let i = 0; i < hidden2; i++) {
    out += w3[i] * h2[i];
  }
  return out;
}

export function forwardLeakyMlpScalar(net: DecodedMlp, features: ArrayLike<number>): number {
  const { inputDim, hidden1, w1, b1, h1 } = net;
  for (let j = 0; j < hidden1; j++) {
    let sum = b1[j];
    const row = j * inputDim;
    for (let i = 0; i < inputDim; i++) {
      sum += w1[row + i] * features[i];
    }
    h1[j] = sum;
  }
  return finishFromH1Scalar(net);
}

/**
 * Evaluates `count` candidates that all share the same first `prefixLen` input features
 * and differ only in their trailing `suffixLen` features, computing the prefix matmul once.
 */
export function forwardLeakyMlpBatchSharedPrefix(
  net: DecodedMlp,
  prefix: ArrayLike<number>,
  prefixLen: number,
  suffixLen: number,
  suffixes: Float32Array,
  count: number,
  out: Float64Array
): void {
  if (count <= 0) return;
  const { inputDim, hidden1, w1, b1, h1 } = net;
  if (prefixLen + suffixLen !== inputDim) {
    throw new Error(
      `forwardLeakyMlpBatchSharedPrefix: expected ${prefixLen}+${suffixLen} === ${inputDim}`
    );
  }
  let pre1 = net.pre1;
  if (!pre1 || pre1.length !== hidden1) {
    pre1 = new Float32Array(hidden1);
    net.pre1 = pre1;
  }

  for (let j = 0; j < hidden1; j++) {
    let sum = b1[j];
    const row = j * inputDim;
    for (let i = 0; i < prefixLen; i++) {
      sum += w1[row + i] * prefix[i];
    }
    pre1[j] = sum;
  }

  for (let c = 0; c < count; c++) {
    const sBase = c * suffixLen;
    for (let j = 0; j < hidden1; j++) {
      let sum = pre1[j];
      const row = j * inputDim + prefixLen;
      for (let i = 0; i < suffixLen; i++) {
        sum += w1[row + i] * suffixes[sBase + i];
      }
      h1[j] = sum;
    }
    out[c] = finishFromH1Scalar(net);
  }
}
