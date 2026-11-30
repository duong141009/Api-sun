const WebSocket = require('ws');
const express = require('express');
const cors = require('cors');
const axios = require('axios');

const app = express();
app.use(cors());
const PORT = process.env.PORT || 5000;

// === Biến lưu trạng thái ===
let currentData = {
  "Phiên": null,
  "xúc xắc 1": null,
  "xúc xắc 2": null,
  "xúc xắc 3": null,
  "kết quả": "",
  "pattren": "",
  "số tài số xỉu trong 100 phiên": "",
  "phiên tiếp theo": null,
  "id": "Dwong1410"
};
let id_phien_chua_co_kq = null;
let patternHistory = []; // Lưu dãy T/X gần nhất
let fullHistory = []; // Lưu danh sách toàn bộ phiên tối đa 300

// Thông tin Token & Chữ ký
let currentWsToken = null;
let currentSignature = null;
let currentUsername = "SC_tool2m";
let currentUserId = "2940079e-ceb2-448b-9c9b-7848c83cd4d3";
let currentIpAddress = null;
let currentTimestamp = Date.now();
let activeWsUrl = 'wss://websocket.azhkthg1.net/websocket';
let activeOrigin = 'https://web.sunwin.lotto';

function buildMessagesToSend(wsToken, signature, username, userId, ipAddress, timestamp) {
  return [
    [1, "MiniGame", username, "Dwong1410", {
      "info": JSON.stringify({
        "ipAddress": ipAddress,
        "wsToken": wsToken,
        "userId": userId,
        "username": username,
        "timestamp": timestamp
      }),
      "signature": signature
    }],
    [6, "MiniGame", "taixiuPlugin", { cmd: 1005 }],
    [6, "MiniGame", "lobbyPlugin", { cmd: 10001 }]
  ];
}

let messagesToSend = [];

// Danh sách các cổng API dự phòng của SunWin
const API_CANDIDATES = [
  {
    apiUrl: 'https://api1.azhkthg1.net/id',
    wsUrl: 'wss://websocket.azhkthg1.net/websocket',
    origin: 'https://web.sunwin.lotto'
  },
  {
    apiUrl: 'https://api1.azhkthg1.net/id',
    wsUrl: 'wss://websocket.azhkthg1.net/websocket',
    origin: 'https://web.sunwin.lt'
  },
  {
    apiUrl: 'https://api.azhkthg1.com/id',
    wsUrl: 'wss://websocket.azhkthg1.com/websocket',
    origin: 'https://web.sunwin.lotto'
  },
  {
    apiUrl: 'https://api100.azhkthg1.net/id',
    wsUrl: 'wss://websocket.azhkthg1.net/websocket',
    origin: 'https://web.sunwin.lotto'
  }
];

async function fetchNewToken() {
  for (const item of API_CANDIDATES) {
    try {
      console.log(`[🔄] Đang thử lấy Token qua: ${item.apiUrl} (Origin: ${item.origin})...`);
      const response = await axios.post(
        item.apiUrl,
        {
          "command": "loginToken",
          "deviceId": "cYIQDLu11FfND1ot0JRg",
          "hash": "b52c64a8cbeebd30642eaa5ffc1c99a4",
          "platformId": 4,
          "refreshToken": "599b798417b341c08829432a3f6371dd.df5fde11c1b243c2ab2f384b4736f57f",
          "timestamp": "1796023096094"
        },
        {
          headers: {
            'authorization': 'df2c54b2fb024645b7e9a87dc6a4ba9c',
            'content-type': 'application/json; charset=UTF-8',
            'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36',
            'origin': item.origin,
            'referer': `${item.origin}/`
          },
          timeout: 7000
        }
      );

      if (response.data && response.data.data && response.data.data.wsToken) {
        const authData = response.data.data;
        currentWsToken = authData.wsToken;
        currentSignature = authData.signature;
        currentUsername = authData.username || "SC_tool2m";
        currentUserId = authData.userId;
        currentIpAddress = authData.ipAddress || (authData.info && authData.info.ipAddress);

        const infoObj = JSON.parse(Buffer.from(currentWsToken.split('.')[1], 'base64').toString('utf8'));
        currentTimestamp = infoObj.timestamp || Date.now();

        activeWsUrl = item.wsUrl;
        activeOrigin = item.origin;

        messagesToSend = buildMessagesToSend(currentWsToken, currentSignature, currentUsername, currentUserId, currentIpAddress, currentTimestamp);

        console.log(`[✅] Lấy token thành công qua ${item.apiUrl}! IP cấp: ${currentIpAddress}`);
        return currentWsToken;
      }
    } catch (error) {
      const status = error.response ? error.response.status : error.message;
      console.error(`[⚠️] Cổng ${item.apiUrl} thất bại (${status})`);
    }
  }

  console.error('[❌] Tất cả các cổng API đều bị lỗi.');
  return null;
}

// === WebSocket ===
let ws = null;
let pingInterval = null;
let reconnectTimeout = null;
let isManuallyClosed = false;

function duDoanTiepTheo(pattern) {
  if (pattern.length < 6) return "?";

  const last3 = pattern.slice(-3).join('');
  const last4 = pattern.slice(-4).join('');

  const count = pattern.join('').split(last3).length - 1;
  if (count >= 2) return last3[0];

  const count4 = pattern.join('').split(last4).length - 1;
  if (count4 >= 2) return last4[0];

  return "?";
}

async function connectWebSocket() {
  let token = currentWsToken;
  if (!token) {
    token = await fetchNewToken();
  }
  if (!token) {
    console.log('[⏳] Chờ 5 giây rồi thử lấy Token lại...');
    setTimeout(connectWebSocket, 5000);
    return;
  }

  ws = new WebSocket(
    `${activeWsUrl}?token=${token}`,
    {
      headers: {
        "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36",
        "Origin": activeOrigin
      }
    }
  );

  ws.on('open', () => {
    console.log('[✅] Đã kết nối WebSocket');
    messagesToSend.forEach((msg, i) => {
      setTimeout(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify(msg));
        }
      }, i * 600);
    });

    pingInterval = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.ping();
      }
    }, 15000);
  });

  ws.on('pong', () => {
    console.log('[📶] Ping OK');
  });

  ws.on('message', (message) => {
    try {
      const data = JSON.parse(message);
      if (Array.isArray(data) && typeof data[1] === 'object') {
        const cmd = data[1].cmd;

        if (cmd === 1008 && data[1].sid) {
          id_phien_chua_co_kq = data[1].sid;
        }

        if (cmd === 1003 && data[1].gBB) {
          const { d1, d2, d3 } = data[1];
          const total = d1 + d2 + d3;
          const result = total > 10 ? "T" : "X";

          patternHistory.push(result);
          if (patternHistory.length > 300) patternHistory.shift();

          const last100 = patternHistory.slice(-100);
          const soTai = last100.filter(x => x === 'T').length;
          const soXiu = last100.filter(x => x === 'X').length;

          currentData = {
            "Phiên trước": id_phien_chua_co_kq,
            "xúc xắc 1": d1,
            "xúc xắc 2": d2,
            "xúc xắc 3": d3,
            "kết quả": result === 'T' ? "Tài" : "Xỉu",
            "pattren": patternHistory.join(''),
            "số tài số xỉu trong 100 phiên": `Tài: ${soTai}, Xỉu: ${soXiu}`,
            "phiên hiện tại": Number(id_phien_chua_co_kq) + 1,
            "id": "Dwong1410"
          };

          fullHistory.unshift(currentData);
          if (fullHistory.length > 300) fullHistory.pop();

          console.log(`\n==============================================`);
          console.log(`🎲 TÀI XỈU - PHIÊN: ${id_phien_chua_co_kq}`);
          console.log(`🎲 KẾT QUẢ: ${d1} - ${d2} - ${d3}  =>  Tổng: ${total} (${result === 'T' ? 'TÀI' : 'XỈU'})`);
          console.log(`📊 THỐNG KÊ 100 PHIÊN GẦN NHẤT: Tài: ${soTai} | Xỉu: ${soXiu}`);
          console.log(`==============================================\n`);
          id_phien_chua_co_kq = null;
        }
      }
    } catch (e) {
      console.error('[❌] Lỗi xử lý:', e.message);
    }
  });

  ws.on('close', () => {
    console.log('[🔌] Mất kết nối WebSocket. Đang bắt đầu lấy Token khởi động lại...');
    clearInterval(pingInterval);
    if (!isManuallyClosed) {
      // Thay vì reconnect chay, nó sẽ gọi lại hàm connectWebSocket (bên trong sẽ sinh token mới)
      reconnectTimeout = setTimeout(connectWebSocket, 3000);
    }
  });

  ws.on('error', (err) => {
    console.error('[⚠️] WebSocket lỗi:', err.message);
    // Có thể mất kết nối ngay sau lỗi này, close() event sẽ được kích hoạt để reconnect
  });
}

// === API ===
app.get('/taixiu', (req, res) => {
  res.json(currentData);
});

app.get('/history', (req, res) => {
  let limit = parseInt(req.query.limit) || fullHistory.length;
  if (limit > 300) limit = 300;
  if (limit < 1) limit = 1;
  res.json(fullHistory.slice(0, limit));
});

app.get('/', (req, res) => {
  res.send(`<h2>🎯 SunWin Tài Xỉu</h2><p><a href="/taixiu">Xem JSON kết quả</a></p><p><a href="/test-all">Kiểm tra kết nối các cổng Sunwin</a></p>`);
});

app.get('/test-all', async (req, res) => {
  const results = {};
  for (const item of API_CANDIDATES) {
    const key = `${item.apiUrl} | ${item.origin}`;
    try {
      const r = await axios.post(item.apiUrl, {
        command: "loginToken",
        deviceId: "cYIQDLu11FfND1ot0JRg",
        hash: "b52c64a8cbeebd30642eaa5ffc1c99a4",
        platformId: 4,
        refreshToken: "599b798417b341c08829432a3f6371dd.df5fde11c1b243c2ab2f384b4736f57f",
        timestamp: "1796023096094"
      }, {
        headers: {
          'authorization': 'df2c54b2fb024645b7e9a87dc6a4ba9c',
          'content-type': 'application/json; charset=UTF-8',
          'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36',
          'origin': item.origin,
          'referer': `${item.origin}/`
        },
        timeout: 5000
      });
      results[key] = { ok: true, status: r.status, msg: r.data?.data?.message || 'Thành công' };
    } catch (e) {
      results[key] = { ok: false, status: e.response?.status, error: e.message };
    }
  }
  res.json(results);
});

// === Khởi động server ===
app.listen(PORT, () => {
  console.log(`[🌐] Server đang chạy tại http://localhost:${PORT}`);
  connectWebSocket();

  // Tự ping để chống ngủ (Render)
  const RENDER_EXTERNAL_URL = process.env.RENDER_EXTERNAL_URL;
  if (RENDER_EXTERNAL_URL) {
    setInterval(() => {
      axios.get(RENDER_EXTERNAL_URL)
        .then(() => console.log('[📡] Tự ping duy trì server thành công'))
        .catch(err => console.error('[⚠️] Lỗi tự ping:', err.message));
    }, 5 * 60 * 1000); // 5 phút/lần
  } else {
    console.log('[ℹ️] Lưu ý: Hãy cấu hình RENDER_EXTERNAL_URL trong Dashboard Render để server không bị ngủ.');
  }
});
