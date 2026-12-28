/* Paperdana Core App WebRTC P2P Host Client (Zero-Storage E2E Direct Transfer) */
(function (global) {
  'use strict';

  const DEFAULT_STUN = [
    { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
  ];
  const MAX_FILE_BYTES = 200 * 1024 * 1024; // 200 MiB
  const CHUNK_SIZE = 16 * 1024; // 16 KiB (universally safe across Safari/Chrome SCTP)
  const MAX_BUFFERED_AMOUNT = 1024 * 1024; // 1 MiB
  const LOW_BUFFERED_THRESHOLD = 256 * 1024; // 256 KiB

  // Minimal pure-JS SHA-256 fallback (for non-localhost HTTP LAN contexts where crypto.subtle is absent)
  const SHA256_K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);

  function sha256BytesFallback(bytes) {
    const len = bytes.length;
    const bitLenHi = Math.floor(len / 0x20000000);
    const bitLenLo = (len << 3) >>> 0;
    const paddedLen = (((len + 9 + 63) >> 6) << 6);
    const padded = new Uint8Array(paddedLen);
    padded.set(bytes);
    padded[len] = 0x80;
    const dv = new DataView(padded.buffer);
    dv.setUint32(paddedLen - 8, bitLenHi, false);
    dv.setUint32(paddedLen - 4, bitLenLo, false);

    let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
    let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
    const w = new Uint32Array(64);

    for (let off = 0; off < paddedLen; off += 64) {
      for (let i = 0; i < 16; i++) {
        w[i] = dv.getUint32(off + i * 4, false);
      }
      for (let i = 16; i < 64; i++) {
        const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
        const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
      for (let i = 0; i < 64; i++) {
        const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        const ch = (e & f) ^ ((~e) & g);
        const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
        const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const temp2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + temp1) >>> 0;
        d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
      }
      h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
    }

    const out = new Uint8Array(32);
    const odv = new DataView(out.buffer);
    odv.setUint32(0, h0, false); odv.setUint32(4, h1, false);
    odv.setUint32(8, h2, false); odv.setUint32(12, h3, false);
    odv.setUint32(16, h4, false); odv.setUint32(20, h5, false);
    odv.setUint32(24, h6, false); odv.setUint32(28, h7, false);
    return out;
  }

  function toHex(buf) {
    const arr = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    let s = '';
    for (let i = 0; i < arr.length; i++) {
      s += arr[i].toString(16).padStart(2, '0');
    }
    return s;
  }

  function randomHex(byteLen) {
    const arr = new Uint8Array(byteLen);
    if (global.crypto && global.crypto.getRandomValues) {
      global.crypto.getRandomValues(arr);
    } else {
      for (let i = 0; i < byteLen; i++) arr[i] = Math.floor(Math.random() * 256);
    }
    return toHex(arr);
  }

  async function sha256Hex(arrayBuffer) {
    if (global.crypto && global.crypto.subtle) {
      const digest = await global.crypto.subtle.digest('SHA-256', arrayBuffer);
      return toHex(digest);
    }
    return toHex(sha256BytesFallback(new Uint8Array(arrayBuffer)));
  }

  async function hmacSha256Hex(secretStr, messageStr) {
    const enc = new TextEncoder();
    if (global.crypto && global.crypto.subtle) {
      const key = await global.crypto.subtle.importKey(
        'raw',
        enc.encode(secretStr),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign']
      );
      const sig = await global.crypto.subtle.sign('HMAC', key, enc.encode(messageStr));
      return toHex(sig);
    }
    let keyBytes = enc.encode(secretStr);
    if (keyBytes.length > 64) keyBytes = sha256BytesFallback(keyBytes);
    const oPad = new Uint8Array(64);
    const iPad = new Uint8Array(64);
    for (let i = 0; i < 64; i++) {
      const b = i < keyBytes.length ? keyBytes[i] : 0;
      oPad[i] = b ^ 0x5c;
      iPad[i] = b ^ 0x36;
    }
    const msgBytes = enc.encode(messageStr);
    const inner = new Uint8Array(64 + msgBytes.length);
    inner.set(iPad, 0);
    inner.set(msgBytes, 64);
    const innerHash = sha256BytesFallback(inner);
    const outer = new Uint8Array(64 + 32);
    outer.set(oPad, 0);
    outer.set(innerHash, 64);
    return toHex(sha256BytesFallback(outer));
  }

  function constantTimeEqual(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) {
      diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    }
    return diff === 0;
  }

  function waitForBufferedLow(dc) {
    return new Promise((resolve) => {
      if (!dc || dc.readyState !== 'open' || dc.bufferedAmount <= LOW_BUFFERED_THRESHOLD) {
        resolve();
        return;
      }
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        dc.removeEventListener('bufferedamountlow', done);
        dc.removeEventListener('close', done);
        clearTimeout(timer);
        resolve();
      };
      dc.addEventListener('bufferedamountlow', done);
      dc.addEventListener('close', done);
      const timer = setTimeout(done, 4000);
    });
  }

  function createHostSession(roomData, callbacks) {
    const cb = callbacks || {};
    const onStatus = typeof cb.onStatus === 'function' ? cb.onStatus : () => {};
    const onProgress = typeof cb.onProgress === 'function' ? cb.onProgress : () => {};
    const onFilesReceived = typeof cb.onFilesReceived === 'function' ? cb.onFilesReceived : () => {};
    const onExpired = typeof cb.onExpired === 'function' ? cb.onExpired : () => {};

    const iceServers =
      Array.isArray(roomData.ice_servers) && roomData.ice_servers.length > 0
        ? roomData.ice_servers
        : DEFAULT_STUN;

    const localLanIps = Array.isArray(roomData.local_lan_ips)
      ? roomData.local_lan_ips.filter((ip) => typeof ip === 'string' && /^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip))
      : [];

    function buildLanCompanionCandidates(candObj, emittedLanKeys) {
      if (!candObj || typeof candObj.candidate !== 'string' || localLanIps.length === 0) {
        return [];
      }
      const parts = candObj.candidate.trim().split(/\s+/);
      // RFC 5245: candidate:<foundation> <component> <transport> <priority> <address> <port> typ <type> ...
      if (parts.length < 8 || parts[6] !== 'typ' || parts[7] !== 'host') {
        return [];
      }
      const proto = String(parts[2] || '').toLowerCase();
      const addr = String(parts[4] || '');
      const port = String(parts[5] || '');
      if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(addr)) {
        emittedLanKeys.add(`${proto}:${addr}:${port}`);
        return [];
      }
      if (!addr.toLowerCase().endsWith('.local')) {
        return [];
      }
      const out = [];
      const basePrio = parseInt(parts[3], 10) || 2122260223;
      localLanIps.forEach((ip, idx) => {
        const key = `${proto}:${ip}:${port}`;
        if (emittedLanKeys.has(key)) return;
        emittedLanKeys.add(key);
        const clone = parts.slice();
        clone[0] = `${parts[0]}L${idx}`;
        clone[3] = String(Math.max(1, basePrio - (idx + 1)));
        clone[4] = ip;
        out.push({
          candidate: clone.join(' '),
          sdpMid: candObj.sdpMid,
          sdpMLineIndex: candObj.sdpMLineIndex,
          usernameFragment: candObj.usernameFragment,
        });
      });
      return out;
    }

    const filesMap = new Map();
    (Array.isArray(roomData.files) ? roomData.files : []).forEach((f) => {
      filesMap.set(Number(f.paper_id), f);
    });

    let closed = false;
    let ws = null;
    let wsPingTimer = null;
    let pc = null;
    let dc = null;
    let pendingIce = [];
    let hostNonce = '';
    let authenticated = false;
    const peerMdnsCache = new Map();

    const sendQueue = [];
    let sending = false;
    let pendingAckResolve = null;

    let incoming = null;
    let receivedBatch = [];

    function sendWs(obj) {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(obj));
      }
    }

    function sendDcJson(obj) {
      if (dc && dc.readyState === 'open') {
        dc.send(JSON.stringify(obj));
        return true;
      }
      return false;
    }

    function teardownPeer() {
      if (dc) {
        try { dc.close(); } catch (_) {}
        dc = null;
      }
      if (pc) {
        try { pc.close(); } catch (_) {}
        pc = null;
      }
      pendingIce = [];
      authenticated = false;
      hostNonce = '';
      incoming = null;
      if (pendingAckResolve) {
        pendingAckResolve({ ok: false, error: 'closed' });
        pendingAckResolve = null;
      }
    }

    function close() {
      if (closed) return;
      closed = true;
      if (wsPingTimer) {
        clearInterval(wsPingTimer);
        wsPingTimer = null;
      }
      if (ws) {
        try { ws.close(1000, 'host_closed'); } catch (_) {}
        ws = null;
      }
      teardownPeer();
    }

    async function startOffer() {
      if (closed) return;
      teardownPeer();
      onStatus('connecting', '연결 중...');

      const emittedLanKeys = new Set();
      pc = new RTCPeerConnection({ iceServers });
      pc.onicecandidate = (ev) => {
        if (ev.candidate) {
          const candObj = ev.candidate.toJSON();
          sendWs({ t: 'rtc_signal', kind: 'ice', candidate: candObj });
          const companions = buildLanCompanionCandidates(candObj, emittedLanKeys);
          companions.forEach((comp) => {
            sendWs({ t: 'rtc_signal', kind: 'ice', candidate: comp });
          });
        }
      };

      pc.oniceconnectionstatechange = () => {
        if (!pc || closed || authenticated) return;
        const ist = pc.iceConnectionState;
        if (ist === 'checking') {
          onStatus('connecting', '연결 중...');
        } else if (ist === 'failed') {
          onStatus('error', '연결 실패');
        }
      };

      pc.onconnectionstatechange = () => {
        if (!pc || closed) return;
        const st = pc.connectionState;
        if (st === 'connected' && authenticated) {
          onStatus('connected', '연결됨');
        } else if (st === 'failed') {
          onStatus('error', '연결 실패');
        }
      };

      dc = pc.createDataChannel('paperdana-transfer', { ordered: true });
      dc.binaryType = 'arraybuffer';
      dc.bufferedAmountLowThreshold = LOW_BUFFERED_THRESHOLD;

      dc.onopen = () => {
        hostNonce = randomHex(16);
        sendDcJson({ t: 'auth_challenge', nonce: hostNonce });
      };

      dc.onclose = () => {
        if (pendingAckResolve) {
          pendingAckResolve({ ok: false, error: 'disconnected' });
          pendingAckResolve = null;
        }
        if (!closed) {
          onStatus('waiting', '');
        }
      };

      dc.onmessage = (ev) => {
        handleDcMessage(ev.data).catch(() => {});
      };

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      sendWs({ t: 'rtc_signal', kind: 'offer', sdp: pc.localDescription.sdp });
    }

    function fetchResolvedMdnsIps(hostname) {
      const key = String(hostname || '').trim().toLowerCase();
      if (!key || !/^[a-z0-9-]{4,63}\.local$/.test(key)) {
        return Promise.resolve([]);
      }
      if (peerMdnsCache.has(key)) {
        return peerMdnsCache.get(key);
      }
      const p = fetch('/api/transfer/p2p/resolve-mdns', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hostname: key }),
      })
        .then((r) => (r.ok ? r.json() : { ips: [] }))
        .then((d) => (Array.isArray(d && d.ips) ? d.ips.filter((ip) => typeof ip === 'string' && /^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip)) : []))
        .catch(() => []);
      peerMdnsCache.set(key, p);
      return p;
    }

    function maybeInjectResolvedPeerMdnsCandidate(candObj) {
      if (!candObj || typeof candObj.candidate !== 'string') return;
      const parts = candObj.candidate.trim().split(/\s+/);
      if (parts.length < 8 || parts[6] !== 'typ' || parts[7] !== 'host') return;
      const addr = String(parts[4] || '');
      if (!addr.toLowerCase().endsWith('.local')) return;

      const targetPc = pc;
      const basePrio = parseInt(parts[3], 10) || 2122260223;
      fetchResolvedMdnsIps(addr).then((ips) => {
        if (!ips.length || closed || !targetPc || pc !== targetPc) return;
        ips.forEach((ip, idx) => {
          const clone = parts.slice();
          clone[0] = `${parts[0]}R${idx}`;
          clone[3] = String(Math.max(1, basePrio - (idx + 1)));
          clone[4] = ip;
          const rewritten = {
            candidate: clone.join(' '),
            sdpMid: candObj.sdpMid,
            sdpMLineIndex: candObj.sdpMLineIndex,
            usernameFragment: candObj.usernameFragment,
          };
          if (targetPc.remoteDescription) {
            targetPc.addIceCandidate(rewritten).catch(() => {});
          } else {
            pendingIce.push(rewritten);
          }
        });
      });
    }

    async function handleRtcSignal(msg) {
      if (!pc || closed) return;
      if (msg.kind === 'answer' && typeof msg.sdp === 'string') {
        await pc.setRemoteDescription({ type: 'answer', sdp: msg.sdp });
        while (pendingIce.length > 0) {
          const cand = pendingIce.shift();
          try { await pc.addIceCandidate(cand); } catch (_) {}
        }
        // Also resolve any .local host candidates embedded inside the SDP answer
        msg.sdp.split(/\r?\n/).forEach((line) => {
          if (line.startsWith('a=candidate:') && line.includes('.local') && line.includes(' typ host')) {
            maybeInjectResolvedPeerMdnsCandidate({
              candidate: line.slice(2),
              sdpMid: '0',
              sdpMLineIndex: 0,
            });
          }
        });
      } else if (msg.kind === 'ice' && msg.candidate) {
        if (pc.remoteDescription) {
          try { await pc.addIceCandidate(msg.candidate); } catch (_) {}
        } else {
          pendingIce.push(msg.candidate);
        }
        maybeInjectResolvedPeerMdnsCandidate(msg.candidate);
      }
    }

    async function handleDcMessage(data) {
      if (typeof data === 'string') {
        let msg;
        try {
          msg = JSON.parse(data);
        } catch (_) {
          return;
        }
        if (!msg || typeof msg !== 'object') return;

        if (msg.t === 'auth_response') {
          const expected = await hmacSha256Hex(roomData.secret, `peer:${hostNonce}`);
          if (!constantTimeEqual(String(msg.hmac || ''), expected)) {
            teardownPeer();
            onStatus('error', '보안 키가 일치하지 않아 연결을 차단했습니다.');
            return;
          }
          authenticated = true;
          const hostHmac = await hmacSha256Hex(roomData.secret, `host:${String(msg.peerNonce || '')}`);
          sendDcJson({
            t: 'auth_ok',
            hmac: hostHmac,
            mode: roomData.mode || 'send',
            bundleLabel: roomData.bundle_label || '',
            allowUpload: roomData.allow_upload !== false,
            files: Array.isArray(roomData.files) ? roomData.files : [],
          });
          onStatus('connected', '연결됨');
          return;
        }

        if (!authenticated) return;

        if (msg.t === 'file_req') {
          const pid = Number(msg.paperId);
          if (!filesMap.has(pid)) {
            sendDcJson({ t: 'file_error', paperId: pid, message: '허용되지 않은 논문입니다.' });
            return;
          }
          if (!sendQueue.includes(pid)) {
            sendQueue.push(pid);
          }
          pumpSendQueue();
          return;
        }

        if (msg.t === 'file_ack') {
          if (pendingAckResolve) {
            const r = pendingAckResolve;
            pendingAckResolve = null;
            r({ ok: Boolean(msg.ok), error: msg.error || '' });
          }
          return;
        }

        if (msg.t === 'file_start') {
          const size = Number(msg.size || 0);
          if (size <= 0 || size > MAX_FILE_BYTES) {
            sendDcJson({ t: 'file_ack', transferId: msg.transferId, ok: false, error: 'file_too_large' });
            return;
          }
          incoming = {
            transferId: String(msg.transferId || ''),
            filename: String(msg.filename || 'annotated.pdf'),
            size,
            sha256: String(msg.sha256 || ''),
            chunks: [],
            received: 0,
            lastPct: -1,
          };
          onProgress({
            direction: 'receive',
            filename: incoming.filename,
            percent: 0,
            loaded: 0,
            total: size,
          });
          return;
        }

        if (msg.t === 'file_end') {
          const inc = incoming;
          if (!inc || inc.transferId !== msg.transferId) return;
          incoming = null;
          const blob = new Blob(inc.chunks, { type: 'application/pdf' });
          inc.chunks = [];
          let verified = true;
          if (inc.sha256) {
            try {
              const buf = await blob.arrayBuffer();
              const actual = await sha256Hex(buf);
              if (!constantTimeEqual(actual, inc.sha256.toLowerCase())) {
                verified = false;
              }
            } catch (_) {
              verified = false;
            }
          }
          sendDcJson({
            t: 'file_ack',
            transferId: inc.transferId,
            ok: verified,
            error: verified ? '' : 'checksum_mismatch',
          });
          if (verified) {
            const fileObj = new File([blob], inc.filename, { type: 'application/pdf' });
            receivedBatch.push(fileObj);
            onProgress({
              direction: 'receive',
              filename: inc.filename,
              percent: 100,
              loaded: inc.size,
              total: inc.size,
            });
          }
          return;
        }

        if (msg.t === 'upload_batch_done') {
          if (receivedBatch.length > 0) {
            const filesToProcess = receivedBatch.splice(0, receivedBatch.length);
            onFilesReceived(filesToProcess, (count) => {
              sendDcJson({ t: 'reimport_ready', count: Number(count || filesToProcess.length) });
            });
          }
          return;
        }
        return;
      }

      // Binary chunk from peer
      if (!authenticated || !incoming) return;
      const chunkBuf = data instanceof ArrayBuffer ? data : await data.arrayBuffer();
      incoming.chunks.push(chunkBuf);
      incoming.received += chunkBuf.byteLength;
      const pct = Math.min(99, Math.round((incoming.received / Math.max(1, incoming.size)) * 100));
      if (pct !== incoming.lastPct) {
        incoming.lastPct = pct;
        onProgress({
          direction: 'receive',
          filename: incoming.filename,
          percent: pct,
          loaded: incoming.received,
          total: incoming.size,
        });
      }
    }

    async function sendOnePaper(paperId) {
      const meta = filesMap.get(paperId);
      if (!meta || !dc || dc.readyState !== 'open') return;
      if (Number(meta.file_size || 0) > MAX_FILE_BYTES) {
        sendDcJson({ t: 'file_error', paperId, message: '200MB를 초과하는 PDF는 P2P 전송할 수 없습니다.' });
        return;
      }

      onProgress({
        direction: 'send',
        filename: meta.filename,
        percent: 0,
        loaded: 0,
        total: Number(meta.file_size || 0),
      });

      const fileUrl =
        global.PaperdanaCore && typeof global.PaperdanaCore.withLibParam === 'function'
          ? global.PaperdanaCore.withLibParam(`/api/transfer/p2p/files/${paperId}`)
          : `/api/transfer/p2p/files/${paperId}`;
      const resp = await fetch(fileUrl);
      if (!resp.ok) {
        sendDcJson({ t: 'file_error', paperId, message: 'PC에서 PDF를 불러오지 못했습니다.' });
        return;
      }
      const fullBuf = await resp.arrayBuffer();
      const digest = await sha256Hex(fullBuf);
      const transferId = randomHex(8);

      const ackPromise = new Promise((resolve) => {
        pendingAckResolve = resolve;
      });

      sendDcJson({
        t: 'file_start',
        transferId,
        direction: 'to_peer',
        paperId,
        filename: meta.filename,
        size: fullBuf.byteLength,
        sha256: digest,
      });

      let offset = 0;
      let lastPct = -1;
      while (offset < fullBuf.byteLength) {
        if (!dc || dc.readyState !== 'open' || closed) {
          throw new Error('disconnected');
        }
        if (dc.bufferedAmount > MAX_BUFFERED_AMOUNT) {
          await waitForBufferedLow(dc);
        }
        const end = Math.min(offset + CHUNK_SIZE, fullBuf.byteLength);
        dc.send(fullBuf.slice(offset, end));
        offset = end;
        const pct = Math.min(99, Math.round((offset / fullBuf.byteLength) * 100));
        if (pct !== lastPct) {
          lastPct = pct;
          onProgress({
            direction: 'send',
            filename: meta.filename,
            percent: pct,
            loaded: offset,
            total: fullBuf.byteLength,
          });
        }
      }

      sendDcJson({ t: 'file_end', transferId });
      await ackPromise;
      onProgress({
        direction: 'send',
        filename: meta.filename,
        percent: 100,
        loaded: fullBuf.byteLength,
        total: fullBuf.byteLength,
      });
    }

    async function pumpSendQueue() {
      if (sending) return;
      sending = true;
      try {
        while (sendQueue.length > 0 && !closed) {
          const pid = sendQueue.shift();
          try {
            await sendOnePaper(pid);
          } catch (_) {
            sendDcJson({ t: 'file_error', paperId: pid, message: '전송 중 오류가 발생했습니다.' });
          }
        }
      } finally {
        sending = false;
      }
    }

    // Open same-origin WS proxy to local FastAPI
    const proto = global.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${global.location.host}/api/transfer/p2p/ws/${encodeURIComponent(roomData.room_id)}?token=${encodeURIComponent(roomData.host_token)}`;
    onStatus('waiting', '');

    ws = new WebSocket(wsUrl);
    ws.onopen = () => {
      wsPingTimer = setInterval(() => {
        sendWs({ t: 'ping' });
      }, 25000);
    };

    ws.onmessage = (ev) => {
      let msg;
      try {
        msg = JSON.parse(String(ev.data || ''));
      } catch (_) {
        return;
      }
      if (!msg || typeof msg !== 'object') return;

      if (msg.t === 'ready') {
        if (msg.peerConnected) {
          startOffer().catch(() => {});
        }
      } else if (msg.t === 'peer_joined') {
        startOffer().catch(() => {});
      } else if (msg.t === 'peer_left') {
        if (!closed) {
          onStatus('waiting', '');
        }
      } else if (msg.t === 'rtc_signal') {
        handleRtcSignal(msg).catch(() => {});
      } else if (msg.t === 'room_expired') {
        onExpired();
        close();
      }
    };

    ws.onclose = (ev) => {
      if (wsPingTimer) {
        clearInterval(wsPingTimer);
        wsPingTimer = null;
      }
      if (closed) return;
      if (ev.code === 4010) {
        onExpired();
      } else if (!authenticated) {
        onExpired('연결이 끊겼습니다');
      }
    };

    return {
      close,
      isAuthenticated: () => authenticated,
    };
  }

  global.PaperdanaP2PTransfer = {
    createHostSession,
  };
})(window);
