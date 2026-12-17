export interface QuantizedTensor {
  scale: number;
  data: string;
}

export interface QuantizedMlpWeights {
  inputDim: number;
  hidden1: number;
  hidden2: number;
  outputDim: number;
  w1: QuantizedTensor;
  b1: QuantizedTensor;
  w2: QuantizedTensor;
  b2: QuantizedTensor;
  w3: QuantizedTensor;
  b3: QuantizedTensor;
}

export interface DecodedMlp {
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
  h1: Float32Array;
  h2: Float32Array;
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
  const { inputDim, hidden1, hidden2, outputDim } = weights;
  return {
    inputDim,
    hidden1,
    hidden2,
    outputDim,
    w1: decodeQuantizedTensor(weights.w1, hidden1 * inputDim),
    b1: decodeQuantizedTensor(weights.b1, hidden1),
    w2: decodeQuantizedTensor(weights.w2, hidden2 * hidden1),
    b2: decodeQuantizedTensor(weights.b2, hidden2),
    w3: decodeQuantizedTensor(weights.w3, outputDim * hidden2),
    b3: decodeQuantizedTensor(weights.b3, outputDim),
    h1: new Float32Array(hidden1),
    h2: new Float32Array(hidden2),
  };
}

export function forwardLeakyMlpScalar(net: DecodedMlp, features: ArrayLike<number>): number {
  const { inputDim, hidden1, hidden2, w1, b1, w2, b2, w3, b3, h1, h2 } = net;
  for (let j = 0; j < hidden1; j++) {
    let sum = b1[j];
    const row = j * inputDim;
    for (let i = 0; i < inputDim; i++) {
      sum += w1[row + i] * features[i];
    }
    h1[j] = sum > 0 ? sum : 0.05 * sum;
  }
  for (let j = 0; j < hidden2; j++) {
    let sum = b2[j];
    const row = j * hidden1;
    for (let i = 0; i < hidden1; i++) {
      sum += w2[row + i] * h1[i];
    }
    h2[j] = sum > 0 ? sum : 0.05 * sum;
  }
  let out = b3[0];
  for (let i = 0; i < hidden2; i++) {
    out += w3[i] * h2[i];
  }
  return out;
}
