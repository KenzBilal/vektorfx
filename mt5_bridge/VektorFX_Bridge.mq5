//+------------------------------------------------------------------+
//|                                              VektorFX_Bridge.mq5 |
//|     Lightweight read-only data bridge: streams AUDUSD, EURUSD,   |
//|     GBPUSD, NZDUSD, XAUUSD ticks & OHLCV bars to VektorFX Web.   |
//|     NOTE: Never places or modifies trades (signals-only bridge). |
//+------------------------------------------------------------------+
#property copyright "VektorFX"
#property version   "1.00"
#property strict

input string InpServerURL   = "http://127.0.0.1:8000/api/mt5/ingest"; // VektorFX Ingest URL
input string InpApiKey      = "";                                       // Optional X-API-Key
input int    InpTickSec     = 2;                                        // Quote push interval (sec)
input int    InpBarsSec     = 30;                                       // History sync interval (sec)
input int    InpBarsCount   = 260;                                      // Candles per timeframe
input string InpSymbolSuffix = "";                                      // Broker suffix (e.g. ".m" or "pro")

string BASE_PAIRS[5] = {"AUDUSD", "EURUSD", "GBPUSD", "NZDUSD", "XAUUSD"};
ENUM_TIMEFRAMES TFS[5] = {PERIOD_M5, PERIOD_M15, PERIOD_H1, PERIOD_H4, PERIOD_D1};
string TF_NAMES[5] = {"M5", "M15", "H1", "H4", "D1"};

datetime g_lastBarSync = 0;

int OnInit()
{
   EventSetTimer(MathMax(1, InpTickSec));
   Print("VektorFX Bridge initialized (read-only). Add server URL to Tools -> Options -> Expert Advisors -> Allow WebRequest.");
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
   {
      SyncAllBars();
   }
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
   StringToCharArray(json, post, 0, StringLen(json), CP_UTF8);
   int code = WebRequest("POST", InpServerURL, BuildHeaders(), 4000, post, result, resHeaders);
   if (code == -1)
   {
      int err = GetLastError();
      PrintFormat("VektorFX WebRequest error %d. Ensure %s is whitelisted in MT5 WebRequest settings.", err, InpServerURL);
   }
}

void PushQuotes()
{
   string broker = AccountInfoString(ACCOUNT_COMPANY);
   string acct = IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN));
   StringReplace(broker, "\"", "'");

   string ticksJson = "";
   int count = 0;
   for (int i = 0; i < 5; i++)
   {
      string mt5Sym = BASE_PAIRS[i] + InpSymbolSuffix;
      SymbolSelect(mt5Sym, true);
      MqlTick tick;
      if (!SymbolInfoTick(mt5Sym, tick))
         continue;
      if (count > 0) ticksJson += ",";
      int digits = (int)SymbolInfoInteger(mt5Sym, SYMBOL_DIGITS);
      ticksJson += StringFormat(
         "{\"symbol\":\"%s\",\"bid\":%s,\"ask\":%s,\"time\":%I64d,\"volume\":%I64d}",
         BASE_PAIRS[i],
         DoubleToString(tick.bid, digits),
         DoubleToString(tick.ask, digits),
         (long)tick.time,
         (long)tick.volume
      );
      count++;
   }
   if (count == 0) return;

   string payload = StringFormat(
      "{\"client\":\"MQL5_EA\",\"broker\":\"%s\",\"account\":\"%s\",\"ticks\":[%s]}",
      broker, acct, ticksJson
   );
   SendJSON(payload);
}

void SyncAllBars()
{
   g_lastBarSync = TimeCurrent();
   string broker = AccountInfoString(ACCOUNT_COMPANY);
   string acct = IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN));
   StringReplace(broker, "\"", "'");

   for (int i = 0; i < 5; i++)
   {
      string mt5Sym = BASE_PAIRS[i] + InpSymbolSuffix;
      SymbolSelect(mt5Sym, true);
      int digits = (int)SymbolInfoInteger(mt5Sym, SYMBOL_DIGITS);

      string setsJson = "";
      int setCount = 0;
      for (int t = 0; t < 5; t++)
      {
         MqlRates rates[];
         ArraySetAsSeries(rates, false);
         int copied = CopyRates(mt5Sym, TFS[t], 0, InpBarsCount, rates);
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
            "{\"symbol\":\"%s\",\"timeframe\":\"%s\",\"bars\":[%s]}",
            BASE_PAIRS[i], TF_NAMES[t], barsStr
         );
         setCount++;
      }

      if (setCount > 0)
      {
         string payload = StringFormat(
            "{\"client\":\"MQL5_EA\",\"broker\":\"%s\",\"account\":\"%s\",\"bars_sets\":[%s]}",
            broker, acct, setsJson
         );
         SendJSON(payload);
      }
   }
}
//+------------------------------------------------------------------+
