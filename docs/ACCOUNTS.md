# 帳號與連線

入口：底部「設定」→「帳號與連線」。LIDO 與 ELB 分開更新。

1. 先在官方系統變更密碼。
2. 輸入上次儲存在 Kneeboard 的舊密碼、新帳密與確認密碼；帳號留空會沿用目前帳號。
3. 按「驗證並儲存」。後端先驗證舊密碼，再以新帳密登入官方服務並做唯讀查詢。驗證成功才儲存。
4. 成功後目前裝置直接使用新 session；其他裝置按「重新連線」。

此功能不會變更官方密碼。若網路在送出後中斷，結果可能尚未確認，請先重新連線確認，不要把逾時當作未儲存。忘記上次儲存的密碼時需維護者協助，沒有公開的略過驗證或重設入口。

## 儲存與驗證

- 原本的 Worker secrets `LIDO_USER` / `LIDO_PASS`、`ELB_USER` / `ELB_PASS` 是初始值。
- 第一次透過設定頁成功儲存後，以 `ACCOUNT_VAULT` Durable Object 的記錄為準；不會再使用該服務舊的環境預設值。
- 帳密以 AES-256-GCM 加密，使用獨立的 `ACCOUNT_ENCRYPTION_KEY`，每筆使用隨機 IV，AAD 綁定格式版本與服務名稱。
- Durable Object 強一致讀取、交易式版本比對避免同時更新覆寫。驗證失敗、版本衝突或儲存失敗不會回報成功。
- 每項服務每個 client 每分鐘最多 5 次更新嘗試，全服務每分鐘最多 30 次；計數持久化，不因執行個體重啟歸零。client 僅存 IP 的 SHA-256，不存原始 IP。
- 更新與登入回應使用 `Cache-Control: no-store`。前端只沿用既有 session token 快取，不保存輸入的帳密。
- 設定頁不會同步修改本機 `.secrets/secrets.env` 或 Worker 的初始 secrets；維護工具不得假設這些初始值仍是最新密碼。

## 部署

1. 安全產生 32 bytes 隨機金鑰，以 base64 格式注入 Worker secret `ACCOUNT_ENCRYPTION_KEY`，不要顯示或 commit 金鑰。將金鑰保留在既有受保護的秘密儲存位置。
2. `worker/wrangler.toml` 定義 `ACCOUNT_VAULT` 與 `accounts-v1` SQLite Durable Object migration；必須與程式一起部署。
3. 執行 `npm run check`、`npm test`、Wrangler dry run。依專案 Git 流程提交與推送，再由維護者部署 Worker，保留既有環境變數。CI 不部署。
4. 驗證公開 API 無舊密碼不能更新，並實測兩項服務的更新、後續自動登入和唯讀資料查詢。

## 維護與復原

- 金鑰必須保持不變；任意更換會讓既有資料無法解密。解密失敗會停止登入，不會靜默退回舊密碼。
- 升級、回滾時保留 `ACCOUNT_VAULT` binding、migration 與金鑰。舊版程式不讀 Vault，不應直接回滾到功能建立前的版本。
- 忘記舊密碼時，由具 Cloudflare 維護權限的操作員安排受控復原。先確認正確的新官方帳密，再透過受權限保護的 Cloudflare 管理操作或一次性維護部署處理特定服務記錄；不新增公開 reset 路由、不刪除另一項服務資料。
- 新增初始化 secrets 不會蓋過已儲存的 Vault 記錄。維護者必須明確確認哪一份是作用中的憑證。
