/**
 * Self-contained pure-JS QR Code Generator (Versions 1-6, EC Level M, Byte mode)
 * + Camera/Image QR Scanner using BarcodeDetector with jsQR CDN fallback.
 */

// GF(256) log / exp tables with primitive polynomial 0x11D
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEC(data, ecCount) {
  const gen = rsGeneratorPoly(ecCount);
  const res = new Uint8Array(data.length + ecCount);
  res.set(data);
  for (let i = 0; i < data.length; i++) {
    const coef = res[i];
    if (coef !== 0) {
      for (let j = 0; j < gen.length; j++) {
        res[i + j] ^= gfMul(gen[j], coef);
      }
    }
  }
  return res.slice(data.length);
}

// Version specs for Error Correction Level M
const QR_VERSIONS_M = [
  null,
  { size: 21, dataCap: 16, ecPerBlock: 10, blocks: [16], align: [] },
  { size: 25, dataCap: 28, ecPerBlock: 16, blocks: [28], align: [6, 18] },
  { size: 29, dataCap: 44, ecPerBlock: 26, blocks: [44], align: [6, 22] },
  { size: 33, dataCap: 64, ecPerBlock: 18, blocks: [32, 32], align: [6, 26] },
  { size: 37, dataCap: 86, ecPerBlock: 24, blocks: [43, 43], align: [6, 30] },
  { size: 41, dataCap: 108, ecPerBlock: 16, blocks: [27, 27, 27, 27], align: [6, 34] },
];

// Precomputed 15-bit format info for EC Level M (00) + mask 0..7 (with XOR 0x5412)
const FORMAT_INFO_M = [
  0x5412, 0x5125, 0x5e7c, 0x5b4b, 0x45f9, 0x40ce, 0x4f97, 0x4aa0,
];

function encodeBytesToCodewords(text) {
  const bytes = new TextEncoder().encode(text);
  let version = -1;
  for (let v = 1; v < QR_VERSIONS_M.length; v++) {
    // 4 bits mode + 8 bits length + 8*N bytes + 4 bits terminator
    const neededBits = 4 + 8 + bytes.length * 8;
    if (neededBits <= QR_VERSIONS_M[v].dataCap * 8) {
      version = v;
      break;
    }
  }
  if (version === -1) {
    throw new Error("URL ou texte trop long pour QR code.");
  }

  const spec = QR_VERSIONS_M[version];
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };

  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);

  const maxBits = spec.dataCap * 8;
  const term = Math.min(4, maxBits - bits.length);
  pushBits(0, term);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataBytes = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j];
    dataBytes.push(byte);
  }
  let padToggle = 0;
  while (dataBytes.length < spec.dataCap) {
    dataBytes.push(padToggle % 2 === 0 ? 0xec : 0x11);
    padToggle++;
  }

  // Split into RS blocks & interleave
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (const blkLen of spec.blocks) {
    const slice = new Uint8Array(dataBytes.slice(offset, offset + blkLen));
    offset += blkLen;
    dataBlocks.push(slice);
    ecBlocks.push(rsComputeEC(slice, spec.ecPerBlock));
  }

  const finalCodewords = [];
  const maxDataLen = Math.max(...spec.blocks);
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) finalCodewords.push(blk[i]);
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const ec of ecBlocks) {
      finalCodewords.push(ec[i]);
    }
  }

  return { version, spec, codewords: finalCodewords };
}

function buildQrMatrix(text) {
  const { spec, codewords } = encodeBytesToCodewords(text);
  const n = spec.size;
  const grid = Array.from({ length: n }, () => new Int8Array(n).fill(-1));
  const reserved = Array.from({ length: n }, () => new Uint8Array(n));

  const setModule = (r, c, val, isFunc = true) => {
    if (r < 0 || r >= n || c < 0 || c >= n) return;
    grid[r][c] = val ? 1 : 0;
    if (isFunc) reserved[r][c] = 1;
  };

  const placeFinder = (top, left) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const rr = top + r;
        const cc = left + c;
        if (rr < 0 || rr >= n || cc < 0 || cc >= n) continue;
        const inOuter = r === 0 || r === 6 || c === 0 || c === 6;
        const inInner = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        const inSep = r === -1 || r === 7 || c === -1 || c === 7;
        setModule(rr, cc, !inSep && (inOuter || inInner), true);
      }
    }
  };

  placeFinder(0, 0);
  placeFinder(0, n - 7);
  placeFinder(n - 7, 0);

  // Alignment patterns
  for (const r of spec.align) {
    for (const c of spec.align) {
      if (reserved[r][c]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const val =
            Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
          setModule(r + dr, c + dc, val, true);
        }
      }
    }
  }

  // Timing patterns
  for (let i = 8; i < n - 8; i++) {
    if (!reserved[6][i]) setModule(6, i, i % 2 === 0, true);
    if (!reserved[i][6]) setModule(i, 6, i % 2 === 0, true);
  }

  // Dark module
  setModule(n - 8, 8, 1, true);

  // Reserve format info areas
  for (let i = 0; i < 9; i++) {
    if (i !== 6) {
      reserved[8][i] = 1;
      reserved[i][8] = 1;
    }
  }
  for (let i = 0; i < 8; i++) {
    reserved[8][n - 1 - i] = 1;
    reserved[n - 1 - i][8] = 1;
  }

  // Place data bits in zigzag
  const bitStream = [];
  for (const cw of codewords) {
    for (let b = 7; b >= 0; b--) bitStream.push((cw >> b) & 1);
  }
  let bitIdx = 0;
  let upward = true;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < n; step++) {
      const r = upward ? n - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx;
        if (!reserved[r][c]) {
          grid[r][c] = bitIdx < bitStream.length ? bitStream[bitIdx++] : 0;
        }
      }
    }
    upward = !upward;
  }

  // Try masks 0..7 and pick lowest penalty
  const maskFn = [
    (r, c) => (r + c) % 2 === 0,
    (r, _c) => r % 2 === 0,
    (_r, c) => c % 3 === 0,
    (r, c) => (r + c) % 3 === 0,
    (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
    (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
    (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
    (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
  ];

  let bestGrid = null;
  let bestPenalty = Infinity;

  for (let m = 0; m < 8; m++) {
    const candidate = grid.map((row) => Int8Array.from(row));
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (!reserved[r][c] && maskFn[m](r, c)) {
          candidate[r][c] ^= 1;
        }
      }
    }
    const fmt = FORMAT_INFO_M[m];
    for (let i = 0; i < 15; i++) {
      const bit = (fmt >> i) & 1;
      // Copy 1 (around top-left finder: b0 at (0,8) .. b14 at (8,0))
      if (i < 6) candidate[i][8] = bit;
      else if (i === 6) candidate[7][8] = bit;
      else if (i === 7) candidate[8][8] = bit;
      else if (i === 8) candidate[8][7] = bit;
      else candidate[8][14 - i] = bit;

      // Copy 2 (top-right horizontal b0..b7, bottom-left vertical b8..b14)
      if (i < 8) candidate[8][n - 1 - i] = bit;
      else candidate[n - 15 + i][8] = bit;
    }

    const penalty = evaluatePenalty(candidate, n);
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestGrid = candidate;
    }
  }

  return bestGrid;
}

function evaluatePenalty(m, n) {
  let score = 0;
  // Rule 1: 5+ consecutive same color
  for (let r = 0; r < n; r++) {
    let run = 1;
    for (let c = 1; c < n; c++) {
      if (m[r][c] === m[r][c - 1]) {
        run++;
        if (run === 5) score += 3;
        else if (run > 5) score += 1;
      } else run = 1;
    }
  }
  for (let c = 0; c < n; c++) {
    let run = 1;
    for (let r = 1; r < n; r++) {
      if (m[r][c] === m[r - 1][c]) {
        run++;
        if (run === 5) score += 3;
        else if (run > 5) score += 1;
      } else run = 1;
    }
  }
  // Rule 2: 2x2 blocks
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = m[r][c];
      if (v === m[r][c + 1] && v === m[r + 1][c] && v === m[r + 1][c + 1]) {
        score += 3;
      }
    }
  }
  return score;
}

export function renderQrToCanvas(canvas, text, sizePx = 220) {
  const matrix = buildQrMatrix(text);
  const n = matrix.length;
  const quiet = 3;
  const total = n + quiet * 2;
  const scale = Math.max(4, Math.floor(sizePx / total));
  const actual = total * scale;

  canvas.width = actual;
  canvas.height = actual;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, actual, actual);
  ctx.fillStyle = "#090D16";
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (matrix[r][c] === 1) {
        ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
      }
    }
  }
}

let jsQrModule = null;
async function getJsQR() {
  if (jsQrModule) return jsQrModule;
  const mod = await import("https://cdn.jsdelivr.net/npm/jsqr@1.4.0/+esm");
  jsQrModule = mod.default || mod;
  return jsQrModule;
}

export async function decodeQrFromCanvas(canvas) {
  if ("BarcodeDetector" in window) {
    try {
      const detector = new window.BarcodeDetector({ formats: ["qr_code"] });
      const codes = await detector.detect(canvas);
      if (codes && codes.length > 0 && codes[0].rawValue) {
        return codes[0].rawValue;
      }
    } catch {
      // Fallback to jsQR
    }
  }
  try {
    const jsQR = await getJsQR();
    const ctx = canvas.getContext("2d");
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const result = jsQR(img.data, img.width, img.height);
    return result ? result.data : null;
  } catch {
    return null;
  }
}
