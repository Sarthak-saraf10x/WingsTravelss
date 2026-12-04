/* ==========================================================================
   WingsQR: Lightweight Zero-Dependency ISO-18004 QR Code Generator (Byte Mode, ECC M)
   Generates scannable SVG and Canvas QR codes completely offline.
   ========================================================================== */
(function (root) {
  'use strict';

  // GF(256) log/exp tables with primitive poly 0x11d
  const EXP = new Uint8Array(512);
  const LOG = new Uint8Array(256);
  (function initGF() {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      EXP[i] = x;
      LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
  })();

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return EXP[LOG[a] + LOG[b]];
  }

  function rsGeneratorPoly(ecLen) {
    let poly = [1];
    for (let i = 0; i < ecLen; i++) {
      const next = new Array(poly.length + 1).fill(0);
      const factor = EXP[i];
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsComputeEC(data, ecLen) {
    const gen = rsGeneratorPoly(ecLen);
    const res = new Uint8Array(data.length + ecLen);
    res.set(data, 0);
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

  // Version specs for ECC Level M (Versions 1..12):
  // [totalCodewords, ecPerBlock, g1Blocks, g1Data, g2Blocks, g2Data]
  const VERSION_SPECS_M = [
    null,
    [26, 10, 1, 16, 0, 0],     // V1:  16 data bytes
    [44, 16, 1, 28, 0, 0],     // V2:  28 data bytes
    [70, 26, 1, 44, 0, 0],     // V3:  44 data bytes
    [100, 18, 2, 32, 0, 0],    // V4:  64 data bytes
    [134, 24, 2, 43, 0, 0],    // V5:  86 data bytes
    [172, 16, 4, 27, 0, 0],    // V6: 108 data bytes
    [196, 18, 4, 31, 0, 0],    // V7: 124 data bytes
    [242, 22, 2, 38, 2, 39],   // V8: 154 data bytes
    [292, 22, 3, 36, 2, 37],   // V9: 182 data bytes
    [346, 26, 4, 43, 1, 44],   // V10: 216 data bytes
    [404, 30, 1, 50, 4, 51],   // V11: 254 data bytes
    [466, 22, 6, 36, 2, 37]    // V12: 290 data bytes
  ];

  const ALIGNMENT_POS = [
    [],
    [],
    [6, 18],
    [6, 22],
    [6, 26],
    [6, 30],
    [6, 34],
    [6, 22, 38],
    [6, 24, 42],
    [6, 26, 46],
    [6, 28, 50],
    [6, 30, 54],
    [6, 32, 58]
  ];

  function encodeUtf8(str) {
    if (typeof TextEncoder !== 'undefined') {
      return Array.from(new TextEncoder().encode(str));
    }
    const bytes = [];
    for (let i = 0; i < str.length; i++) {
      let c = str.charCodeAt(i);
      if (c < 0x80) bytes.push(c);
      else if (c < 0x800) bytes.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      else bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    }
    return bytes;
  }

  function selectVersion(byteLen) {
    for (let v = 1; v < VERSION_SPECS_M.length; v++) {
      const spec = VERSION_SPECS_M[v];
      const totalData = spec[2] * spec[3] + spec[4] * spec[5];
      const headerBits = 4 + (v < 10 ? 8 : 16);
      const neededBytes = Math.ceil((headerBits + byteLen * 8) / 8);
      if (neededBytes <= totalData) return v;
    }
    throw new Error('URL/text too long for QR code');
  }

  function buildCodewords(bytes, version) {
    const spec = VERSION_SPECS_M[version];
    const ecPerBlock = spec[1];
    const totalData = spec[2] * spec[3] + spec[4] * spec[5];
    const bits = [];

    function pushBits(val, len) {
      for (let i = len - 1; i >= 0; i--) {
        bits.push((val >> i) & 1);
      }
    }

    // Mode: Byte (0100)
    pushBits(0b0100, 4);
    // Char count
    pushBits(bytes.length, version < 10 ? 8 : 16);
    // Data bytes
    for (let i = 0; i < bytes.length; i++) pushBits(bytes[i], 8);

    // Terminator
    const maxBits = totalData * 8;
    const termLen = Math.min(4, maxBits - bits.length);
    pushBits(0, termLen);
    while (bits.length % 8 !== 0) bits.push(0);

    const dataBytes = [];
    for (let i = 0; i < bits.length; i += 8) {
      let b = 0;
      for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
      dataBytes.push(b);
    }

    const pads = [0xec, 0x11];
    let pIdx = 0;
    while (dataBytes.length < totalData) {
      dataBytes.push(pads[pIdx % 2]);
      pIdx++;
    }

    // Split into blocks & compute EC
    const blocks = [];
    const ecBlocks = [];
    let offset = 0;
    for (let i = 0; i < spec[2]; i++) {
      const blk = dataBytes.slice(offset, offset + spec[3]);
      offset += spec[3];
      blocks.push(blk);
      ecBlocks.push(rsComputeEC(new Uint8Array(blk), ecPerBlock));
    }
    for (let i = 0; i < spec[4]; i++) {
      const blk = dataBytes.slice(offset, offset + spec[5]);
      offset += spec[5];
      blocks.push(blk);
      ecBlocks.push(rsComputeEC(new Uint8Array(blk), ecPerBlock));
    }

    const interleaved = [];
    const maxDataLen = Math.max(spec[3], spec[5]);
    for (let i = 0; i < maxDataLen; i++) {
      for (let b = 0; b < blocks.length; b++) {
        if (i < blocks[b].length) interleaved.push(blocks[b][i]);
      }
    }
    for (let i = 0; i < ecPerBlock; i++) {
      for (let b = 0; b < ecBlocks.length; b++) {
        interleaved.push(ecBlocks[b][i]);
      }
    }

    return interleaved;
  }

  function createEmptyGrid(size) {
    const grid = new Array(size);
    const isFunc = new Array(size);
    for (let r = 0; r < size; r++) {
      grid[r] = new Uint8Array(size);
      isFunc[r] = new Uint8Array(size);
    }
    return { grid, isFunc, size };
  }

  function setFuncModule(ctx, r, c, dark) {
    if (r >= 0 && r < ctx.size && c >= 0 && c < ctx.size) {
      ctx.grid[r][c] = dark ? 1 : 0;
      ctx.isFunc[r][c] = 1;
    }
  }

  function drawFinder(ctx, top, left) {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || r >= ctx.size || c < 0 || c >= ctx.size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inInner = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFuncModule(ctx, r, c, inOuter && (onBorder || inInner));
      }
    }
  }

  function drawAlignment(ctx, cr, cc) {
    for (let dr = -2; dr <= 2; dr++) {
      for (let dc = -2; dc <= 2; dc++) {
        const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
        setFuncModule(ctx, cr + dr, cc + dc, dark);
      }
    }
  }

  function drawFunctionPatterns(ctx, version) {
    const n = ctx.size;
    drawFinder(ctx, 0, 0);
    drawFinder(ctx, 0, n - 7);
    drawFinder(ctx, n - 7, 0);

    // Timing patterns
    for (let i = 8; i < n - 8; i++) {
      setFuncModule(ctx, 6, i, i % 2 === 0);
      setFuncModule(ctx, i, 6, i % 2 === 0);
    }

    // Dark module
    setFuncModule(ctx, 4 * version + 9, 8, true);

    // Alignment patterns
    const pos = ALIGNMENT_POS[version];
    for (let i = 0; i < pos.length; i++) {
      for (let j = 0; j < pos.length; j++) {
        const r = pos[i];
        const c = pos[j];
        if (ctx.isFunc[r][c]) continue;
        drawAlignment(ctx, r, c);
      }
    }

    // Reserve format info cells
    for (let i = 0; i <= 8; i++) {
      if (i !== 6) {
        setFuncModule(ctx, 8, i, false);
        setFuncModule(ctx, i, 8, false);
      }
    }
    for (let i = n - 8; i < n; i++) {
      setFuncModule(ctx, 8, i, false);
      setFuncModule(ctx, i, 8, false);
    }

    // Version info for version >= 7
    if (version >= 7) {
      let rem = version;
      for (let i = 0; i < 12; i++) {
        rem = (rem << 1) ^ ((rem >> 11) * 0x1f25);
      }
      const bits = (version << 12) | rem;
      for (let i = 0; i < 18; i++) {
        const dark = ((bits >> i) & 1) !== 0;
        const a = n - 11 + (i % 3);
        const b = Math.floor(i / 3);
        setFuncModule(ctx, a, b, dark);
        setFuncModule(ctx, b, a, dark);
      }
    }
  }

  function drawCodewords(ctx, codewords) {
    const n = ctx.size;
    let bitIdx = 0;
    const totalBits = codewords.length * 8;

    for (let right = n - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < n; vert++) {
        for (let j = 0; j < 2; j++) {
          const c = right - j;
          const upward = ((right + 1) & 2) === 0;
          const r = upward ? n - 1 - vert : vert;
          if (!ctx.isFunc[r][c] && bitIdx < totalBits) {
            const byteVal = codewords[bitIdx >> 3];
            const bitVal = (byteVal >> (7 - (bitIdx & 7))) & 1;
            ctx.grid[r][c] = bitVal;
            bitIdx++;
          }
        }
      }
    }
  }

  function applyMaskAndFormat(ctx, mask) {
    const n = ctx.size;
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (ctx.isFunc[r][c]) continue;
        let invert = false;
        switch (mask) {
          case 0: invert = (r + c) % 2 === 0; break;
          case 1: invert = r % 2 === 0; break;
          case 2: invert = c % 3 === 0; break;
          case 3: invert = (r + c) % 3 === 0; break;
          case 4: invert = (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0; break;
          case 5: invert = ((r * c) % 2 + (r * c) % 3) === 0; break;
          case 6: invert = (((r * c) % 2 + (r * c) % 3) % 2) === 0; break;
          case 7: invert = (((r + c) % 2 + (r * c) % 3) % 2) === 0; break;
        }
        if (invert) ctx.grid[r][c] ^= 1;
      }
    }

    // Format info: ECC Level M = 00
    const data = (0b00 << 3) | mask;
    let rem = data;
    for (let i = 0; i < 10; i++) {
      rem = (rem << 1) ^ ((rem >> 9) * 0x537);
    }
    const fmt = ((data << 10) | rem) ^ 0x5412;

    // First copy (around top-left finder): grid[row][col] = grid[y][x]
    for (let i = 0; i <= 5; i++) ctx.grid[i][8] = (fmt >> i) & 1;
    ctx.grid[7][8] = (fmt >> 6) & 1;
    ctx.grid[8][8] = (fmt >> 7) & 1;
    ctx.grid[8][7] = (fmt >> 8) & 1;
    for (let i = 9; i < 15; i++) ctx.grid[8][14 - i] = (fmt >> i) & 1;

    // Second copy (bottom-left & top-right): grid[row][col] = grid[y][x]
    for (let i = 0; i < 8; i++) ctx.grid[8][n - 1 - i] = (fmt >> i) & 1;
    for (let i = 8; i < 15; i++) ctx.grid[n - 15 + i][8] = (fmt >> i) & 1;
    ctx.grid[n - 8][8] = 1;
  }

  function penaltyScore(grid, n) {
    let score = 0;
    // Rule 1: adjacent same-color modules
    for (let r = 0; r < n; r++) {
      let runColor = grid[r][0], runLen = 1;
      for (let c = 1; c < n; c++) {
        if (grid[r][c] === runColor) runLen++;
        else {
          if (runLen >= 5) score += 3 + (runLen - 5);
          runColor = grid[r][c];
          runLen = 1;
        }
      }
      if (runLen >= 5) score += 3 + (runLen - 5);
    }
    for (let c = 0; c < n; c++) {
      let runColor = grid[0][c], runLen = 1;
      for (let r = 1; r < n; r++) {
        if (grid[r][c] === runColor) runLen++;
        else {
          if (runLen >= 5) score += 3 + (runLen - 5);
          runColor = grid[r][c];
          runLen = 1;
        }
      }
      if (runLen >= 5) score += 3 + (runLen - 5);
    }
    // Rule 2: 2x2 blocks
    for (let r = 0; r < n - 1; r++) {
      for (let c = 0; c < n - 1; c++) {
        const sum = grid[r][c] + grid[r][c + 1] + grid[r + 1][c] + grid[r + 1][c + 1];
        if (sum === 0 || sum === 4) score += 3;
      }
    }
    // Rule 4: dark ratio
    let darkCount = 0;
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) darkCount += grid[r][c];
    }
    const pct = (darkCount * 100) / (n * n);
    score += Math.floor(Math.abs(pct - 50) / 5) * 10;
    return score;
  }

  function generateMatrix(text) {
    const bytes = encodeUtf8(String(text || ''));
    const version = selectVersion(bytes.length);
    const codewords = buildCodewords(bytes, version);
    const size = version * 4 + 17;

    let bestMask = 0;
    let bestScore = Infinity;
    let bestGrid = null;

    for (let mask = 0; mask < 8; mask++) {
      const ctx = createEmptyGrid(size);
      drawFunctionPatterns(ctx, version);
      drawCodewords(ctx, codewords);
      applyMaskAndFormat(ctx, mask);
      const sc = penaltyScore(ctx.grid, size);
      if (sc < bestScore) {
        bestScore = sc;
        bestMask = mask;
        bestGrid = ctx.grid;
      }
    }

    return bestGrid.map(row => Array.from(row).map(v => v === 1));
  }

  function renderSvg(text, sizePx = 220) {
    const matrix = generateMatrix(text);
    const n = matrix.length;
    const quiet = 4;
    const total = n + quiet * 2;
    let paths = '';
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (matrix[r][c]) {
          paths += `M${c + quiet},${r + quiet}h1v1h-1z`;
        }
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${sizePx}" height="${sizePx}" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges" role="img" aria-label="Driver Enrollment QR Code">
      <rect width="${total}" height="${total}" fill="#ffffff"/>
      <path d="${paths}" fill="#000000"/>
    </svg>`;
  }

  function renderCanvas(canvas, text, sizePx = 280) {
    const matrix = generateMatrix(text);
    const n = matrix.length;
    const quiet = 4;
    const total = n + quiet * 2;
    const scale = Math.max(2, Math.floor(sizePx / total));
    const dim = total * scale;
    canvas.width = dim;
    canvas.height = dim;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, dim, dim);
    ctx.fillStyle = '#000000';
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (matrix[r][c]) {
          ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
        }
      }
    }
    return canvas;
  }

  const WingsQR = { generateMatrix, renderSvg, renderCanvas };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = WingsQR;
  }
  root.WingsQR = WingsQR;
})(typeof window !== 'undefined' ? window : globalThis);
