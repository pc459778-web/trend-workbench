# 构建趋势判断工作台

两个平台使用同一套前端与行情服务。以下命令从仓库根目录执行。开发环境使用 Node.js 24.14.1、npm 和 Python 3.11 或更高版本。打包脚本从固定版本的官方 Node 发行件提取运行环境和许可证，并校验 SHA-256。打成的 ZIP 已内置 Node。

先安装依赖并运行源码检查。

```sh
npm ci --prefix work/chan-market
npm test --prefix work/chan-market
npm run typecheck --prefix work/chan-market
node --test work/local-workbench/network-bootstrap.test.mjs work/local-workbench/history-cache.test.mjs work/local-workbench/windows/launcher.test.mjs
```


## Android（Termux）

在 REDMI、Pixel 等 Android 设备上，可使用 Termux 运行同一套本地行情服务。此方式不是 APK：前端由手机浏览器访问本机回环地址，Termux 终端需要保持运行。

首次安装依赖并构建：

```sh
pkg update
pkg install git nodejs-lts
git clone https://github.com/pc459778-web/trend-workbench.git
cd trend-workbench
bash work/local-workbench/android/install-termux.sh
```

日后启动：

```sh
cd trend-workbench
bash work/local-workbench/android/start-termux.sh
```

更新到本开发分支的最新版本（在已有仓库目录执行；先检查本地改动，避免覆盖）：

```sh
cd trend-workbench
git status --short
git branch --show-current
```

如果 `git status --short` 有输出，先备份或自行提交本地改动，不要直接拉取。如果工作区干净，再执行：

```sh
git fetch origin
git switch research/short-term-signal-matrix
git pull --ff-only origin research/short-term-signal-matrix
bash work/local-workbench/android/install-termux.sh
```

若 `git switch` 提示本地分支不存在，使用 `git switch --track -c research/short-term-signal-matrix origin/research/short-term-signal-matrix` 创建跟踪分支。若出现冲突或非 fast-forward 提示，先停止并检查，不要使用 `git reset --hard`。安装完成后重新运行启动脚本。

启动后在同一台手机的浏览器打开 `http://127.0.0.1:43127`。关闭 Termux 进程会停止本地服务；Android 省电策略也可能暂停后台终端。首次安装脚本会检查 Node.js 24.14.1 或更高版本，并构建共享前端和行情服务。更新源码后重新运行安装脚本即可重新构建。

检查手机上的真实行情接口（保持服务运行，在另一个 Termux 会话或新标签中，从仓库根目录执行）：

```sh
python work/local-workbench/android/check-termux-feed.py
```

该脚本通过本机服务读取 XRPUSDT/BTCUSDT 小时K线，以及 Binance USDⓈ-M、OKX USDT-SWAP 的 BTCUSDT 5分钟合约指标；检查市场/交易对/周期/交易所身份、时间戳顺序/重复/周期网格，并报告样本缺口、年龄、响应时间、资金费率和警告。时间序列样本时间使用秒，接口 `asOf` 使用毫秒；诊断分别按对应单位检查。小时K线若超过3个周期无新样本或存在缺口会判定检查失败；合约序列的过期样本和缺口会作为诊断警告保留，同时无效/乱序/重复/非网格时间戳会判定检查失败，接口响应时间必须在本机时钟前后容差内。OKX OI 的 `timestampBasis` 必须保持 `unknown`，在官方时间语义未确认前不得参与评分。`ready`、`partial`、`unavailable` 会原样报告：脚本成功表示接口可访问且结构检查通过，不代表所有证据齐全或策略有效。

## Windows x64

在 Windows PowerShell 中运行以下命令。构建产物支持 Windows 10/11 x64，使用系统 Microsoft Edge、Windows Script Host 和 Windows PowerShell。

```powershell
python work/local-workbench/fetch_runtime.py win-x64 .build/node-win
python work/local-workbench/windows/package_windows.py --node-dir .build/node-win --output dist/Trend-Workbench-Windows-x64.zip
python work/local-workbench/windows/verify_archive.py dist/Trend-Workbench-Windows-x64.zip
```

## macOS（Apple 芯片）

在 macOS 15 或更高版本的 Apple 芯片 Mac 上，使用 Xcode Command Line Tools 编译 AppKit 和 WebKit 窗口。以下命令使用 macOS 自带的 codesign 执行本地临时签名。该签名用于检验应用完整性，公开测试包未经 Apple 公证。

```sh
python3 work/local-workbench/fetch_runtime.py darwin-arm64 .build/node-mac
bash work/local-workbench/macos/build-native.sh .build/TrendWorkbench
python3 work/local-workbench/macos/package_app.py --launcher .build/TrendWorkbench --node-dir .build/node-mac --output dist/Trend-Workbench-macOS-arm64.zip
python3 work/local-workbench/macos/verify_archive.py dist/Trend-Workbench-macOS-arm64.zip
```

两端的验收脚本都会解压生成的 ZIP，检查资源、本地服务启动与关窗后的退出。添加 `--check-feed` 可按工作台默认深度请求 XRP/USDT 和 BTC/USDT 小时线，检查返回的交易对、报价币、价格和最近一根 K 线时间；同时请求 BTCUSDT 5 分钟 Binance USDⓈ-M 与 OKX USDT-SWAP 合约指标接口，分别核验主动买卖量、OI 时间语义、精确K线时间戳匹配及资金费率响应结构。合约端点若返回 `partial` 或 `unavailable`，验收会如实记录，不会伪造完整数据。 `--check-feed` 还会输出 `DERIVATIVES_AUDIT` JSON 行，逐个交易所列出响应年龄、主动成交/OI样本数、时间戳顺序与重复检查、周期网格偏移、样本间缺口、OI时间语义分布、已结算资金费率是否存在及原始警告。样本稀疏会被报告为覆盖缺口，不会自动补齐或被当作完整历史。


### Multi-tier watchlist monitoring

- Watchlist candle monitoring supports up to 100 unique instruments per monitor session.
- The monitor uses up to four concurrent polling workers and waits at least 60 seconds after a full round settles before starting the next round; a 100-symbol round may therefore take longer than 60 seconds. The worker count is a concurrency cap, not a promise that every symbol refreshes within one minute.
- To bound derivatives API load, only the first 20 eligible USDT perpetuals in saved watchlist order receive futures taker-flow, open-interest and funding enrichment. All selected instruments still receive candle monitoring and short-term candidate scans; the remaining symbols are explicitly spot/candle-only and their candidates retain missing-derivatives warnings.
- Move priority symbols earlier in the saved watchlist to place them in the derivatives-enriched tier. This is a polling budget, not a guarantee of real-time execution or exchange-wide universe coverage.

### Read-only USDT perpetual universe scan

- The local `/api/perpetual-universe` endpoint reads Binance USDⓈ-M `exchangeInfo`, 24-hour ticker and best bid/ask book ticker data only; it does not place orders or modify the saved watchlist.
- The scanner admits only `TRADING` `PERPETUAL` contracts quoted in USDT, filters by quote-volume and trade-count floors (defaults: 10 million USDT, 500 trades and a maximum 30 bps best bid/ask spread), and returns at most 100 rows ranked by quote volume with deterministic tie-breaks.
- Ticker rows without a valid `closeTime`, older than 120 seconds, or more than 30 seconds in the future are rejected. Candidate `asOf` uses the ticker's exchange closeTime rather than local request time.
- The workbench displays candidates separately. The user must explicitly add each candidate to the saved watchlist; existing entries are preserved and the 100-instrument cap remains enforced.
- This is a market-universe discovery list, not a recommendation or a guarantee of liquidity at the intended order size. It applies a best-bid/ask spread filter and reports the displayed top bid/ask price-times-quantity notionals. These are single-level snapshots only, not aggregated multi-level depth or executable-size guarantees; there is no automatic refresh.

- The 24-hour ticker endpoint does not include best bid/ask fields in its documented response. The scanner therefore makes a separate all-symbol `/fapi/v1/ticker/bookTicker` request (documented IP weight 5 when symbol is omitted) rather than pretending spread or top-level quote quantities can be inferred from 24h statistics. It rejects missing/non-positive bid or ask quantities and reports bidPrice × bidQty and askPrice × askQty in USDT. The all-symbol 24-hour ticker request has documented IP weight 40; exchangeInfo has weight 1. A 15-second in-process cache coalesces identical concurrent scans and avoids repeating the three upstream requests on rapid repeated taps. This is a short anti-repeat cache, not a background refresh.
