//+------------------------------------------------------------------+
//|                                              VektorFX_Bridge.mq5 |
//|     Lightweight read-only data bridge: streams AUDUSD, EURUSD,   |
//|     GBPUSD, NZDUSD, XAUUSD ticks & OHLCV bars to VektorFX API.   |
//|     NOTE: Never places or modifies trades (signals-only bridge). |
//+------------------------------------------------------------------+
#property copyright "VektorFX"
#property version   "2.00"
#property strict

input string InpServerURL    = "http://127.0.0.1:8000/api/mt5/ingest"; // VektorFX Ingest URL (HTTPS for remote)
input string InpApiKey       = "";                                       // Required X-API-Key (VEKTORFX_BRIDGE_KEY)
input int    InpTickSec      = 2;                                        // Quote push interval (sec)
input int    InpBarsSec      = 30;                                       // History sync interval (sec)
input int    InpBarsCount    = 350;                                      // Candles per timeframe (use >=260 for ML)
input string InpSymbolSuffix = "";                                       // Optional broker suffix (auto-probes if empty)

string BASE_PAIRS[5]   = {"AUDUSD", "EURUSD", "GBPUSD", "NZDUSD", "XAUUSD"};
string AUTO_SUFFIX[9]  = {"", "m", ".m", ".r", ".a", "pro", ".pro", "#", ".i"};
ENUM_TIMEFRAMES TFS[5] = {PERIOD_M5, PERIOD_M15, PERIOD_H1, PERIOD_H4, PERIOD_D1};
string TF_NAMES[5]     = {"M5", "M15", "H1", "H4", "D1"};
string g_resolvedSyms[5];

datetime g_lastBarSync = 0;

string EscapeJsonString(string s)
{
   StringReplace(s, "\\", "\\\\");
   StringReplace(s, "\"", "'");
   StringReplace(s, "\r", " ");
   StringReplace(s, "\n", " ");
   return s;
}

int GetServerUtcOffsetSec()
{
   // Rounded to nearest 15 min to ignore minor sub-second clock jitter
   long raw = (long)(TimeCurrent() - TimeGMT());
   return (int)(MathRound((double)raw / 900.0) * 900.0);
}

string ResolveBrokerSymbol(string baseSym)
{
   if (StringLen(InpSymbolSuffix) > 0)
   {
      string cand = baseSym + InpSymbolSuffix;
      if (SymbolSelect(cand, true)) return cand;
      return "";
   }
   for (int i = 0; i < 9; i++)
   {
      string cand = baseSym + AUTO_SUFFIX[i];
      if (SymbolSelect(cand, true)) return cand;
   }
   return "";
}

int OnInit()
{
   for (int i = 0; i < 5; i++)
   {
      g_resolvedSyms[i] = ResolveBrokerSymbol(BASE_PAIRS[i]);
      if (StringLen(g_resolvedSyms[i]) > 0)
         PrintFormat("VektorFX mapped %s -> %s", BASE_PAIRS[i], g_resolvedSyms[i]);
      else
         PrintFormat("VektorFX WARN: symbol %s not found in Market Watch (set InpSymbolSuffix).", BASE_PAIRS[i]);
   }
   EventSetTimer(MathMax(1, InpTickSec));
   Print("VektorFX Bridge v2.0 initialized (read-only). Whitelist server URL in MT5 -> Tools -> Options -> Expert Advisors -> Allow WebRequest.");
   SyncAllBars();
   return(INIT_SUCCEEDED);
}

void OnDeinit(const int reason)
{
   EventKillTimer();
}

void OnTimer()
{
   PushQuotes();
   if (TimeCurrent() - g_lastBarSync >= InpBarsSec)
      SyncAllBars();
}

string BuildHeaders()
{
   string h = "Content-Type: application/json\r\n";
   if (StringLen(InpApiKey) > 0)
      h += "X-API-Key: " + InpApiKey + "\r\n";
   return h;
}

void SendJSON(string json)
{
   char post[];
   char result[];
   string resHeaders;
   // Use count = -1 so multibyte UTF-8 broker names are encoded safely, then strip trailing NUL
   int encoded = StringToCharArray(json, post, 0, -1, CP_UTF8);
   if (encoded > 1)
      ArrayResize(post, encoded - 1);
   int code = WebRequest("POST", InpServerURL, BuildHeaders(), 5000, post, result, resHeaders);
   if (code == -1)
   {
      int err = GetLastError();
      PrintFormat("VektorFX WebRequest error %d. Ensure %s is whitelisted in MT5 WebRequest settings.", err, InpServerURL);
   }
   else if (code >= 400)
   {
      PrintFormat("VektorFX ingest HTTP %d (check X-API-Key / backend status).", code);
   }
}

void PushQuotes()
{
   string broker = EscapeJsonString(AccountInfoString(ACCOUNT_COMPANY));
   string acct   = IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN));
   int utcOffset = GetServerUtcOffsetSec();

   string ticksJson = "";
   int count = 0;
   for (int i = 0; i < 5; i++)
   {
      string mt5Sym = g_resolvedSyms[i];
      if (StringLen(mt5Sym) == 0) continue;
      MqlTick tick;
      if (!SymbolInfoTick(mt5Sym, tick)) continue;
      if (tick.bid <= 0 || tick.ask <= 0) continue;

      if (count > 0) ticksJson += ",";
      int digits = (int)SymbolInfoInteger(mt5Sym, SYMBOL_DIGITS);
      ticksJson += StringFormat(
         "{\"symbol\":\"%s\",\"broker_symbol\":\"%s\",\"bid\":%s,\"ask\":%s,\"time\":%I64d,\"volume\":%I64d,\"server_utc_offset_sec\":%d}",
         BASE_PAIRS[i],
         EscapeJsonString(mt5Sym),
         DoubleToString(tick.bid, digits),
         DoubleToString(tick.ask, digits),
         (long)tick.time,
         (long)tick.volume,
         utcOffset
      );
      count++;
   }
   if (count == 0) return;

   string payload = StringFormat(
      "{\"client\":\"MQL5_EA\",\"broker\":\"%s\",\"account\":\"%s\",\"server_utc_offset_sec\":%d,\"ticks\":[%s]}",
      broker, acct, utcOffset, ticksJson
   );
   SendJSON(payload);
}

void SyncAllBars()
{
   g_lastBarSync = TimeCurrent();
   string broker = EscapeJsonString(AccountInfoString(ACCOUNT_COMPANY));
   string acct   = IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN));
   int utcOffset = GetServerUtcOffsetSec();

   for (int i = 0; i < 5; i++)
   {
      string mt5Sym = g_resolvedSyms[i];
      if (StringLen(mt5Sym) == 0) continue;
      int digits = (int)SymbolInfoInteger(mt5Sym, SYMBOL_DIGITS);

      string setsJson = "";
      int setCount = 0;
      for (int t = 0; t < 5; t++)
      {
         MqlRates rates[];
         ArraySetAsSeries(rates, false);
         int copied = CopyRates(mt5Sym, TFS[t], 1, InpBarsCount, rates);
         if (copied < 30) continue;

         string barsStr = "";
         for (int r = 0; r < copied; r++)
         {
            if (r > 0) barsStr += ",";
            barsStr += StringFormat(
               "{\"time\":%I64d,\"open\":%s,\"high\":%s,\"low\":%s,\"close\":%s,\"volume\":%I64d}",
               (long)rates[r].time,
               DoubleToString(rates[r].open, digits),
               DoubleToString(rates[r].high, digits),
               DoubleToString(rates[r].low, digits),
               DoubleToString(rates[r].close, digits),
               (long)rates[r].tick_volume
            );
         }
         if (setCount > 0) setsJson += ",";
         setsJson += StringFormat(
            "{\"symbol\":\"%s\",\"broker_symbol\":\"%s\",\"timeframe\":\"%s\",\"server_utc_offset_sec\":%d,\"bars\":[%s]}",
            BASE_PAIRS[i], EscapeJsonString(mt5Sym), TF_NAMES[t], utcOffset, barsStr
         );
         setCount++;
      }

      if (setCount > 0)
      {
         string payload = StringFormat(
            "{\"client\":\"MQL5_EA\",\"broker\":\"%s\",\"account\":\"%s\",\"server_utc_offset_sec\":%d,\"bars_sets\":[%s]}",
            broker, acct, utcOffset, setsJson
         );
         SendJSON(payload);
      }
   }
}
//+------------------------------------------------------------------+
