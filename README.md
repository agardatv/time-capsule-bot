# Time Capsule Bot v3.2 (Node.js + MongoDB)

## Ishga tushirish
1. Eski `node_modules` va `package-lock.json` ni o'chirib, paketlarni o'rnating:
   ```bash
   npm install
   ```
2. `.env` faylida `MONGO_URI` qatoriga MongoDB Atlas ulanish havolangizni yozing.
3. Botni ishga tushiring:
   ```bash
   npm start
   ```

## HTTP Health-Check Porti
- Bot `0.0.0.0:${PORT}` (standart `3000`) portida HTTP server ochadi.
- `/` — oddiy matnli holat javobi.
- `/health` — JSON formatidagi holat (`status`, `botReady`, `uptime`).
