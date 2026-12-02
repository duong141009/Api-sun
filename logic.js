const WebSocket = require('ws');
const axios = require('axios');

const API_URL = process.env.SUNWIN_API_URL || 'https://api.azhkthg1.net/id';
const WS_URL = process.env.SUNWIN_WS_URL || 'wss://websocket.azhkthg1.net/websocket';
const ORIGIN = process.env.SUNWIN_ORIGIN || 'https://web.sunwin.lotto';
const USER_AGENT =
  process.env.SUNWIN_USER_AGENT ||
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36';
const CLIENT_TAG = process.env.SUNWIN_CLIENT_ID || 'Dwong1410';

const LOGIN_AUTH_HEADER = process.env.SUNWIN_AUTH_HEADER || '';
const LOGIN_PAYLOAD = {
  command: 'loginToken',
  deviceId: process.env.SUNWIN_DEVICE_ID || 'JtQKdxr02J06aG2QGD24',
  hash: process.env.SUNWIN_HASH || 'f9480aa97755b82d9780794e79e86b78',
  platformId: Number(process.env.SUNWIN_PLATFORM_ID || 4),
  refreshToken:
    process.env.SUNWIN_REFRESH_TOKEN ||
    '085e39b89b744554816aa6e17aed964d.b334c576a28845109ada35197a06a694',
  timestamp: String(process.env.SUNWIN_TIMESTAMP || '1796203625668')
};

const MAX_HISTORY = 300;
const RETRY_DELAY_MS = 5000;
const AUTH_EXPIRED_RETRY_MS = 60000;
const SYNC_COOLDOWN_MS = 5000;

const DEFAULT_CURRENT_DATA = {
  'Phiên trước': null,
  'xúc xắc 1': null,
  'xúc xắc 2': null,
  'xúc xắc 3': null,
  'kết quả': '',
  'pattren': '',
  'số tài số xỉu trong 100 phiên': '',
  'phiên hiện tại': null,
  'id': CLIENT_TAG
};

// === Biến lưu trạng thái ===
let currentData = { ...DEFAULT_CURRENT_DATA };

let idPhienChuaCoKq = null;
let rawSessions = []; // Lưu { sid, d1, d2, d3 } tăng dần theo sid (tối đa MAX_HISTORY)
let patternHistory = []; // Lưu dãy T/X gần nhất (tối đa MAX_HISTORY)
let fullHistory = []; // Lưu danh sách toàn bộ phiên mới nhất trước (tối đa MAX_HISTORY)
let messagesToSend = [];

let ws = null;
let pingInterval = null;
let reconnectTimeout = null;
let lastSyncRequestAt = 0;

function buildLoginRequest() {
  if (process.env.SUNWIN_LOGIN_PAYLOAD) {
    return {
      authHeader: LOGIN_AUTH_HEADER,
      payload: JSON.parse(process.env.SUNWIN_LOGIN_PAYLOAD)
    };
  }

  return {
    authHeader: LOGIN_AUTH_HEADER,
    payload: LOGIN_PAYLOAD
  };
}

function parseTokenTimestamp(wsToken) {
  try {
    const parts = wsToken.split('.');
    if (parts.length >= 2) {
      const infoObj = JSON.parse(Buffer.from(parts[1], 'base64').toString('utf8'));
      if (infoObj && infoObj.timestamp) {
        return infoObj.timestamp;
      }
    }
  } catch {
    // Fallback sang Date.now() nếu wsToken không phải JWT chuẩn
  }
  return Date.now();
}

async function fetchNewToken() {
  let loginReq;
  try {
    loginReq = buildLoginRequest();
  } catch (err) {
    console.error('[❌] SUNWIN_LOGIN_PAYLOAD không phải JSON hợp lệ:', err.message);
    return { wsToken: null, authExpired: true };
  }

  if (!loginReq) {
    console.error(
      '[❌] Thiếu cấu hình đăng nhập (.env). Cần SUNWIN_LOGIN_PAYLOAD (hoặc SUNWIN_DEVICE_ID, SUNWIN_HASH, SUNWIN_REFRESH_TOKEN, SUNWIN_TIMESTAMP).'
    );
    return { wsToken: null, authExpired: true };
  }

  try {
    console.log('[🔄] Đang lấy Token mới từ Sunwin...');
    const headers = {
      'content-type': 'application/json; charset=UTF-8',
      'user-agent': USER_AGENT,
      origin: ORIGIN,
      referer: `${ORIGIN}/`
    };
    if (loginReq.authHeader) {
      headers.authorization = loginReq.authHeader;
    }

    const response = await axios.post(API_URL, loginReq.payload, {
      timeout: 15000,
      headers
    });

    const authData = response.data && response.data.data;
    if (authData && authData.wsToken) {
      const info = authData.info || {};
      const wsToken = authData.wsToken;
      const username = authData.username || info.username || 'SC_tool1m';
      const userId = authData.userId || info.userId;
      const ipAddress = authData.ipAddress || info.ipAddress;
      const timestamp = parseTokenTimestamp(wsToken);

      messagesToSend = [
        [
          1,
          'MiniGame',
          username,
          CLIENT_TAG,
          {
            info: JSON.stringify({
              ipAddress,
              wsToken,
              userId,
              username,
              timestamp
            }),
            signature: authData.signature
          }
        ],
        [6, 'MiniGame', 'taixiuPlugin', { cmd: 1005 }],
        [6, 'MiniGame', 'lobbyPlugin', { cmd: 10001 }]
      ];

      console.log('[✅] Đã lấy token mới thành công!');
      return { wsToken, authExpired: false };
    }

    const msg = authData && authData.message ? authData.message : '';
    const authExpired = response.data?.status === 1000 || msg.includes('đăng nhập lại');
    console.error('[❌] Đăng nhập thất bại, không lấy được Token:', response.data);
    return { wsToken: null, authExpired };
  } catch (error) {
    const status = error.response?.status;
    const serverHeader = error.response?.headers?.server;
    const body = error.response?.data;
    const bodyPreview =
      typeof body === 'string'
        ? body.replace(/\s+/g, ' ').slice(0, 160)
        : body
          ? JSON.stringify(body).slice(0, 160)
          : '';
    console.error(
      `[❌] Lỗi khi gọi API báo danh: ${error.message}` +
        (status ? ` (HTTP ${status}${serverHeader ? `, server: ${serverHeader}` : ''})` : '') +
        (bodyPreview ? ` -> ${bodyPreview}` : '')
    );
    return { wsToken: null, authExpired: status === 403 };
  }
}

function scheduleReconnect(delayMs) {
  if (reconnectTimeout) {
    clearTimeout(reconnectTimeout);
  }
  reconnectTimeout = setTimeout(() => {
    reconnectTimeout = null;
    connectWebSocket();
  }, delayMs);
}

function rebuildHistory() {
  const nextPattern = [];
  const nextFullHistory = [];

  for (const s of rawSessions) {
    const total = s.d1 + s.d2 + s.d3;
    const result = total > 10 ? 'T' : 'X';

    nextPattern.push(result);
    const last100 = nextPattern.slice(-100);
    const soTai = last100.filter((x) => x === 'T').length;
    const soXiu = last100.filter((x) => x === 'X').length;

    nextFullHistory.unshift({
      'Phiên trước': s.sid,
      'xúc xắc 1': s.d1,
      'xúc xắc 2': s.d2,
      'xúc xắc 3': s.d3,
      'kết quả': result === 'T' ? 'Tài' : 'Xỉu',
      'pattren': nextPattern.join(''),
      'số tài số xỉu trong 100 phiên': `Tài: ${soTai}, Xỉu: ${soXiu}`,
      'phiên hiện tại': Number(s.sid) + 1,
      'id': CLIENT_TAG
    });
  }

  patternHistory = nextPattern;
  fullHistory = nextFullHistory;
  currentData = fullHistory[0] || { ...DEFAULT_CURRENT_DATA };
}

function mergeSessions(items) {
  const existingSids = new Set(rawSessions.map((s) => s.sid));
  const minStoredSid = rawSessions.length >= MAX_HISTORY ? rawSessions[0].sid : null;
  let addedCount = 0;

  for (const item of items) {
    if (item.sid == null || item.d1 == null || item.d2 == null || item.d3 == null) continue;
    const sid = Number(item.sid);
    if (!Number.isFinite(sid) || existingSids.has(sid)) continue;
    if (minStoredSid !== null && sid <= minStoredSid) continue;

    existingSids.add(sid);
    rawSessions.push({ sid, d1: Number(item.d1), d2: Number(item.d2), d3: Number(item.d3) });
    addedCount++;
  }

  if (addedCount > 0) {
    rawSessions.sort((a, b) => a.sid - b.sid);
    if (rawSessions.length > MAX_HISTORY) {
      rawSessions = rawSessions.slice(-MAX_HISTORY);
    }
    rebuildHistory();
  }

  return addedCount;
}

function getLatestSid() {
  return rawSessions.length > 0 ? rawSessions[rawSessions.length - 1].sid : null;
}

function requestHistorySync(reason) {
  const now = Date.now();
  if (now - lastSyncRequestAt < SYNC_COOLDOWN_MS) return;
  if (!ws || ws.readyState !== WebSocket.OPEN) return;

  lastSyncRequestAt = now;
  console.log(`[🔄] Phát hiện thiếu phiên (${reason}), đang gọi cmd 1005 để tự bù lịch sử...`);
  ws.send(JSON.stringify([6, 'MiniGame', 'taixiuPlugin', { cmd: 1005 }]));
}

function handleWsMessage(message) {
  try {
    const data = JSON.parse(message);
    if (!Array.isArray(data) || typeof data[1] !== 'object' || data[1] === null) {
      return;
    }

    const payload = data[1];
    const cmd = payload.cmd;

    if (cmd === 1005) {
      if (payload.sid) {
        idPhienChuaCoKq = Number(payload.sid);
      }
      if (Array.isArray(payload.htr) && payload.htr.length > 0) {
        const hadHistory = rawSessions.length > 0;
        const addedCount = mergeSessions(payload.htr);

        if (addedCount > 0) {
          if (hadHistory) {
            console.log(`[🩹] Đã tự bù ${addedCount} phiên bị thiếu từ lịch sử (mới nhất: #${currentData['Phiên trước']}, tổng lưu: ${fullHistory.length})`);
          } else {
            console.log(`[📜] Đã nạp ${addedCount} phiên lịch sử cũ (mới nhất: #${currentData['Phiên trước']}, tổng lưu: ${fullHistory.length})`);
          }
        }
      }
      return;
    }

    if (cmd === 1008 && payload.sid) {
      const nextSid = Number(payload.sid);
      idPhienChuaCoKq = nextSid;

      const latestSid = getLatestSid();
      if (latestSid !== null && nextSid > latestSid + 1) {
        requestHistorySync(`thiếu #${latestSid + 1}..#${nextSid - 1}`);
      }
      return;
    }

    if (cmd === 1003 && payload.gBB) {
      const { d1, d2, d3 } = payload;
      const rawSid = idPhienChuaCoKq ?? payload.sid ?? null;

      if (rawSid === null) {
        requestHistorySync('chưa nhận được mã phiên từ cmd 1008');
        return;
      }

      const sessionId = Number(rawSid);
      const prevLatestSid = getLatestSid();
      const added = mergeSessions([{ sid: sessionId, d1, d2, d3 }]);

      if (added > 0) {
        const entry = fullHistory.find((item) => item['Phiên trước'] === sessionId) || currentData;
        const total = d1 + d2 + d3;
        console.log('\n==============================================');
        console.log(`🎲 TÀI XỈU - PHIÊN: ${sessionId}`);
        console.log(`🎲 KẾT QUẢ: ${d1} - ${d2} - ${d3}  =>  Tổng: ${total} (${total > 10 ? 'TÀI' : 'XỈU'})`);
        console.log(`📊 THỐNG KÊ 100 PHIÊN GẦN NHẤT: ${entry['số tài số xỉu trong 100 phiên']}`);
        console.log('==============================================\n');
      }

      if (prevLatestSid !== null && sessionId > prevLatestSid + 1) {
        requestHistorySync(`thiếu #${prevLatestSid + 1}..#${sessionId - 1}`);
      }

      idPhienChuaCoKq = null;
    }
  } catch (e) {
    console.error('[❌] Lỗi xử lý:', e.message);
  }
}

async function connectWebSocket() {
  const { wsToken, authExpired } = await fetchNewToken();
  if (!wsToken) {
    const delay = authExpired ? AUTH_EXPIRED_RETRY_MS : RETRY_DELAY_MS;
    if (authExpired) {
      console.log(`[⏳] Phiên đăng nhập hết hạn hoặc thiếu cấu hình. Thử lại sau ${delay / 1000}s...`);
    } else {
      console.log(`[⏳] Chờ ${delay / 1000} giây rồi thử lấy Token lại...`);
    }
    scheduleReconnect(delay);
    return;
  }

  ws = new WebSocket(`${WS_URL}?token=${encodeURIComponent(wsToken)}`, {
    family: 4,
    handshakeTimeout: 15000,
    headers: {
      'User-Agent': USER_AGENT,
      Origin: ORIGIN
    }
  });

  ws.on('open', () => {
    console.log('[✅] Đã kết nối WebSocket');
    messagesToSend.forEach((msg, i) => {
      setTimeout(() => {
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify(msg));
        }
      }, i * 600);
    });

    if (pingInterval) clearInterval(pingInterval);
    pingInterval = setInterval(() => {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.ping();
      }
    }, 15000);
  });

  ws.on('pong', () => {
    console.log('[📶] Ping OK');
  });

  ws.on('message', handleWsMessage);

  ws.on('close', () => {
    console.log('[🔌] Mất kết nối WebSocket. Đang bắt đầu lấy Token khởi động lại...');
    idPhienChuaCoKq = null;
    if (pingInterval) {
      clearInterval(pingInterval);
      pingInterval = null;
    }
    scheduleReconnect(3000);
  });

  ws.on('error', (err) => {
    console.error('[⚠️] WebSocket lỗi:', err.message);
  });
}

module.exports = {
  getCurrentData: () => currentData,
  getHistory: (limitStr) => {
    let limit = parseInt(limitStr, 10) || fullHistory.length;
    if (limit > 300) limit = 300;
    if (limit < 1) limit = 1;
    return fullHistory.slice(0, limit);
  },
  startConnection: () => {
    console.log('[🌐] Khởi tạo kết nối SunWin...');
    connectWebSocket();
  }
};
