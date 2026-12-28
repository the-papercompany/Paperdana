/* Paperdana Pure-JS QR Code Canvas Renderer (ISO/IEC 18004, Byte Mode, ECC-M, Versions 1-10) */
(function (global) {
  'use strict';

  // GF(256) with primitive polynomial 0x11d
  const EXP = new Uint8Array(512);
  const LOG = new Uint8Array(256);
  (function initGalois() {
    let x = 1;
    for (let i = 0; i < 255; i += 1) {
      EXP[i] = x;
      LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i += 1) {
      EXP[i] = EXP[i - 255];
    }
  })();

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return EXP[LOG[a] + LOG[b]];
  }

  function rsGeneratorPoly(degree) {
    let poly = [1];
    for (let i = 0; i < degree; i += 1) {
      const next = new Array(poly.length + 1).fill(0);
      const factor = EXP[i];
      for (let j = 0; j < poly.length; j += 1) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsComputeRemainder(data, ecLen) {
    const gen = rsGeneratorPoly(ecLen);
    const rem = new Uint8Array(ecLen);
    for (let i = 0; i < data.length; i += 1) {
      const factor = data[i] ^ rem[0];
      for (let j = 0; j < ecLen - 1; j += 1) {
        rem[j] = rem[j + 1];
      }
      rem[ecLen - 1] = 0;
      if (factor !== 0) {
        for (let j = 0; j < ecLen; j += 1) {
          rem[j] ^= gfMul(gen[j + 1], factor);
        }
      }
    }
    return rem;
  }

  // Version tables for ECC Level M: [totalCodewords, ecPerBlock, [[numBlocks, dataCodewords], ...], alignPositions]
  const VERSION_M = {
    1: [26, 10, [[1, 16]], []],
    2: [44, 16, [[1, 28]], [6, 18]],
    3: [70, 26, [[1, 44]], [6, 22]],
    4: [100, 18, [[2, 32]], [6, 26]],
    5: [134, 24, [[2, 43]], [6, 30]],
    6: [172, 16, [[4, 27]], [6, 34]],
    7: [196, 18, [[4, 31]], [6, 22, 38]],
    8: [242, 22, [[2, 38], [2, 39]], [6, 24, 42]],
    9: [292, 22, [[3, 36], [2, 37]], [6, 26, 46]],
    10: [346, 26, [[4, 43], [1, 44]], [6, 28, 50]],
  };

  function encodeUtf8Bytes(str) {
    if (typeof TextEncoder !== 'undefined') {
      return Array.from(new TextEncoder().encode(str));
    }
    const out = [];
    const s = unescape(encodeURIComponent(str));
    for (let i = 0; i < s.length; i += 1) out.push(s.charCodeAt(i));
    return out;
  }

  function pickVersion(byteLen) {
    for (let v = 1; v <= 10; v += 1) {
      const spec = VERSION_M[v];
      let dataCap = 0;
      for (const [cnt, dcw] of spec[2]) dataCap += cnt * dcw;
      const countBits = v <= 9 ? 8 : 16;
      const neededBits = 4 + countBits + byteLen * 8;
      if (neededBits <= dataCap * 8) return v;
    }
    return 10;
  }

  function buildCodewords(bytes, version) {
    const spec = VERSION_M[version];
    const ecPerBlock = spec[1];
    const groups = spec[2];
    let totalDataCw = 0;
    for (const [cnt, dcw] of groups) totalDataCw += cnt * dcw;

    const bits = [];
    function pushBits(val, len) {
      for (let i = len - 1; i >= 0; i -= 1) bits.push((val >>> i) & 1);
    }

    // Mode 0100 (Byte)
    pushBits(0b0100, 4);
    const countBits = version <= 9 ? 8 : 16;
    pushBits(bytes.length, countBits);
    for (let i = 0; i < bytes.length; i += 1) pushBits(bytes[i], 8);

    // Terminator + pad to byte boundary
    const maxBits = totalDataCw * 8;
    const term = Math.min(4, maxBits - bits.length);
    for (let i = 0; i < term; i += 1) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);

    const dataCw = [];
    for (let i = 0; i < bits.length; i += 8) {
      let b = 0;
      for (let k = 0; k < 8; k += 1) b = (b << 1) | bits[i + k];
      dataCw.push(b);
    }
    const padBytes = [0xec, 0x11];
    let pi = 0;
    while (dataCw.length < totalDataCw) {
      dataCw.push(padBytes[pi & 1]);
      pi += 1;
    }

    // Split into RS blocks & interleave
    const dataBlocks = [];
    const ecBlocks = [];
    let offset = 0;
    for (const [cnt, dcw] of groups) {
      for (let b = 0; b < cnt; b += 1) {
        const block = dataCw.slice(offset, offset + dcw);
        offset += dcw;
        dataBlocks.push(block);
        ecBlocks.push(Array.from(rsComputeRemainder(block, ecPerBlock)));
      }
    }

    const result = [];
    const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
    for (let i = 0; i < maxDataLen; i += 1) {
      for (let b = 0; b < dataBlocks.length; b += 1) {
        if (i < dataBlocks[b].length) result.push(dataBlocks[b][i]);
      }
    }
    for (let i = 0; i < ecPerBlock; i += 1) {
      for (let b = 0; b < ecBlocks.length; b += 1) {
        result.push(ecBlocks[b][i]);
      }
    }
    return result;
  }

  function makeMatrix(size) {
    const grid = [];
    const isFunc = [];
    for (let y = 0; y < size; y += 1) {
      grid.push(new Uint8Array(size));
      isFunc.push(new Uint8Array(size));
    }
    return { size, grid, isFunc };
  }

  function setFunc(m, x, y, dark) {
    if (x < 0 || y < 0 || x >= m.size || y >= m.size) return;
    m.grid[y][x] = dark ? 1 : 0;
    m.isFunc[y][x] = 1;
  }

  function drawFinder(m, cx, cy) {
    for (let dy = -4; dy <= 4; dy += 1) {
      for (let dx = -4; dx <= 4; dx += 1) {
        const x = cx + dx;
        const y = cy + dy;
        if (x < 0 || y < 0 || x >= m.size || y >= m.size) continue;
        const dist = Math.max(Math.abs(dx), Math.abs(dy));
        const dark = dist !== 2 && dist !== 4;
        setFunc(m, x, y, dark);
      }
    }
  }

  function drawAlignment(m, cx, cy) {
    for (let dy = -2; dy <= 2; dy += 1) {
      for (let dx = -2; dx <= 2; dx += 1) {
        const dist = Math.max(Math.abs(dx), Math.abs(dy));
        setFunc(m, cx + dx, cy + dy, dist !== 1);
      }
    }
  }

  function computeFormatBits(eccLevelBits, maskId) {
    const data = (eccLevelBits << 3) | maskId;
    let rem = data;
    for (let i = 0; i < 10; i += 1) {
      rem = (rem << 1) ^ (((rem >>> 9) & 1) * 0x537);
    }
    return ((data << 10) | rem) ^ 0x5412;
  }

  function computeVersionBits(version) {
    let rem = version;
    for (let i = 0; i < 12; i += 1) {
      rem = (rem << 1) ^ (((rem >>> 11) & 1) * 0x1f25);
    }
    return (version << 12) | rem;
  }

  function drawFormatBits(m, maskId) {
    // ECC Level M format indicator = 00 (0)
    const bits = computeFormatBits(0, maskId);
    for (let i = 0; i <= 5; i += 1) setFunc(m, 8, i, ((bits >>> i) & 1) !== 0);
    setFunc(m, 8, 7, ((bits >>> 6) & 1) !== 0);
    setFunc(m, 8, 8, ((bits >>> 7) & 1) !== 0);
    setFunc(m, 7, 8, ((bits >>> 8) & 1) !== 0);
    for (let i = 9; i < 15; i += 1) setFunc(m, 14 - i, 8, ((bits >>> i) & 1) !== 0);

    for (let i = 0; i < 8; i += 1) setFunc(m, m.size - 1 - i, 8, ((bits >>> i) & 1) !== 0);
    for (let i = 8; i < 15; i += 1) setFunc(m, 8, m.size - 15 + i, ((bits >>> i) & 1) !== 0);
    setFunc(m, 8, m.size - 8, true);
  }

  function drawVersionBits(m, version) {
    if (version < 7) return;
    const bits = computeVersionBits(version);
    for (let i = 0; i < 18; i += 1) {
      const dark = ((bits >>> i) & 1) !== 0;
      const a = m.size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFunc(m, a, b, dark);
      setFunc(m, b, a, dark);
    }
  }

  function buildQrMatrix(text) {
    const bytes = encodeUtf8Bytes(String(text || ''));
    const version = pickVersion(bytes.length);
    const size = version * 4 + 17;
    const m = makeMatrix(size);

    // Timing patterns
    for (let i = 0; i < size; i += 1) {
      setFunc(m, 6, i, i % 2 === 0);
      setFunc(m, i, 6, i % 2 === 0);
    }

    // Finder patterns
    drawFinder(m, 3, 3);
    drawFinder(m, size - 4, 3);
    drawFinder(m, 3, size - 4);

    // Alignment patterns
    const pos = VERSION_M[version][3];
    for (let i = 0; i < pos.length; i += 1) {
      for (let j = 0; j < pos.length; j += 1) {
        if ((i === 0 && j === 0) || (i === 0 && j === pos.length - 1) || (i === pos.length - 1 && j === 0)) {
          continue;
        }
        drawAlignment(m, pos[i], pos[j]);
      }
    }

    // Reserve format & version areas
    drawFormatBits(m, 0);
    drawVersionBits(m, version);

    // Place data bits (zigzag upward/downward)
    const cw = buildCodewords(bytes, version);
    let bitIdx = 0;
    const totalBits = cw.length * 8;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      const upward = (((right + 1) & 2) === 0);
      for (let vert = 0; vert < size; vert += 1) {
        const y = upward ? (size - 1 - vert) : vert;
        for (let j = 0; j < 2; j += 1) {
          const x = right - j;
          if (!m.isFunc[y][x]) {
            let dark = 0;
            if (bitIdx < totalBits) {
              dark = (cw[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
              bitIdx += 1;
            }
            m.grid[y][x] = dark;
          }
        }
      }
    }

    // Evaluate masks 0..7 and choose lowest penalty
    const maskFns = [
      (r, c) => ((r + c) % 2) === 0,
      (r) => (r % 2) === 0,
      (_r, c) => (c % 3) === 0,
      (r, c) => ((r + c) % 3) === 0,
      (r, c) => ((Math.floor(r / 2) + Math.floor(c / 3)) % 2) === 0,
      (r, c) => (((r * c) % 2) + ((r * c) % 3)) === 0,
      (r, c) => ((((r * c) % 2) + ((r * c) % 3)) % 2) === 0,
      (r, c) => ((((r + c) % 2) + ((r * c) % 3)) % 2) === 0,
    ];

    function calcPenalty(grid) {
      let penalty = 0;
      let darkCount = 0;
      for (let y = 0; y < size; y += 1) {
        let runColor = grid[y][0];
        let runLen = 1;
        for (let x = 1; x < size; x += 1) {
          if (grid[y][x] === runColor) {
            runLen += 1;
            if (runLen === 5) penalty += 3;
            else if (runLen > 5) penalty += 1;
          } else {
            runColor = grid[y][x];
            runLen = 1;
          }
        }
        for (let x = 0; x < size; x += 1) {
          if (grid[y][x]) darkCount += 1;
          if (y < size - 1 && x < size - 1) {
            const c = grid[y][x];
            if (c === grid[y][x + 1] && c === grid[y + 1][x] && c === grid[y + 1][x + 1]) {
              penalty += 3;
            }
          }
        }
      }
      for (let x = 0; x < size; x += 1) {
        let runColor = grid[0][x];
        let runLen = 1;
        for (let y = 1; y < size; y += 1) {
          if (grid[y][x] === runColor) {
            runLen += 1;
            if (runLen === 5) penalty += 3;
            else if (runLen > 5) penalty += 1;
          } else {
            runColor = grid[y][x];
            runLen = 1;
          }
        }
      }
      const ratio = Math.abs(darkCount * 20 - size * size * 10);
      penalty += Math.floor(ratio / (size * size)) * 10;
      return penalty;
    }

    let bestMask = 0;
    let bestPenalty = Infinity;
    let bestGrid = null;

    for (let mask = 0; mask < 8; mask += 1) {
      const fn = maskFns[mask];
      const testM = {
        size,
        grid: m.grid.map((row) => Uint8Array.from(row)),
        isFunc: m.isFunc,
      };
      for (let y = 0; y < size; y += 1) {
        for (let x = 0; x < size; x += 1) {
          if (!m.isFunc[y][x] && fn(y, x)) {
            testM.grid[y][x] ^= 1;
          }
        }
      }
      drawFormatBits(testM, mask);
      const p = calcPenalty(testM.grid);
      if (p < bestPenalty) {
        bestPenalty = p;
        bestMask = mask;
        bestGrid = testM.grid;
      }
    }

    return { size, grid: bestGrid, mask: bestMask, version };
  }

  function renderQrToCanvas(canvas, text, opts) {
    if (!canvas || !canvas.getContext) return false;
    const options = opts || {};
    const pxSize = Math.max(120, Number(options.size || 200));
    const quiet = Number.isFinite(options.quietZone) ? options.quietZone : 4;
    const fg = options.fg || '#1c1917';
    const bg = options.bg || '#ffffff';

    const qr = buildQrMatrix(text);
    const totalModules = qr.size + quiet * 2;
    const scale = Math.max(2, Math.floor(pxSize / totalModules));
    const actualPx = totalModules * scale;

    canvas.width = actualPx;
    canvas.height = actualPx;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, actualPx, actualPx);
    ctx.fillStyle = fg;
    for (let y = 0; y < qr.size; y += 1) {
      for (let x = 0; x < qr.size; x += 1) {
        if (qr.grid[y][x]) {
          ctx.fillRect((x + quiet) * scale, (y + quiet) * scale, scale, scale);
        }
      }
    }
    return true;
  }

  global.PaperdanaQr = {
    renderToCanvas: renderQrToCanvas,
  };
})(window);
