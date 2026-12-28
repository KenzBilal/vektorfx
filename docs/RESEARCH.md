# Offline broker-native paper research

**Live inference is disabled.** The chart and research database are separate. No terminal, gateway, service, dashboard or deployment changes are required to run the Python job. The implementation has no evidence of market edge until a genuine export is evaluated.

## Dedicated research terminal handoff

Use a dedicated, isolated portable research installation authenticated with an investor-only MetaQuotes-Demo login. The exporter refuses trading-enabled accounts, waits for connection and selects only exact supported symbols on the research installation. Leave the live terminal, spool, charts, settings and services alone. Never launch a second instance of the live portable installation.

1. Confirm the dedicated terminal is connected in investor-only mode to **MetaQuotes-Demo**. The exporter selects and verifies the exact Market Watch names AUDUSD, EURUSD, GBPUSD, NZDUSD and spot XAUUSD, bid charts, digits, base currency and USD profit currency. Custom symbols, other aliases and other brokers are unsupported. Stop on a mismatch. Leave Algo Trading, DLLs and WebRequest disabled.
2. Confirm **File → Open Data Folder** and the Common Files directory independently. For an isolated Arch portable research installation, set the prefix and research installation directory before running from the checkout root. The guarded copy refuses existing script files.

```sh
VFX_PREFIX="$HOME/.local/share/mt5-research"
SCRIPTS="$VFX_PREFIX/drive_c/VektorFXResearchTerminal/MQL5/Scripts"
COMMON="$VFX_PREFIX/drive_c/users/$(id -un)/AppData/Roaming/MetaQuotes/Terminal/Common/Files"
test -d "$SCRIPTS" && test -d "$COMMON" &&
  test ! -e "$SCRIPTS/VektorFX_Research.mq5" &&
  test ! -e "$SCRIPTS/VektorFX_Research.ex5" &&
  cp --no-clobber mt5_bridge/VektorFX_Research.mq5 "$SCRIPTS/" &&
  cmp mt5_bridge/VektorFX_Research.mq5 "$SCRIPTS/VektorFX_Research.mq5"
```

3. In MetaEditor open **MQL5 → Scripts → VektorFX_Research.mq5**, press **F7**, and require zero errors. Review any warning. In MT5 refresh Navigator → Scripts. During an active quote session run **VektorFX_Research** once on a chart in the separate research terminal, or use the official MetaTrader custom configuration Startup Script option with ShutdownTerminal=1. Never attach it as an EA. Abort if prompted for permissions. The script needs only the existing terminal history facilities.
4. Defaults request 180,000 M5, 60,000 M15, 16,000 H1, 8,000 H4 and 1,000 D1 closed bars per symbol. D1 defaults provide coverage only. Check **Experts** for the run ID, 25 counts and any INCOMPLETE message. Compare sample rows, especially shift 1, spread, digits and chunk boundaries, with the same terminal. Wait for script completion before ingesting. Do not concatenate runs or repair files manually.

[CopyRates](https://www.mql5.com/en/docs/series/copyrates) uses shift 1 or higher. Each chunk contains up to 2,000 new rows, oldest first, starting with the newest chunk. A one-row overlap checks the boundary. Four bounded attempts per chunk allow synchronization. The terminal may itself block while loading history. A changing forming-bar anchor, partial download, terminal cap or interrupted write cannot satisfy a complete request. Retry as a new run after synchronization. If the terminal cannot provide the requested depth, report the limit and retain the incomplete evidence. Never reconfigure the live terminal.

Each file under `Common/Files/VektorFXResearch/<run-id>` is staged as `.part`, then [moved without replacement](https://www.mql5.com/en/docs/files/filemove). Each series needs its own `-done.json`. Rows are [MqlRates](https://www.mql5.com/en/docs/constants/structures/mqlrates) bar-open server seconds, bid O/H/L/C, tick volume, real volume and spread points. The header pins broker, exact symbol and alias, frame, source, basis, precision, run and anchor. No account identifier is exported.

## Ingest and inspect

Use the trusted local export directory only. The format validates consistency. It cannot authenticate the terminal or prove a file was never fabricated. Use a private, owned, non-symlink directory outside all checkouts. Keep original runs, reports and the database private. Run from the checkout root in the same shell as above.

```sh
umask 077
PY="${VFX_PYTHON:-python}"  # Python environment with backend requirements installed
STORE="$HOME/.local/state/vfx-research"
mkdir -p -m 700 "$STORE"
export PYTHONDONTWRITEBYTECODE=1 OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1
cd backend
printf 'Completed research run ID > '
read -r RUN
"$PY" -B -m research --home "$STORE" ingest "$COMMON/VektorFXResearch/$RUN"
"$PY" -B -m research --home "$STORE" coverage
```

Exit 2 signals an incomplete run, an abstention or an error. Inspect the JSON. Successful series commit independently. Coverage lists all 25 series, last attempt, accepted manifest and hash, count, endpoints, age, zero spreads, trailing slots and every gap. Missing/rejected latest attempts block that series. SQLite WAL stores prices in integer points. Exact repeats are audited. Corrections or omissions in an overlapping range roll back and quarantine the series for independent review. Do not silently reset its history. At 500,000 bars per series the importer refuses further growth. Keep the full closed store and trial ledger for audit before planning any retention migration.

**Time basis.** The reported +120 minutes is certified only from UTC 1798413505. This job never applies it. Server time stays native, with a separate UTC capture clock for age and a broad 15-hour plausibility check at export. No historical UTC conversion, sessions, calendar predictors, cross-frame joins, CSV, demo fallback or chart tail. Ingestion still rejects off-grid timestamps, duplicates and bad ordering. A gap digest identifies the discontinuities for audit. There is no waiver or inference about closures.

## Train and review

Preselect the series before inspecting outcomes. Use one ledger for every attempt. The eligibility and cost policies are fixed in code. Example for EURUSD M5, from `backend` in the same shell.

```sh
"$PY" -B -m research --home "$STORE" train EURUSD-M5
"$PY" -B -m research --home "$STORE" report EURUSD-M5
```

A capture within seven days and the latest closed bar are required. The full immutable series, including excluded bars, determines the dataset hash and the trial boundary. Before selection only timestamps from the final interval enter the continuity audit. Development features and labels use a physically truncated prefix. After model freeze the store reserves the **original** final tail before opening its outcomes. Even a crash, insufficient holdout classes or failed cost evidence consumes that tail. Further trials require a wholly newer tail. Use `report` to read the latest completed trial without retraining. A preflight refusal with `holdout_consumed=false` is returned directly and leaves the ledger unchanged. Never reset the ledger, optimize on holdout results, or report only a winner across markets.

### Eligibility and coverage

- For N ordered bars use N−24−5 candidate ordinals. Ordinal i refers to raw decision bar d = i+24. Compute all split bounds and five-bar purges on these original ordinals before filtering. Retain d only when **every** bar from d−24 through d+5 is on the frame grid and each adjacent time differs by exactly one frame. This includes the edge into entry, all paths after an early exit, overnight gaps and weekends. Never fill, join or resample across breaks. With a break before bar g, exclude decisions g−5 through g+23 inclusive. The first possible decision after it is g+24.
- All features and risk use at most the 25 closed bars ending at d. The 24 true ranges and close changes need the close at d−24. Sums have bounded inputs and no running state from earlier bars. Only declared feature columns enter the estimators. Future spread evidence, labels, time and indices stay out of the matrix.
- Require at least 6,000 eligible candidates overall and at least half the original candidates in **each** fit, calibration, validation and holdout interval. Short or heavily fragmented series can provide coverage only. Require 80 per class for fitting and 30 per class otherwise. Paper qualification also requires a raw span of at least two years. These minimum screens do not establish representativeness.
- `eligibility.all` counts the original candidate grid, including purge slots. `eligibility.folds` lists each role after the purges, with original half-open bounds, nominal decision timestamps, eligible and excluded counts. The two gap counts overlap by `both`. After opening a role its audit also gives class counts and spread evidence. `usable` counts eligible candidates. Metric endpoints describe surviving decisions and their expiries. Locks, fill reconciliation and block boundaries use original bar indices.

### Costs and evaluation

- Each fit uses trailing price changes, candle shape, range, efficiency, tick volume and spread. No fitted scaling. Two fixed shallow ensembles compete on mean calibrated log loss in expanding 50–60%, 60–70% and 70–80% windows. Each development prefix reserves its last fifth for temperature calibration. Purge five decisions at every fit, calibration and evaluation boundary. Require 80 samples per class for fitting and 30 each for calibration and scoring. Freeze the selected model before evaluating the last 20% once.
- The target is short, abstain or long according to which side alone nets a profit. Each simulation enters next open at ask for longs or bid for shorts. Risk distance is 1.5 times trailing 24-bar mean true range with a four-pip floor. Use a 2R limit, stop first on ambiguous bars, worse opening stop fills, capped target fills and expiry at the fifth close. A directional class needs a score of at least 0.55. Positions reserve all five bars even after an early exit. A class score differs from win probability.
- A zero spread means unverified cost. Retain all contiguous decisions for a single simulation policy. Use the larger of the reported spread and the fixed instrument floor, rounded up to points (AUDUSD 0.9, EURUSD 0.6, GBPUSD 1.0, NZDUSD 1.1, XAUUSD 1.8 pips). Charge configured slippage per side rounded up to points and assume USD 7 per lot round trip. Stress doubles all three costs on the same decisions. Returns compound 0.5% risk per position. Drawdown uses closed equity.
- For paper eligibility, at least half the eligible windows in **every** role must have positive reported spreads on **all five** execution bars d+1 through d+5. This also applies to the selected model's non-overlapping positions in each validation window and the holdout, with at least 30 and 100 fully reported positions respectively. `execution_zero_spread` and `execution_below_floor` count windows containing any such bar, including after early exits. `decision_zero_spread` counts zeros at d separately. A low positive spread is reported even if floored. Missing evidence blocks the artifact even when the simulation is profitable. No search over cost policies or fallback to a favorable subset.
- Compare against training-frequency majority, always flat and a six-bar momentum rule at ±1 ATR. Reports include accuracy, summed multiclass Brier, natural-log loss, reliability bins, net R, drawdown and stress by window, plus trend/range breakdowns. Require better accuracy, Brier, loss and both net returns against every baseline in two validation windows and the holdout. Require 20 positions per holdout regime with positive stressed R and at most 20% drawdown throughout. Paired gains in log loss and both returns must have positive approximate lower bounds using 3.1 standard errors. Restart blocks at every discontinuity in eligible indices. Require at least 20 complete blocks of 50 decisions in the holdout. Partial blocks contribute their centered sums to the block standard error but do not count toward the minimum.

Estimates are conditional on complete intervals. Outages can hide adverse moves, and the absence of future gaps is unknowable at decision time. Serial dependence, selection across markets and regime changes limit inference. A positive reported spread is a bar proxy. It cannot verify actual fills, tick order, liquidity, latency, financing or the assumed costs. Reports and paper diagnostics flag cost uncertainty and never establish live qualification.

Only `PAPER_ONLY` produces a frozen JSON artifact. Record its SHA-256 independently with the reviewed report. The report binds the dataset, latest export, code, library versions, model, parameters and splits. Use a subsequent genuine run with overlapping recent bars for offline forward checks. Repeat ingestion, then supply the independently pinned digest. Older software versions cannot score with this policy.

```sh
printf 'Approved paper artifact SHA-256 > '
read -r PIN
"$PY" -B -m research --home "$STORE" paper EURUSD-M5 --sha256 "$PIN"
```

Scoring requires an unchanged training prefix, newer closed bars, unchanged software and an artifact at most 30 days old. The last closed bar must be exactly one frame before the forming anchor, have positive reported spread and finish a contiguous 25-bar window. Server seconds since the anchor at capture plus elapsed capture age must total at most 120 seconds. Replay forward locks using only information available at each decision. A gap restarts warmup automatically. Output is a counterfactual next-open paper decision. There is no order route.

## Live handoff

Keep live ML disabled. The verified spool lacks historical per-bar spreads and independently bound broker identity for this model. A separate release review would need certified source and feature parity, validated clock intervals, independently checked execution assumptions, genuine untouched results and prospective paper monitoring. Review failures, stale/revision behavior and rollback in isolation before any separately authorized deployment. Never copy this database or artifact into the reader. No service restart, permission change or deployment is part of these steps.
