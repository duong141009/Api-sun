const express = require('express');
const cors = require('cors');
const axios = require('axios');
const { getCurrentData, getHistory, startConnection } = require('./logic');

const app = express();
app.use(cors());
const PORT = process.env.PORT || 5000;

app.get('/taixiu', (req, res) => {
  res.json(getCurrentData());
});

app.get('/history', (req, res) => {
  res.json(getHistory(req.query.limit));
});

app.get('/', (req, res) => {
  res.send('<h2>🎯 SunWin Tài Xỉu</h2><p><a href="/taixiu">Xem JSON kết quả</a></p>');
});

app.listen(PORT, () => {
  console.log(`[🌐] Server đang chạy tại http://localhost:${PORT}`);
  startConnection();

  const renderExternalUrl = process.env.RENDER_EXTERNAL_URL;
  if (renderExternalUrl) {
    setInterval(() => {
      axios
        .get(renderExternalUrl)
        .then(() => console.log('[📡] Tự ping duy trì server thành công'))
        .catch((err) => console.error('[⚠️] Lỗi tự ping:', err.message));
    }, 5 * 60 * 1000);
  } else {
    console.log('[ℹ️] Lưu ý: Hãy cấu hình RENDER_EXTERNAL_URL trong Dashboard Render để server không bị ngủ.');
  }
});
