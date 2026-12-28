// One-shot, read-only script. Run on a spare chart, never in the tester.
#property strict
#property version "1.00"

input int M5Bars  = 180000;
input int M15Bars = 60000;
input int H1Bars  = 16000;
input int H4Bars  = 8000;
input int D1Bars  = 1000;

const int CHUNK = 2000;
string symbols[5] = {"AUDUSD","EURUSD","GBPUSD","NZDUSD","XAUUSD"};
string frames[5] = {"M5","M15","H1","H4","D1"};
ENUM_TIMEFRAMES periods[5] = {PERIOD_M5,PERIOD_M15,PERIOD_H1,PERIOD_H4,PERIOD_D1};
string run;

bool DedicatedResearchTerminal()
{
   string machine = TerminalInfoString(TERMINAL_PATH);
   string data = TerminalInfoString(TERMINAL_DATA_PATH);
   string suffix = "\\VektorFXResearchTerminal";
   int n = StringLen(machine), k = StringLen(suffix);
   return n >= k && machine == data && StringSubstr(machine,n-k) == suffix;
}

bool Connected()
{
   return TerminalInfoInteger(TERMINAL_CONNECTED)
      && AccountInfoString(ACCOUNT_SERVER) == "MetaQuotes-Demo"
      && !AccountInfoInteger(ACCOUNT_TRADE_ALLOWED);
}

bool Publish(string name,string body)
{
   string path = "VektorFXResearch\\" + run + "\\" + name + ".json";
   string tmp = path + ".part";
   if(IsStopped() || FileIsExist(path,FILE_COMMON) || FileIsExist(tmp,FILE_COMMON)) return false;
   int file = FileOpen(tmp,FILE_WRITE|FILE_TXT|FILE_ANSI|FILE_COMMON,0,CP_UTF8);
   if(file == INVALID_HANDLE) return false;
   uint bytes = FileWriteString(file,body);
   FileFlush(file);
   FileClose(file);
   return bytes == (uint)StringLen(body) && !IsStopped() && FileMove(tmp,FILE_COMMON,path,FILE_COMMON);
}

bool ExportSeries(string s,int t,int requested)
{
   ENUM_TIMEFRAMES tf = periods[t];
   string key = s + "-" + frames[t];
   // Dedicated research installation only: select each exact canonical symbol.
   // Wait for server metadata, never use guesses or custom symbols.
   long custom=1, mode=-1;
   bool ready=false;
   for(int attempt=0;attempt<40 && !IsStopped();attempt++)
   {
      if(!Connected()) return false;
      if(SymbolSelect(s,true) && SymbolInfoInteger(s,SYMBOL_CUSTOM,custom) && custom==0
         && SymbolInfoInteger(s,SYMBOL_CHART_MODE,mode) && mode==SYMBOL_CHART_MODE_BID
         && SymbolInfoString(s,SYMBOL_CURRENCY_BASE)==StringSubstr(s,0,3)
         && SymbolInfoString(s,SYMBOL_CURRENCY_PROFIT)=="USD")
      { ready=true; break; }
      Sleep(500);
   }
   if(!ready)
   {
      Print(key," symbol metadata not ready: base=",SymbolInfoString(s,SYMBOL_CURRENCY_BASE),
            " profit=",SymbolInfoString(s,SYMBOL_CURRENCY_PROFIT)," custom=",custom," chart_mode=",mode);
      return false;
   }

   int digits = (int)SymbolInfoInteger(s,SYMBOL_DIGITS);
   int limit = (int)TerminalInfoInteger(TERMINAL_MAXBARS);
   int goal = (int)MathMin(requested,limit-1);
   if(goal <= 0) return false;
   long anchor = 0, newer = 0;
   int copied = 0, chunks = 0;
   string header = "";
   MqlRates rates[];
   while(copied < goal && !IsStopped())
   {
      int count = (int)MathMin(CHUNK,goal-copied);
      // Re-read the prior boundary to catch shifts during synchronization.
      int overlap = copied > 0 ? 1 : 0;
      int shift = 1 + copied - overlap;
      bool ok = false;
      for(int attempt=0; attempt<4 && !IsStopped(); attempt++)
      {
         if(!Connected()) return false;
         long before = SeriesInfoInteger(s,tf,SERIES_LASTBAR_DATE);
         int got = CopyRates(s,tf,shift,count+overlap,rates);
         long after = SeriesInfoInteger(s,tf,SERIES_LASTBAR_DATE);
         if(got == count+overlap && before > 0 && before == after
            && SeriesInfoInteger(s,tf,SERIES_SYNCHRONIZED))
         {
            if(anchor == 0)
            {
               anchor = after;
               header = StringFormat("{\"version\":1,\"run\":\"%s\",\"broker\":\"MetaQuotes-Demo\",\"source\":\"MT5_COPYRATES_BID\",\"basis\":\"BROKER_NATIVE\",\"symbol\":\"%s\",\"alias\":\"%s\",\"frame\":\"%s\",\"digits\":%d,\"anchor\":%I64d,",
                                     run,s,s,frames[t],digits,anchor);
            }
            if(anchor != after || (overlap == 1 && (long)rates[count].time != newer)) return false;
            ok = true;
            break;
         }
         if(attempt == 3)
            Print(key," shift ",shift," requested ",count+overlap," received ",got," limit ",limit);
         else Sleep(500);
      }
      if(!ok || !Connected() || SymbolInfoInteger(s,SYMBOL_DIGITS) != digits) break;
      string body = header + StringFormat("\"index\":%d,\"shift\":%d,\"bars\":[",chunks,copied+1);
      for(int k=0; k<count; k++)
      {
         if(IsStopped() || (long)rates[k].time >= anchor || (k > 0 && rates[k].time <= rates[k-1].time))
            return false;
         if(k > 0) body += ",";
         body += StringFormat("[%I64d,%s,%s,%s,%s,%I64d,%I64d,%d]",(long)rates[k].time,
                              DoubleToString(rates[k].open,digits),DoubleToString(rates[k].high,digits),
                              DoubleToString(rates[k].low,digits),DoubleToString(rates[k].close,digits),
                              rates[k].tick_volume,rates[k].real_volume,rates[k].spread);
      }
      if(!Publish(key+"-"+IntegerToString(chunks),body+"]}")) return false;
      newer = (long)rates[0].time;
      copied += count;
      chunks++;
   }
   if(copied == 0 || !Connected() || anchor != SeriesInfoInteger(s,tf,SERIES_LASTBAR_DATE)
      || !SeriesInfoInteger(s,tf,SERIES_SYNCHRONIZED)) return false;
   if(MathAbs((long)TimeTradeServer()-(long)TimeCurrent()) > 120) return false;
   string summary = header + StringFormat("\"requested\":%d,\"limit\":%d,\"copied\":%d,\"chunks\":%d,\"server_now\":%I64d,\"captured_utc\":%I64d}",
                                         requested,limit,copied,chunks,(long)TimeCurrent(),(long)TimeGMT());
   if(!Publish(key+"-done",summary)) return false;
   Print(key," copied ",copied," of ",requested," terminal limit ",limit);
   return copied == requested;
}

void OnStart()
{
   if(!DedicatedResearchTerminal()) { Print("Requires dedicated portable research terminal."); return; }
   for(int wait=0;wait<180 && !IsStopped() && !Connected();wait++) Sleep(1000);
   if(MQLInfoInteger(MQL_TESTER) || !Connected())
   {
      Print("Requires connected MetaQuotes-Demo outside the tester.");
      return;
   }
   int counts[5];
   counts[0]=M5Bars; counts[1]=M15Bars; counts[2]=H1Bars; counts[3]=H4Bars; counts[4]=D1Bars;
   for(int j=0; j<5; j++)
      if(counts[j]<1 || counts[j]>300000)
      {
         Print("Each request must be between 1 and 300000 closed bars.");
         return;
      }
   for(int i=0;i<5 && !IsStopped();i++) SymbolSelect(symbols[i],true);
   Sleep(5000);
   run = StringFormat("%I64d-%I64u",(long)TimeGMT(),GetTickCount64());
   Print("VektorFXResearch run ",run);
   for(int i=0; i<5 && !IsStopped(); i++)
      for(int t=0; t<5 && !IsStopped(); t++)
         if(!ExportSeries(symbols[i],t,counts[t]))
            Print("INCOMPLETE ",symbols[i]," ",frames[t],". Check exact symbol, synchronization, rollover and limits.");
}
