# Arch and Wine read-only verification

Run commands at the isolated checkout root. Never use the Windows HTTP exporters or an auto-suffix launcher for this flow.

## Repeat the offline tests

Use the existing review environment below or activate a local environment with `backend/requirements.lock` installed. The launcher uses the active virtual environment first, then `backend/.venv`, then system Python. The smoke needs free loopback ports 5173 and 8767. It checks the terminal arguments with a Wine stub, starts the real UI and then each reader mode using a fixture spool and temporary SQLite. It never starts MT5, contacts Vercel or creates a tunnel.

```sh
source backend/.venv/bin/activate
mkdir -p data/offline/tmp
export TMPDIR="$PWD/data/offline/tmp"
bash -n mt5_bridge/arch.sh
(cd backend && VEKTORFX_DB_PATH="$(mktemp -d)/test.db" python -m pytest -q)
python backend/tests/smoke_arch.py
(cd frontend && npm run lint && npm run typecheck && npm test && npm run build)
```

Use `(cd frontend && npm ci)` if the locked frontend dependencies are absent.

## Parent-operated terminal check

1. Reuse the running **/portable** terminal. Only for a cold start, run `mt5_bridge/arch.sh terminal` (passes `/portable` from the install directory). It requires the existing prefix `~/.local/share/vektorfx-mt5` and `drive_c/Program Files/MetaTrader 5/terminal64.exe`. It does not install or initialize a prefix. The parent handles investor-only sign-in in MT5. Leave Algo Trading, DLL imports and WebRequest disabled. Never enter broker secrets in VektorFX.
2. Open **File → Open Data Folder** in that terminal. For this portable install, expect `~/.local/share/vektorfx-mt5/drive_c/Program Files/MetaTrader 5` alongside `MetaEditor64.exe`. Resolve any mismatch before copying. Copy only `mt5_bridge/VektorFX_Spool.mq5` into its `MQL5/Experts` directory. Open it in MetaEditor, compile with F7, and check for zero errors. Attach one instance to one chart.
3. Before starting the export, verify all five exact Market Watch names and their instrument specifications, including spot XAU/USD. Set `AudUsd`, `EurUsd`, `GbpUsd`, `NzdUsd`, `XauUsd` explicitly. Check server time against UTC during an active session and confirm the broker's time policy. Set `ServerUtcMinutes` to signed server minus UTC in **minutes**, and `VerifiedFromUtc` to the start of the confirmed continuous offset period in UTC. Use only a verified interval. A recent start will initially leave longer frames empty. Stop and reverify at a clock change. Refuse to proceed if any value is unknown.
4. Check Experts for the printed common Files path. The launcher expects `~/.local/share/vektorfx-mt5/drive_c/users/$(id -un)/AppData/Roaming/MetaQuotes/Terminal/Common/Files`. Confirm it independently of the portable Experts directory. If the default Wine user path differs, set `VEKTORFX_COMMON_FILES` to the absolute Linux path of that **Files** directory, without the final `VektorFX`. Use a trusted local folder. These files are an input trust boundary.
5. In a terminal with the review environment activated run `mt5_bridge/arch.sh reader`. In a second terminal run `mt5_bridge/arch.sh ui`. Open **http://127.0.0.1:5173/#mt5**. Enter the ephemeral reader token printed to the controlling terminal and click **Connect read-only**. The token stays in page memory and expires after eight hours or reader restart. Use **Disconnect** to clear it. Never put it in a URL.
6. Allow a full history cycle (about 18 seconds plus terminal synchronization). Check each pair and timeframe. Compare bid/ask, alias, digits, UTC quote age, last closed bar's opening time and OHLC against shift 1 in MT5. Session status follows the weekly quote schedule, which may differ on holidays. Inspect M5 at a rollover and H4/D1 against broker boundaries. A live badge needs fresh quotes and available closed history.
7. Detach the exporter. Expect disconnected or stale on the next polls, with no DEMO prices. A stalled writer times out after 12 seconds plus polling delay. Reattach and confirm history appears only with the new generation. Restart the reader, reconnect with the new token and verify no duplicate timestamps. Keep the live soak, DST, close/reopen and broker specification checks in the migration plan pending until observed.

## Reader analysis

Open `/#mt5` directly in either mode. Select a pair and timeframe. **Chart** retains the broker detail, offset and original closed OHLC. **Analysis** uses the existing Python predictor on the current verified export (80–260 bars). **Model band** appears in chart layers only when the existing model is ready, which needs at least 250 bars and sufficient class variation. A neutral result has no plan. Sizing uses the current bid/ask spread, existing instrument assumptions and editable simulation inputs (initially USD 10,000 and 1%). These inputs stay in memory. Verify contract assumptions separately. **Backtest → Run test** uses the existing walk-forward simulator and its cost assumptions on 200–260 bars. Rerun after a new export revision. No CSV, journal, alert or account access is needed.

Both projections require an open broker quote session, fresh tick and current history. Closed, unknown, stale or missing data leaves only the labeled chart or waiting state. The weekly schedule alone cannot confirm trading or holiday hours. A weekend check cannot establish a live feed.

## Remote reader over authenticated HTTPS

The reader itself binds only to loopback and supplies no internet transport. The browser must reach the reader privately. This example uses [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve). It requires a **separate Tailscale account/tailnet**, both devices enrolled and authenticated, tailnet HTTPS enabled, and an access policy allowing only the intended viewer to reach the reader machine on TCP 443. Serve supplies a tailnet DNS name, so this option needs **no user-owned domain**. Use only an already approved setup with the HTTPS listener free and no public Funnel. Stop if prerequisites are missing or setup prompts for account or policy changes. Do not expose a public tunnel, Vite or port 8000.

1. Complete the parent-operated terminal setup through step 4. Use a trusted deployment of this frontend. Leave `VITE_API_BASE` unset for this flow. Stop the local reader first. In the activated environment, substitute the exact lowercase Vercel origin below, without a path or trailing slash.

   ```sh
   mt5_bridge/arch.sh remote-reader https://your-app.vercel.app
   ```

2. In another terminal on the same machine, run the foreground proxy.

   ```sh
   tailscale serve 8767
   ```

   Verify that the CLI reports availability **within your tailnet** and maps the HTTPS root only to `http://127.0.0.1:8767`. Never use Funnel. The proxy must preserve Origin, Authorization and OPTIONS. Cookie sign-in redirects are incompatible with this reader.

3. On the authenticated viewing device open `https://your-app.vercel.app/#mt5`. Check the exact trusted page origin. Enter the HTTPS origin printed by Serve and the reader's new eight-hour session token via **Connect read-only**. Keep the token out of URLs, build settings, logs and the standard Connections form. Only approve browser network access for the verified page and reader. A different deployment origin requires a reader restart and new token.
4. Confirm the source, alias, timestamps and session as in step 6. Verify only the [scoped routes](../docs/MT5_BRIDGE_CONTRACT.md#arch-file_common-transport) are used for reader requests. Disconnect, stop Serve with Ctrl+C, then stop the reader with Ctrl+C to invalidate its token.

## Isolation and optional private analysis

The reader uses `data/arch-market.db` or an absolute `VEKTORFX_READER_DB` override. Use a new database when changing broker or alias. The dedicated reader never mounts the private application. For optional local analysis, launch the **separate** single-worker private app with `VEKTORFX_SPOOL_DIR` set to the full Linux `Files/VektorFX` path, a distinct `VEKTORFX_DB_PATH`, and separate read and admin tokens per the [security guide](../docs/DEPLOYMENT.md). This pins the hub to MT5 and blocks HTTP bridge writes. Use the normal UI with its read token for that app. Never reuse the reader token or share a database between concurrent writers.
