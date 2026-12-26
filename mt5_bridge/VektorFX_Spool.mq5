// Attach one instance in a dedicated terminal. No network or trading permissions.
#property strict
#property version "1.00"

input string AudUsd = "";
input string EurUsd = "";
input string GbpUsd = "";
input string NzdUsd = "";
input string XauUsd = "";
input int ServerUtcMinutes = 9999; // Required: server minus UTC, in minutes

// Earliest UTC time confirmed to use this offset (do not extrapolate across DST).
input datetime VerifiedFromUtc = 0;

string pairs[5] = {"AUDUSD","EURUSD","GBPUSD","NZDUSD","XAUUSD"};
string aliases[5];
ENUM_TIMEFRAMES periods[5] = {PERIOD_M5,PERIOD_M15,PERIOD_H1,PERIOD_H4,PERIOD_D1};
string frames[5] = {"M5","M15","H1","H4","D1"};
long generation;
int cursor = 0;
bool online = false;

bool Publish(string name, string body)
{
   string path = "VektorFX\\" + name + ".json";
   string tmp = path + ".tmp";
   int f = FileOpen(tmp, FILE_WRITE|FILE_TXT|FILE_ANSI|FILE_COMMON, 0, CP_UTF8);
   if(f == INVALID_HANDLE) return false;
   uint size = FileWriteString(f, body);
   FileFlush(f);
   FileClose(f);
   if(size != (uint)StringLen(body)) return false; // ASCII only
   return FileMove(tmp, FILE_COMMON, path, FILE_COMMON|FILE_REWRITE);
}

int OnInit()
{
   if(VerifiedFromUtc <= 1000000000 || VerifiedFromUtc > TimeGMT() || ServerUtcMinutes < -720 || ServerUtcMinutes > 840)
   {
      Print("Set verified ServerUtcMinutes and VerifiedFromUtc.");
      return INIT_PARAMETERS_INCORRECT;
   }
   aliases[0]=AudUsd; aliases[1]=EurUsd; aliases[2]=GbpUsd; aliases[3]=NzdUsd; aliases[4]=XauUsd;
   for(int i=0; i<5; i++)
   {
      if(StringLen(aliases[i]) < 1 || StringLen(aliases[i]) > 32) return INIT_PARAMETERS_INCORRECT;
      for(int k=0; k<StringLen(aliases[i]); k++)
         if(StringFind("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._#+-",StringSubstr(aliases[i],k,1)) < 0)
            return INIT_PARAMETERS_INCORRECT;
      for(int j=0; j<i; j++)
         if(aliases[i] == aliases[j]) return INIT_PARAMETERS_INCORRECT;
   }
   Print("VektorFX spool: ",TerminalInfoString(TERMINAL_COMMONDATA_PATH),"\\Files\\VektorFX");
   return EventSetTimer(2) ? INIT_SUCCEEDED : INIT_FAILED;
}

bool Ready(int i)
{
   string s = aliases[i];
   return SymbolSelect(s,true) && SymbolIsSynchronized(s)
      && SymbolInfoString(s,SYMBOL_CURRENCY_BASE) == StringSubstr(pairs[i],0,3)
      && SymbolInfoString(s,SYMBOL_CURRENCY_PROFIT) == "USD";
}

// Weekly quote schedule in server time. Include overnight sessions from yesterday.
string Session(string s, datetime server)
{
   MqlDateTime dt;
   if(!TimeToStruct(server,dt)) return "unknown";
   int sec = dt.hour*3600 + dt.min*60 + dt.sec;
   bool known = false;
   for(int back=0; back<7; back++)
   {
      ENUM_DAY_OF_WEEK day = (ENUM_DAY_OF_WEEK)((dt.day_of_week+7-back)%7);
      datetime start,stop;
      for(uint j=0; SymbolInfoSessionQuote(s,day,j,start,stop); j++)
      {
         known = true;
         if(stop <= start) stop += 86400;
         int at = sec + back*86400;
         if(at >= start && at < stop) return "open";
      }
   }
   return known ? "closed" : "unknown";
}

string Header(datetime utc)
{
   return StringFormat("{\"version\":1,\"generation\":%I64d,\"utc\":%I64d,\"offset\":%d,",
                       generation,(long)utc,ServerUtcMinutes);
}

void Quotes(string state, datetime utc)
{
   string body = Header(utc) + "\"state\":\"" + state + "\",\"pairs\":{";
   int n=0;
   if(state == "connected")
   {
      for(int i=0; i<5; i++)
      {
         if(!Ready(i)) continue;
         string s = aliases[i];
         MqlTick tick;
         if(!SymbolInfoTick(s,tick) || tick.time_msc/1000 - ServerUtcMinutes*60 < (long)VerifiedFromUtc || tick.bid <= 0 || tick.ask < tick.bid) continue;
         int d = (int)SymbolInfoInteger(s,SYMBOL_DIGITS);
         if(n++ > 0) body += ",";
         body += StringFormat("\"%s\":[\"%s\",%d,%I64d,%s,%s,\"%s\"]",pairs[i],s,d,tick.time_msc,
                              DoubleToString(tick.bid,d),DoubleToString(tick.ask,d),
                              Session(s,utc+ServerUtcMinutes*60));
      }
   }
   if(!Publish("quotes",body+"}}")) Print("Quote spool write failed: ",GetLastError());
}

void History(int i, int t)
{
   if(!Ready(i)) return;
   string s = aliases[i];
   MqlRates rates[];
   int count = CopyRates(s,periods[t],1,260,rates); // shift zero is forming
   if(count <= 0 || !SeriesInfoInteger(s,periods[t],SERIES_SYNCHRONIZED)) return;
   int d = (int)SymbolInfoInteger(s,SYMBOL_DIGITS);
   string body = Header(TimeGMT()) + StringFormat("\"symbol\":\"%s\",\"alias\":\"%s\",\"frame\":\"%s\",\"bars\":[",
                                                pairs[i],s,frames[t]);
   int written = 0;
   for(int k=0; k<count; k++)
   {
      if((long)rates[k].time - ServerUtcMinutes*60 < (long)VerifiedFromUtc) continue;
      if(written++ > 0) body += ",";
      body += StringFormat("[%I64d,%s,%s,%s,%s,%I64d]",(long)rates[k].time,
                           DoubleToString(rates[k].open,d),DoubleToString(rates[k].high,d),
                           DoubleToString(rates[k].low,d),DoubleToString(rates[k].close,d),rates[k].tick_volume);
   }
   if(written == 0) return;
   if(!Publish(pairs[i]+"-"+frames[t],body+"]}")) Print("History spool write failed: ",GetLastError());
}

void OnTimer()
{
   datetime utc = TimeGMT();
   bool connected = (bool)TerminalInfoInteger(TERMINAL_CONNECTED);
   if(!connected || MathAbs((long)TimeTradeServer()-(long)utc-ServerUtcMinutes*60) > 90)
   {
      online = false;
      Quotes(connected ? "clock_error" : "disconnected",utc);
      return;
   }
   if(!online)
   {
      generation = (long)utc*1000 + (long)(GetTickCount64()%1000);
      online = true;
   }
   Quotes("connected",utc);
   // Stagger history downloads so slow terminal synchronization can recover.
   for(int k=0; k<3; k++)
   {
      History(cursor%5,cursor/5);
      cursor = (cursor+1)%25;
   }
}

void OnDeinit(const int reason)
{
   EventKillTimer();
   if(reason == REASON_INITFAILED) return;
   Quotes("disconnected",TimeGMT());
}
