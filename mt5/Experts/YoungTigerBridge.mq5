#property strict
#property version   "1.10"
#property description "Young Tiger FX MT5 DEMO bridge with telemetry, guarded V1 controls and opt-in V2 broker execution."

#include "YoungTigerExecutionProtocolV2.mqh"

input string InpBridgeBaseUrl = "https://YOUR-BRIDGE-HOST";
input string InpBridgeToken = "";
input string InpAccountRef = "";
input string InpSymbolsCSV = "XAUUSD";
input long   InpBotMagicNumber = 62026001;
// Safe by default. Disable only after deliberate DEMO-terminal verification.
input bool   InpEmergencyStopActive = true;
input int    InpHeartbeatSeconds = 2;
input int    InpHttpTimeoutMs = 4000;

// DEMO command control is opt-in and remains disabled by default until the
// server-side queue is explicitly enabled after MetaEditor + terminal tests.
input bool   InpEnableDemoCommandControl = false;
// V2 execution is separate from V1 controls and remains OFF until MetaEditor compile
// and paired broker DEMO acceptance have passed.
input bool   InpEnableDemoExecutionProtocolV2 = false;
input int    InpCommandPollSeconds = 2;
input int    InpCommandLedgerMaxBytes = 2097152;

bool g_bot_enabled = false;
datetime g_last_command_poll = 0;
datetime g_last_v2_command_poll = 0;
string g_ledger_file = "";
string g_v2_ledger_file = "";
bool g_ready = false;
bool g_mode_ready = false;
bool g_snapshot_inventory_complete = true;
string g_snapshot_timestamp = "";
double g_snapshot_balance = 0.0;
long g_bound_login = 0;
string g_bound_server = "";
string g_last_error = "";
bool IsHexCharacter(const ushort ch);

bool IsUuid(const string value)
{
   if(StringLen(value) != 36) return false;
   for(int i=0; i<36; i++)
   {
      ushort ch=StringGetCharacter(value,i);
      if(i==8 || i==13 || i==18 || i==23)
      { if(ch!='-') return false; }
      else if(!IsHexCharacter(ch)) return false;
      if(i==14 && !((ch>='1' && ch<='8'))) return false;
      if(i==19 && !(ch=='8' || ch=='9' || ch=='a' || ch=='b' || ch=='A' || ch=='B')) return false;
   }
   return true;
}

bool IsIdempotencyKey(const string value)
{
   int n=StringLen(value);
   if(n<1 || n>128) return false;
   for(int i=0;i<n;i++)
   {
      ushort c=StringGetCharacter(value,i);
      bool ok=(c>='A' && c<='Z') || (c>='a' && c<='z') ||
              (c>='0' && c<='9') || c=='.' || c=='_' || c=='~' || c=='-';
      if(!ok) return false;
   }
   return true;
}

bool IsAsciiLine(const string value,const int maxLength)
{
   int n=StringLen(value);
   if(n<1 || n>maxLength) return false;
   for(int i=0;i<n;i++)
   {
      ushort c=StringGetCharacter(value,i);
      if(c<32 || c>126) return false;
   }
   return true;
}

bool IsValidLedgerRecord(const string &fields[],const int count)
{
   if(count!=5 || !IsUuid(fields[0]) || !IsIdempotencyKey(fields[1]) ||
      fields[2]!=fields[0]) return false;
   if(fields[3]=="PENDING" || fields[3]=="UNKNOWN" || fields[3]=="REJECTED")
      return fields[4]=="UNKNOWN";
   if(fields[3]=="APPLIED")
      return fields[4]=="STOPPED";
   return false;
}

bool AppendLedger(const string commandId,const string idem,const string outcome,const string state)
{
   if(!IsUuid(commandId) || !IsIdempotencyKey(idem)) return false;
   string fields[];
   string candidate=commandId+"|"+idem+"|"+commandId+"|"+outcome+"|"+state;
   if(StringSplit(candidate,'|',fields)!=5 || !IsValidLedgerRecord(fields,5)) return false;
   int handle=FileOpen(g_ledger_file,FILE_READ|FILE_WRITE|FILE_TXT|FILE_ANSI|FILE_COMMON|FILE_SHARE_READ);
   if(handle==INVALID_HANDLE) return false;
   ulong size=FileSize(handle);
   uint rowBytes=(uint)StringLen(candidate)+1;
   if(size>(ulong)InpCommandLedgerMaxBytes ||
      size+rowBytes>(ulong)InpCommandLedgerMaxBytes)
   { FileClose(handle); return false; }
   FileSeek(handle,0,SEEK_END);
   uint written=FileWriteString(handle,candidate+"\n");
   FileFlush(handle);
   ulong finalSize=FileSize(handle);
   FileClose(handle);
   return written==rowBytes && finalSize==size+rowBytes;
}

// Returns the latest durable result for this command. PENDING means a prior
// process stopped between journaling intent and recording its final state.
bool FindLedgerResult(const string commandId,string &idem,string &eventId,
                      string &outcome,string &state)
{
   int handle=FileOpen(g_ledger_file,FILE_READ|FILE_TXT|FILE_ANSI|FILE_COMMON|FILE_SHARE_READ);
   if(handle==INVALID_HANDLE) return false;
   bool found=false;
   while(!FileIsEnding(handle))
   {
      string row=FileReadString(handle);
      if(row=="") continue;
      string f[];
      int count=StringSplit(row,'|',f);
      if(!IsValidLedgerRecord(f,count))
      {
         // Corruption is never treated as an absent command: block application.
         idem="CORRUPT"; eventId=commandId; outcome="UNKNOWN"; state="UNKNOWN";
         FileClose(handle);
         return true;
      }
      if(f[0]==commandId)
      {
         bool validTransition=true;
         if(found)
         {
            if(idem!=f[1] || eventId!=f[2]) validTransition=false;
            else if(outcome=="PENDING")
               validTransition=(f[3]=="APPLIED" || f[3]=="UNKNOWN");
            else
               validTransition=(outcome==f[3] && state==f[4]);
         }
         if(!validTransition)
         {
            idem="CORRUPT"; eventId=commandId; outcome="UNKNOWN"; state="UNKNOWN";
            FileClose(handle);
            return true;
         }
         found=true; idem=f[1]; eventId=f[2]; outcome=f[3]; state=f[4];
      }
   }
   FileClose(handle);
   return found;
}

bool PostAck(const string commandId,const string eventId,
             const string outcome,const string terminalStatus,const string botState,
             const bool pendingOrdersCancelled=false)
{
   string cancellationFlag=pendingOrdersCancelled ? "1" : "0";
   string body="YTMT5ACK1|"+eventId+"|"+outcome+"|"+terminalStatus+"|"+botState+"|"+cancellationFlag+"\n";
   string url=InpBridgeBaseUrl+"/v1/terminal/commands/"+commandId+"/ack.txt";
   string headers="Content-Type: text/plain; charset=us-ascii\r\n"
                  "Accept: text/plain\r\n"
                  "Authorization: Bearer "+InpBridgeToken+"\r\n"
                  "X-MT5-Account-Ref: "+InpAccountRef+"\r\n";
   char request_data[],response_data[];
   string response_headers;
   int copied=StringToCharArray(body,request_data,0,WHOLE_ARRAY,CP_UTF8);
   if(copied<=1) return false;
   ArrayResize(request_data,copied-1);
   ResetLastError();
   int status=WebRequest("POST",url,headers,InpHttpTimeoutMs,
                         request_data,response_data,response_headers);
   if(status!=200) return false;
   string response=CharArrayToString(response_data,0,WHOLE_ARRAY,CP_UTF8);
   return (StringFind(response,"YTMT5ACKED1|"+eventId+"|")==0);
}

bool IsBotPendingOrderType(const ENUM_ORDER_TYPE type)
{
   return type==ORDER_TYPE_BUY_LIMIT || type==ORDER_TYPE_SELL_LIMIT ||
          type==ORDER_TYPE_BUY_STOP || type==ORDER_TYPE_SELL_STOP ||
          type==ORDER_TYPE_BUY_STOP_LIMIT || type==ORDER_TYPE_SELL_STOP_LIMIT;
}

// Cancel only pending orders owned by this EA's magic number. Open positions
// are deliberately left alone and continue to receive broker-side protection.
bool CancelBotPendingOrders()
{
   bool allConfirmed=true;
   for(int i=OrdersTotal()-1;i>=0;i--)
   {
      ulong ticket=OrderGetTicket(i);
      if(ticket==0 || !OrderSelect(ticket))
      {
         // An unreadable inventory row means cancellation cannot be proven.
         allConfirmed=false;
         Print("Young Tiger STOP could not inspect pending-order inventory row. Index=",i);
         continue;
      }
      if(OrderGetInteger(ORDER_MAGIC)!=InpBotMagicNumber) continue;
      ENUM_ORDER_TYPE type=(ENUM_ORDER_TYPE)OrderGetInteger(ORDER_TYPE);
      if(!IsBotPendingOrderType(type)) continue;

      MqlTradeRequest request;
      MqlTradeResult result;
      ZeroMemory(request);
      ZeroMemory(result);
      request.action=TRADE_ACTION_REMOVE;
      request.order=ticket;
      request.magic=(ulong)InpBotMagicNumber;
      ResetLastError();
      bool submitted=OrderSend(request,result);
      uint retcode=result.retcode;
      if(!submitted || retcode!=TRADE_RETCODE_DONE)
      {
         allConfirmed=false;
         Print("Young Tiger STOP could not confirm pending-order cancellation. Ticket=",
               ticket," retcode=",retcode," terminal_error=",GetLastError());
         continue;
      }

      // Re-read terminal state; an accepted remove request is not enough.
      if(OrderSelect(ticket))
      {
         allConfirmed=false;
         Print("Young Tiger STOP pending order still exists after remove response. Ticket=",ticket);
      }
   }

   // Final account-wide pass ensures no bot-owned pending order remains.
   for(int j=OrdersTotal()-1;j>=0;j--)
   {
      ulong remainingTicket=OrderGetTicket(j);
      if(remainingTicket==0 || !OrderSelect(remainingTicket))
      {
         // Fail closed: never report STOPPED while any order row is ambiguous.
         allConfirmed=false;
         Print("Young Tiger STOP final pending-order inventory is incomplete. Index=",j);
         continue;
      }
      if(OrderGetInteger(ORDER_MAGIC)!=InpBotMagicNumber) continue;
      ENUM_ORDER_TYPE remainingType=(ENUM_ORDER_TYPE)OrderGetInteger(ORDER_TYPE);
      if(IsBotPendingOrderType(remainingType)) allConfirmed=false;
   }
   return allConfirmed;
}

bool ApplyStopCommand(const string commandId,const string idem)
{
   g_bot_enabled=false;
   string globalKey="YT.BOT."+InpAccountRef;
   bool persisted=(GlobalVariableSet(globalKey,0.0)!=0);
   GlobalVariablesFlush();
   bool pendingOrdersCancelled=CancelBotPendingOrders();
   if(!persisted || !pendingOrdersCancelled)
   {
      AppendLedger(commandId,idem,"UNKNOWN","UNKNOWN");
      return PostAck(commandId,commandId,"UNKNOWN","UNCONFIRMED","UNKNOWN");
   }

   if(!AppendLedger(commandId,idem,"APPLIED","STOPPED"))
      return PostAck(commandId,commandId,"UNKNOWN","UNCONFIRMED","UNKNOWN");
   return PostAck(commandId,commandId,"APPLIED","CONFIRMED","STOPPED",true);
}

bool ProcessCommandLine(const string line)
{
   if(!IsBoundDemoAccountCurrent() || !IsAsciiLine(line,512)) return false;
   string f[];
   if(StringSplit(line,'|',f)!=7) return false;
   if(f[0]!="YTMT5CMD1" || !IsUuid(f[1]) || !IsUuid(f[2]) ||
      f[2]!=InpAccountRef || f[3]!="DEMO" ||
      (f[4]!="START_BOT" && f[4]!="STOP_BOT") ||
      !IsIdempotencyKey(f[5])) return false;
   if(StringLen(f[6])<1 || StringLen(f[6])>11) return false;
   for(int j=0;j<StringLen(f[6]);j++)
   { ushort c=StringGetCharacter(f[6],j); if(c<'0'||c>'9') return false; }
   long expiry=StringToInteger(f[6]);
   long now=(long)TimeGMT();
   if(expiry<=now || expiry-now>60) return false;

   string idem="",eventId="",outcome="",state="";
   if(FindLedgerResult(f[1],idem,eventId,outcome,state))
   {
      if(idem=="CORRUPT")
         return PostAck(f[1],f[1],"UNKNOWN","UNCONFIRMED","UNKNOWN");
      // A previously journaled command is never applied twice. If it was
      // interrupted while PENDING, report UNKNOWN and require operator review.
      if(idem!=f[5] || eventId!=f[1]) return false;
      if(outcome=="APPLIED")
         return PostAck(f[1],eventId,"APPLIED","CONFIRMED",state,true);
      if(outcome=="REJECTED")
         return PostAck(f[1],eventId,"REJECTED","UNCONFIRMED","UNKNOWN");
      // A STOP interrupted after its durable PENDING record is safe to resume:
      // disabling is idempotent and cancellation is re-verified from broker state.
      if(outcome=="PENDING" && f[4]=="STOP_BOT")
         return ApplyStopCommand(f[1],f[5]);
      return PostAck(f[1],eventId,"UNKNOWN","UNCONFIRMED","UNKNOWN");
   }

   // This build has no strategy or broker order executor. Refuse START rather
   // than falsely reporting RUNNING. Keep the rejection durable and replayable.
   if(f[4]=="START_BOT")
   {
      // Reject START: no strategy or broker order executor exists in this EA build.
      if(!AppendLedger(f[1],f[5],"REJECTED","UNKNOWN")) return false;
      return PostAck(f[1],f[1],"REJECTED","UNCONFIRMED","UNKNOWN");
   }

   // STOP persists intent, disables future entries, then cancels only bot-owned
   // pending orders. Existing bot positions remain open and protected.
   if(!AppendLedger(f[1],f[5],"PENDING","UNKNOWN")) return false;
   return ApplyStopCommand(f[1],f[5]);
}

void PollDemoCommands()
{
   if(!InpEnableDemoCommandControl || !g_ready || !g_mode_ready ||
      !IsBoundDemoAccountCurrent() ||
      TimeCurrent()-g_last_command_poll<InpCommandPollSeconds) return;
   g_last_command_poll=TimeCurrent();
   if(!TerminalInfoInteger(TERMINAL_CONNECTED)) return;

   string url=InpBridgeBaseUrl+"/v1/terminal/commands.txt";
   string headers="Accept: text/plain\r\n"
                  "Authorization: Bearer "+InpBridgeToken+"\r\n"
                  "X-MT5-Account-Ref: "+InpAccountRef+"\r\n";
   char request_data[],response_data[];
   string response_headers;
   ArrayResize(request_data,0);
   ResetLastError();
   int status=WebRequest("GET",url,headers,InpHttpTimeoutMs,
                         request_data,response_data,response_headers);
   if(status!=200) return;
   string response=CharArrayToString(response_data,0,WHOLE_ARRAY,CP_UTF8);
   if(StringLen(response)<1 || StringLen(response)>4096) return;
   string lines[];
   int count=StringSplit(response,'\n',lines);
   if(count<1 || count>6) return;
   string emptyRecord="YTMT5EMPTY1|"+InpAccountRef+"|DEMO";
   for(int i=0;i<count;i++)
   {
      string line=lines[i];
      if(line=="") continue;
      // The empty-queue marker is a complete record, not a prefix. Any
      // additional field or trailing data is a protocol violation.
      if(line==emptyRecord) continue;
      if(StringFind(line,"YTMT5CMD1|")==0)
      {
         if(!ProcessCommandLine(line))
            Print("Young Tiger MT5 rejected malformed, expired or unprocessable DEMO command.");
         continue;
      }
      // Never silently accept an unknown response record. Error records from
      // the bridge are intentionally non-executable and remain fail-closed.
      Print("Young Tiger MT5 rejected an unknown DEMO command response record.");
      return;
   }
}


bool IsHexCharacter(const ushort ch)
{
   return (ch >= '0' && ch <= '9') ||
          (ch >= 'a' && ch <= 'f') ||
          (ch >= 'A' && ch <= 'F');
}

bool IsValidAccountRef(const string value)
{
   // Match the server's strict RFC 4122 UUID contract, including version and
   // variant bits. Shape-only validation could admit values the API rejects.
   if(StringLen(value) != 36) return false;
   for(int i = 0; i < 36; i++)
   {
      ushort ch = StringGetCharacter(value, i);
      if(i == 8 || i == 13 || i == 18 || i == 23)
      {
         if(ch != '-') return false;
      }
      else if(!IsHexCharacter(ch)) return false;
      if(i == 14 && !(ch >= '1' && ch <= '8')) return false;
      if(i == 19 && !(ch == '8' || ch == '9' || ch == 'a' || ch == 'b' ||
                      ch == 'A' || ch == 'B')) return false;
   }
   return true;
}

// Header values must be printable ASCII without whitespace or CR/LF.
// This prevents user-supplied inputs from injecting additional HTTP headers.
bool IsSafeHeaderValue(const string value, const int min_length, const int max_length)
{
   int length = StringLen(value);
   if(length < min_length || length > max_length) return false;
   for(int i = 0; i < length; i++)
   {
      ushort ch = StringGetCharacter(value, i);
      if(ch < 33 || ch > 126) return false;
   }
   return true;
}

bool IsSafeBridgeUrl(const string value)
{
   if(StringFind(value, "https://") != 0 || StringLen(value) > 240)
      return false;
   if(StringFind(value, "?") >= 0 || StringFind(value, "#") >= 0 ||
      StringGetCharacter(value, StringLen(value) - 1) == '/')
      return false;
   for(int i = 0; i < StringLen(value); i++)
   {
      ushort ch = StringGetCharacter(value, i);
      if(ch <= 32 || ch == 127) return false;
   }
   return true;
}

bool IsSafeSymbolsList(const string value)
{
   if(StringLen(value) < 1 || StringLen(value) > 1024) return false;
   string symbols[];
   int count = StringSplit(value, ',', symbols);
   if(count < 1 || count > 32) return false;
   for(int i = 0; i < count; i++)
   {
      StringTrimLeft(symbols[i]);
      StringTrimRight(symbols[i]);
      int length = StringLen(symbols[i]);
      if(length < 1 || length > 32) return false;
      for(int j = 0; j < length; j++)
      {
         ushort ch = StringGetCharacter(symbols[i], j);
         bool allowed = (ch >= 'A' && ch <= 'Z') ||
                        (ch >= 'a' && ch <= 'z') ||
                        (ch >= '0' && ch <= '9') ||
                        ch == '.' || ch == '_' || ch == '-';
         if(!allowed) return false;
      }
      for(int prior = 0; prior < i; prior++)
      {
         if(symbols[i] == symbols[prior]) return false;
      }
   }
   return true;
}

string JsonEscape(const string value)
{
   string out = "";
   for(int i = 0; i < StringLen(value); i++)
   {
      ushort ch = StringGetCharacter(value, i);
      if(ch == '\\') out += "\\\\";
      else if(ch == '"') out += "\\\"";
      else if(ch == 8) out += "\\b";
      else if(ch == 9) out += "\\t";
      else if(ch == 10) out += "\\n";
      else if(ch == 12) out += "\\f";
      else if(ch == 13) out += "\\r";
      else if(ch < 32) out += StringFormat("\\u%04X", (int)ch);
      else out += StringSubstr(value, i, 1);
   }
   return out;
}
string IsoUtcNow()
{
   MqlDateTime dt;
   TimeToStruct(TimeGMT(), dt);
   return StringFormat("%04d-%02d-%02dT%02d:%02d:%02dZ",
                       dt.year, dt.mon, dt.day, dt.hour, dt.min, dt.sec);
}

string CurrentAccountMode()
{
   ENUM_ACCOUNT_TRADE_MODE mode = (ENUM_ACCOUNT_TRADE_MODE)AccountInfoInteger(ACCOUNT_TRADE_MODE);
   if(mode == ACCOUNT_TRADE_MODE_DEMO) return "DEMO";
   if(mode == ACCOUNT_TRADE_MODE_REAL) return "REAL";
   return "UNKNOWN";
}

bool IsBoundDemoAccountCurrent()
{
   return g_mode_ready && CurrentAccountMode()=="DEMO" &&
          g_bound_login>0 &&
          AccountInfoInteger(ACCOUNT_LOGIN)==g_bound_login &&
          AccountInfoString(ACCOUNT_SERVER)==g_bound_server;
}

bool SendJson(const string path, const string body)
{
   if(!g_ready || !g_mode_ready)
      return false;

   string url = InpBridgeBaseUrl + path;
   string headers = "Content-Type: application/json\r\n"
                    "Accept: application/json\r\n"
                    "Authorization: Bearer " + InpBridgeToken + "\r\n" +
                    "X-MT5-Account-Ref: " + InpAccountRef + "\r\n";
   char request_data[];
   char response_data[];
   string response_headers;
   int copied = StringToCharArray(body, request_data, 0, WHOLE_ARRAY, CP_UTF8);
   if(copied <= 1)
   {
      g_last_error = "JSON body encoding failed";
      return false;
   }
   ArrayResize(request_data, copied - 1);

   ResetLastError();
   int status = WebRequest("POST", url, headers, InpHttpTimeoutMs,
                           request_data, response_data, response_headers);
   if(status < 200 || status >= 300)
   {
      g_last_error = StringFormat("Bridge HTTP status=%d terminal_error=%d",
                                  status, GetLastError());
      return false;
   }
   g_last_error = "";
   return true;
}

int CurrentBrokerUtcOffsetSeconds()
{
   datetime serverNow=TimeTradeServer();
   datetime utcNow=TimeGMT();
   if(serverNow<=0 || utcNow<=0) return 2147483647;
   int offset=(int)MathRound((double)(serverNow-utcNow)/60.0)*60;
   if(offset < -50400 || offset > 50400) return 2147483647;
   return offset;
}

string BuildCandleSnapshots(const string symbol,const ENUM_TIMEFRAMES timeframe,const int count)
{
   int brokerUtcOffsetSeconds=CurrentBrokerUtcOffsetSeconds();
   if(brokerUtcOffsetSeconds==2147483647) return "";
   MqlRates rates[];
   ArraySetAsSeries(rates,false);
   int copied=CopyRates(symbol,timeframe,1,count,rates);
   if(copied!=count)
   {
      Print("Young Tiger candle history unavailable; broker snapshot remains publishable. Symbol=",symbol,
            " timeframe=",EnumToString(timeframe)," requested=",count," copied=",copied);
      return "";
   }
   int interval=PeriodSeconds(timeframe);
   if(interval<=0)
   {
      return "";
   }
   string json="[";
   for(int i=0;i<count;i++)
   {
      // MT5 candle open times use broker-server time; the bridge contract is UTC.
      long epoch=(long)rates[i].time-(long)brokerUtcOffsetSeconds;
      if(epoch<=0 || epoch%interval!=0 ||
         rates[i].open<=0 || rates[i].high<rates[i].low ||
         rates[i].low<=0 || rates[i].open<rates[i].low ||
         rates[i].open>rates[i].high || rates[i].close<rates[i].low ||
         rates[i].close>rates[i].high ||
         (i>0 && ((long)rates[i-1].time-(long)brokerUtcOffsetSeconds)>=epoch))
      {
         Print("Young Tiger candle history invalid or out of order; broker snapshot remains publishable. Symbol=",symbol,
               " timeframe=",EnumToString(timeframe)," index=",i);
         return "";
      }
      if(i>0) json+=",";
      json+=StringFormat("{\"epoch\":%I64d,\"open\":%.10f,\"high\":%.10f,\"low\":%.10f,\"close\":%.10f}",
                         epoch,rates[i].open,rates[i].high,rates[i].low,rates[i].close);
   }
   json+="]";
   return json;
}

string BuildSymbolSnapshots()
{
   string symbols[];
   int count = StringSplit(InpSymbolsCSV, ',', symbols);
   string json = "[";
   bool first = true;
   for(int i = 0; i < count; i++)
   {
      string symbol = symbols[i];
      StringTrimLeft(symbol);
      StringTrimRight(symbol);
      if(symbol == "" || !SymbolSelect(symbol, true))
      {
         g_snapshot_inventory_complete = false;
         Print("Young Tiger snapshot incomplete: configured symbol is unavailable: ", symbol);
         continue;
      }
      MqlTick tick;
      if(!SymbolInfoTick(symbol, tick) || tick.bid <= 0 || tick.ask < tick.bid ||
          tick.time_msc <= 0)
      {
         g_snapshot_inventory_complete = false;
         Print("Young Tiger snapshot incomplete: configured symbol has no valid broker tick: ", symbol);
         continue;
      }
      int brokerUtcOffsetSeconds=CurrentBrokerUtcOffsetSeconds();
      if(brokerUtcOffsetSeconds==2147483647)
      {
         g_snapshot_inventory_complete = false;
         Print("Young Tiger snapshot incomplete: broker UTC offset is unavailable.");
         continue;
      }
      long quoteTimeUtcMsc=tick.time_msc-(long)brokerUtcOffsetSeconds*1000;
      if(quoteTimeUtcMsc<=0)
      {
         g_snapshot_inventory_complete = false;
         Print("Young Tiger snapshot incomplete: normalized UTC quote time is invalid.");
         continue;
      }
      long digits = SymbolInfoInteger(symbol, SYMBOL_DIGITS);
      long trade_mode = SymbolInfoInteger(symbol, SYMBOL_TRADE_MODE);
      string currency_base = SymbolInfoString(symbol, SYMBOL_CURRENCY_BASE);
      string currency_profit = SymbolInfoString(symbol, SYMBOL_CURRENCY_PROFIT);
      string currency_margin = SymbolInfoString(symbol, SYMBOL_CURRENCY_MARGIN);
      string m1Candles=BuildCandleSnapshots(symbol,PERIOD_M1,180);
      string m5Candles=BuildCandleSnapshots(symbol,PERIOD_M5,120);
      string m15Candles=BuildCandleSnapshots(symbol,PERIOD_M15,60);
      string h1Candles=BuildCandleSnapshots(symbol,PERIOD_H1,40);
      string h4Candles=BuildCandleSnapshots(symbol,PERIOD_H4,30);
      if(!first) json += ",";
      first = false;
      string symbolJson=StringFormat(
         "{\"symbol\":\"%s\",\"digits\":%d,\"point\":%.10f,"
         "\"tradeTickSize\":%.10f,\"tradeTickValue\":%.10f,\"tradeTickValueLoss\":%.10f,"
         "\"contractSize\":%.10f,\"volumeMin\":%.8f,"
         "\"volumeMax\":%.8f,\"volumeStep\":%.8f,"
         "\"stopsLevelPoints\":%d,\"freezeLevelPoints\":%d,"
         "\"tradeMode\":%d,\"currencyBase\":\"%s\","
         "\"currencyProfit\":\"%s\",\"currencyMargin\":\"%s\","
         "\"bid\":%.10f,\"ask\":%.10f,"
         "\"quoteTimeMsc\":%I64d,\"tradeAllowed\":%s}",
         JsonEscape(symbol), (int)digits,
         SymbolInfoDouble(symbol, SYMBOL_POINT),
         SymbolInfoDouble(symbol, SYMBOL_TRADE_TICK_SIZE),
         SymbolInfoDouble(symbol, SYMBOL_TRADE_TICK_VALUE),
         SymbolInfoDouble(symbol, SYMBOL_TRADE_TICK_VALUE_LOSS),
         SymbolInfoDouble(symbol, SYMBOL_TRADE_CONTRACT_SIZE),
         SymbolInfoDouble(symbol, SYMBOL_VOLUME_MIN),
         SymbolInfoDouble(symbol, SYMBOL_VOLUME_MAX),
         SymbolInfoDouble(symbol, SYMBOL_VOLUME_STEP),
         (int)SymbolInfoInteger(symbol, SYMBOL_TRADE_STOPS_LEVEL),
         (int)SymbolInfoInteger(symbol, SYMBOL_TRADE_FREEZE_LEVEL),
         (int)trade_mode, JsonEscape(currency_base),
         JsonEscape(currency_profit), JsonEscape(currency_margin),
         tick.bid, tick.ask, quoteTimeUtcMsc,
         (trade_mode != SYMBOL_TRADE_MODE_DISABLED ? "true" : "false")
      );
      if(m1Candles!="" && m5Candles!="" && m15Candles!="" && h1Candles!="" && h4Candles!="")
      {
         int last=StringLen(symbolJson)-1;
         symbolJson=StringSubstr(symbolJson,0,last)+StringFormat(
            ",\"m1Candles\":%s,\"m5Candles\":%s,\"m15Candles\":%s,"
            "\"h1Candles\":%s,\"h4Candles\":%s}",
            m1Candles,m5Candles,m15Candles,h1Candles,h4Candles);
      }
      json+=symbolJson;
   }
   json += "]";
   return json;
}

string BuildPositionSnapshots()
{
   string json = "[";
   bool first = true;
   int total = PositionsTotal();
   for(int i = 0; i < total; i++)
   {
      ulong ticket = PositionGetTicket(i);
      if(ticket == 0 || !PositionSelectByTicket(ticket))
      {
         g_snapshot_inventory_complete = false;
         Print("Young Tiger snapshot incomplete: cannot inspect position inventory row ", i);
         continue;
      }

      string symbol = PositionGetString(POSITION_SYMBOL);
      ENUM_POSITION_TYPE type = (ENUM_POSITION_TYPE)PositionGetInteger(POSITION_TYPE);
      string direction = (type == POSITION_TYPE_BUY ? "BUY" : "SELL");
      long magic = PositionGetInteger(POSITION_MAGIC);
      string source = (InpBotMagicNumber > 0 && magic == InpBotMagicNumber)
                      ? "BOT" : "MANUAL";
      double floatingProfit=PositionGetDouble(POSITION_PROFIT);
      double floatingSwap=PositionGetDouble(POSITION_SWAP);
      if(!MathIsValidNumber(floatingProfit) || !MathIsValidNumber(floatingSwap))
      {
         g_snapshot_inventory_complete=false;
         Print("Young Tiger snapshot incomplete: position floating valuation is unreadable. Ticket=",ticket);
         continue;
      }
      // The account guard tracks net open-position floating P/L, including swap.
      double netFloatingProfit=floatingProfit+floatingSwap;
      if(!MathIsValidNumber(netFloatingProfit))
      {
         g_snapshot_inventory_complete=false;
         Print("Young Tiger snapshot incomplete: net floating valuation overflowed. Ticket=",ticket);
         continue;
      }
      double entryPrice=PositionGetDouble(POSITION_PRICE_OPEN);
      double stopLoss=PositionGetDouble(POSITION_SL);
      double positionVolume=PositionGetDouble(POSITION_VOLUME);
      double stopRiskAccountCurrency=0.0;
      string stopRiskStatus=(source=="BOT" ? "UNAVAILABLE" : "NOT_APPLICABLE");
      if(source=="BOT" && stopLoss>0 && AccountInfoString(ACCOUNT_CURRENCY)=="USD")
      {
         double pnlAtStop=0.0;
         ENUM_ORDER_TYPE riskOrderType=(type==POSITION_TYPE_BUY ? ORDER_TYPE_BUY : ORDER_TYPE_SELL);
         if(OrderCalcProfit(riskOrderType,symbol,positionVolume,entryPrice,stopLoss,pnlAtStop) &&
            MathIsValidNumber(pnlAtStop))
         {
            stopRiskAccountCurrency=MathCeil(MathMax(0.0,-pnlAtStop)*100000000.0)/100000000.0;
            stopRiskStatus="VERIFIED";
         }
      }
      if(source=="BOT" && stopRiskStatus!="VERIFIED")
      {
         g_snapshot_inventory_complete=false;
         Print("Young Tiger snapshot incomplete: bot position stop risk cannot be verified. Ticket=",ticket);
      }
      if(!first) json += ",";
      first = false;
      json += StringFormat(
         "{\"ticket\":\"%I64u\",\"positionIdentifier\":\"%I64u\",\"symbol\":\"%s\","
         "\"direction\":\"%s\",\"volume\":%.8f,"
         "\"entryPrice\":%.10f,\"stopLoss\":%.10f,\"takeProfit\":%.10f,"
         "\"stopRiskAccountCurrency\":%.8f,\"stopRiskStatus\":\"%s\","
         "\"profitAccountCurrency\":%.2f,\"profitCurrency\":\"%s\","
         "\"magic\":%I64d,\"sourceHint\":\"%s\","
         "\"accountRef\":\"%s\",\"accountMode\":\"%s\"}",
         ticket, PositionGetInteger(POSITION_IDENTIFIER), JsonEscape(symbol), direction,
         positionVolume, entryPrice, stopLoss, PositionGetDouble(POSITION_TP),
         stopRiskAccountCurrency, stopRiskStatus, netFloatingProfit,
         JsonEscape(AccountInfoString(ACCOUNT_CURRENCY)),
         magic, source, JsonEscape(InpAccountRef), CurrentAccountMode()
      );
   }
   json += "]";
   return json;
}
string BuildPendingOrderSnapshots()
{
   string json = "[";
   bool first = true;
   int total = OrdersTotal();
   if(total > 500)
   {
      g_snapshot_inventory_complete = false;
      Print("Young Tiger snapshot incomplete: pending-order inventory exceeds the 500-record safety bound.");
      return json + "]";
   }
   for(int i = 0; i < total; i++)
   {
      ulong ticket = OrderGetTicket(i);
      if(ticket == 0 || !OrderSelect(ticket))
      {
         g_snapshot_inventory_complete = false;
         Print("Young Tiger snapshot incomplete: cannot inspect pending-order inventory row ", i);
         continue;
      }
      string symbol = OrderGetString(ORDER_SYMBOL);
      double initialVolume = OrderGetDouble(ORDER_VOLUME_INITIAL);
      double currentVolume = OrderGetDouble(ORDER_VOLUME_CURRENT);
      double priceOpen = OrderGetDouble(ORDER_PRICE_OPEN);
      double riskEntryPrice = priceOpen;
      double stopLoss = OrderGetDouble(ORDER_SL);
      double takeProfit = OrderGetDouble(ORDER_TP);
      long magic = OrderGetInteger(ORDER_MAGIC);
      long setupTimeMsc = OrderGetInteger(ORDER_TIME_SETUP_MSC);
      ENUM_ORDER_TYPE orderType=(ENUM_ORDER_TYPE)OrderGetInteger(ORDER_TYPE);
      if(symbol == "" ||
         !MathIsValidNumber(initialVolume) || initialVolume <= 0 ||
         !MathIsValidNumber(currentVolume) || currentVolume <= 0 ||
         currentVolume > initialVolume ||
         !MathIsValidNumber(priceOpen) || priceOpen <= 0 ||
         !MathIsValidNumber(stopLoss) || stopLoss < 0 ||
         !MathIsValidNumber(takeProfit) || takeProfit < 0 ||
         magic < 0 || setupTimeMsc <= 0)
      {
         g_snapshot_inventory_complete = false;
         Print("Young Tiger snapshot incomplete: pending-order row has unreadable broker fields. Ticket=",ticket);
         continue;
      }
      string stopRiskStatus=(magic==InpBotMagicNumber ? "UNAVAILABLE" : "NOT_APPLICABLE");
      double stopRiskAccountCurrency=0.0;
      bool isBuy=(orderType==ORDER_TYPE_BUY_LIMIT || orderType==ORDER_TYPE_BUY_STOP || orderType==ORDER_TYPE_BUY_STOP_LIMIT);
      bool isSell=(orderType==ORDER_TYPE_SELL_LIMIT || orderType==ORDER_TYPE_SELL_STOP || orderType==ORDER_TYPE_SELL_STOP_LIMIT);
      if(orderType==ORDER_TYPE_BUY_STOP_LIMIT || orderType==ORDER_TYPE_SELL_STOP_LIMIT)
      {
         riskEntryPrice=OrderGetDouble(ORDER_PRICE_STOPLIMIT);
         if(!MathIsValidNumber(riskEntryPrice) || riskEntryPrice<=0) riskEntryPrice=0.0;
      }
      if(magic==InpBotMagicNumber && stopLoss>0 && riskEntryPrice>0 &&
         AccountInfoString(ACCOUNT_CURRENCY)=="USD" && (isBuy || isSell))
      {
         double pnlAtStop=0.0;
         ENUM_ORDER_TYPE riskOrderType=(isBuy ? ORDER_TYPE_BUY : ORDER_TYPE_SELL);
         if(OrderCalcProfit(riskOrderType,symbol,currentVolume,riskEntryPrice,stopLoss,pnlAtStop) && MathIsValidNumber(pnlAtStop))
         {
            stopRiskAccountCurrency=MathCeil(MathMax(0.0,-pnlAtStop)*100000000.0)/100000000.0;
            stopRiskStatus="VERIFIED";
         }
      }
      if(magic==InpBotMagicNumber && stopRiskStatus!="VERIFIED")
      {
         g_snapshot_inventory_complete=false;
         Print("Young Tiger snapshot incomplete: bot pending-order stop risk cannot be verified. Ticket=",ticket);
      }
      if(!first) json += ",";
      first = false;
      json += StringFormat(
         "{\"ticket\":\"%I64u\",\"symbol\":\"%s\","
         "\"orderType\":%d,\"volumeInitial\":%.8f,\"volumeCurrent\":%.8f,"
         "\"priceOpen\":%.10f,\"stopLoss\":%.10f,\"takeProfit\":%.10f,"
         "\"stopRiskAccountCurrency\":%.8f,\"stopRiskStatus\":\"%s\","
         "\"magic\":%I64d,\"setupTimeMsc\":%I64d}",
         ticket, JsonEscape(symbol), (int)orderType, initialVolume, currentVolume,
         priceOpen, stopLoss, takeProfit, stopRiskAccountCurrency, stopRiskStatus, magic, setupTimeMsc
      );
   }
   json += "]";
   return json;
}
string BuildRecentDealSnapshots()
{
   string json = "[";
   bool first = true;
   datetime toTime = TimeCurrent();
   datetime fromTime = toTime - 86400;
   if(HistorySelect(fromTime, toTime))
   {
      int total = HistoryDealsTotal();
      if(total > 100)
      {
         g_snapshot_inventory_complete = false;
         Print("Young Tiger snapshot incomplete: recent broker deal history exceeds the 100-record server evidence bound.");
         return json + "]";
      }
      for(int i = 0; i < total; i++)
      {
         ulong ticket = HistoryDealGetTicket(i);
         if(ticket == 0) continue;
         string symbol = HistoryDealGetString(ticket, DEAL_SYMBOL);
         double volume = HistoryDealGetDouble(ticket, DEAL_VOLUME);
         double price = HistoryDealGetDouble(ticket, DEAL_PRICE);
         if(symbol == "" || volume <= 0 || price <= 0) continue;
         if(!first) json += ",";
         first = false;
         json += StringFormat(
            "{\"ticket\":\"%I64u\",\"orderTicket\":\"%I64u\","
            "\"positionId\":\"%I64u\",\"symbol\":\"%s\","
            "\"dealType\":%d,\"entryType\":%d,\"volume\":%.8f,"
            "\"price\":%.10f,\"profit\":%.2f,\"commission\":%.2f,"
            "\"swap\":%.2f,\"magic\":%I64d,\"timeMsc\":%I64d}",
            ticket, HistoryDealGetInteger(ticket, DEAL_ORDER),
            HistoryDealGetInteger(ticket, DEAL_POSITION_ID), JsonEscape(symbol),
            (int)HistoryDealGetInteger(ticket, DEAL_TYPE),
            (int)HistoryDealGetInteger(ticket, DEAL_ENTRY), volume, price,
            HistoryDealGetDouble(ticket, DEAL_PROFIT),
            HistoryDealGetDouble(ticket, DEAL_COMMISSION),
            HistoryDealGetDouble(ticket, DEAL_SWAP),
            HistoryDealGetInteger(ticket, DEAL_MAGIC),
            HistoryDealGetInteger(ticket, DEAL_TIME_MSC)
         );
      }
   }
   else
   {
      g_snapshot_inventory_complete = false;
      Print("Young Tiger snapshot incomplete: broker deal history could not be selected.");
   }
   json += "]";
   return json;
}


string IsoUtcFromTime(const datetime value)
{
   MqlDateTime dt;
   TimeToStruct(value,dt);
   return StringFormat("%04d-%02d-%02dT%02d:%02d:%02dZ",
                       dt.year,dt.mon,dt.day,dt.hour,dt.min,dt.sec);
}

// Collect every broker-account deal from the broker's current calendar-day
// boundary. Any unreadable row, unsupported count, or failed HistorySelect
// withholds the whole snapshot; the server independently validates the envelope.
string BuildBrokerDayHistorySnapshot()
{
   datetime serverNow=TimeTradeServer();
   datetime utcNow=TimeGMT();
   // Broker offsets are minute-granular; round away sub-second quote/clock skew.
   int utcOffset=(int)MathRound((double)(serverNow-utcNow)/60.0)*60;
   g_snapshot_timestamp=IsoUtcFromTime(utcNow);
   g_snapshot_balance=AccountInfoDouble(ACCOUNT_BALANCE);
   if(utcOffset < -50400 || utcOffset > 50400)
   {
      return "{}";
   }

   MqlDateTime brokerDay;
   TimeToStruct(serverNow,brokerDay);
   brokerDay.hour=0;
   brokerDay.min=0;
   brokerDay.sec=0;
   datetime dayStartServer=StructToTime(brokerDay);
   if(dayStartServer<=0 || !HistorySelect(dayStartServer,serverNow))
   {
      Print("Young Tiger snapshot incomplete: full broker-day history selection failed.");
      return "{}";
   }

   int total=HistoryDealsTotal();
   if(total<0 || total>250)
   {
      Print("Young Tiger snapshot incomplete: broker-day deal history exceeds the 250-record safety bound.");
      return "{}";
   }

   string deals="[";
   for(int i=0;i<total;i++)
   {
      ulong ticket=HistoryDealGetTicket(i);
      if(ticket==0)
      {
            return "{}";
      }
      long dealType=HistoryDealGetInteger(ticket,DEAL_TYPE);
      long timeMsc=HistoryDealGetInteger(ticket,DEAL_TIME_MSC);
      double profit=HistoryDealGetDouble(ticket,DEAL_PROFIT);
      double commission=HistoryDealGetDouble(ticket,DEAL_COMMISSION);
      double swap=HistoryDealGetDouble(ticket,DEAL_SWAP);
      double fee=HistoryDealGetDouble(ticket,DEAL_FEE);
      if(dealType<0 || dealType>17 || timeMsc<=0 ||
         !MathIsValidNumber(profit) || !MathIsValidNumber(commission) ||
         !MathIsValidNumber(swap) || !MathIsValidNumber(fee))
      {
            Print("Young Tiger snapshot incomplete: broker-day deal has unsupported or unreadable financial fields. Ticket=",ticket);
         return "{}";
      }
      if(i>0) deals+=",";
      deals+=StringFormat(
         "{\"ticket\":\"%I64u\",\"dealType\":%d,\"timeMsc\":%I64d,"
         "\"profit\":%.8f,\"commission\":%.8f,\"swap\":%.8f,\"fee\":%.8f}",
         ticket,(int)dealType,timeMsc-(long)utcOffset*1000,
         profit,commission,swap,fee
      );
   }
   deals+="]";

   string dayKey=StringFormat("%04d-%02d-%02d",brokerDay.year,brokerDay.mon,brokerDay.day);
   datetime dayStartUtc=dayStartServer-utcOffset;
   string utcTimestamp=IsoUtcFromTime(utcNow);
   return StringFormat(
      "{\"source\":\"MT5_ACCOUNT_HISTORY\",\"accountRef\":\"%s\","
      "\"accountMode\":\"DEMO\",\"brokerLogin\":\"%I64d\","
      "\"brokerServer\":\"%s\",\"dayKey\":\"%s\","
      "\"dayStartAt\":\"%s\",\"historyFrom\":\"%s\","
      "\"historyThrough\":\"%s\",\"snapshotAt\":\"%s\","
      "\"brokerUtcOffsetSeconds\":%d,\"currentBalance\":%.8f,"
      "\"declaredDealCount\":%d,\"deals\":%s}",
      JsonEscape(InpAccountRef),AccountInfoInteger(ACCOUNT_LOGIN),
      JsonEscape(AccountInfoString(ACCOUNT_SERVER)),dayKey,
      IsoUtcFromTime(dayStartUtc),IsoUtcFromTime(dayStartUtc),
      utcTimestamp,utcTimestamp,utcOffset,g_snapshot_balance,
      total,deals
   );
}

// Independently protect every open position carrying the configured Young Tiger
// magic number. This never opens/closes positions and never touches manual trades.
double FloorPriceToTick(const double price,const double tickSize,const int digits)
{
   if(tickSize<=0) return 0;
   return NormalizeDouble(MathFloor(price/tickSize+1e-9)*tickSize,digits);
}

double CeilPriceToTick(const double price,const double tickSize,const int digits)
{
   if(tickSize<=0) return 0;
   return NormalizeDouble(MathCeil(price/tickSize-1e-9)*tickSize,digits);
}

void ManageBotPositionProtection()
{
   if(!g_ready || !IsBoundDemoAccountCurrent() ||
      !TerminalInfoInteger(TERMINAL_CONNECTED) ||
      !TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) ||
      !MQLInfoInteger(MQL_TRADE_ALLOWED) ||
      !AccountInfoInteger(ACCOUNT_TRADE_ALLOWED) ||
      !AccountInfoInteger(ACCOUNT_TRADE_EXPERT)) return;

   // Iterate the full live position set. The 15-position limit applies to new
   // entries only; every existing bot-owned position remains independently managed.
   for(int i=PositionsTotal()-1;i>=0;i--)
   {
      ulong ticket=PositionGetTicket(i);
      if(ticket==0 || !PositionSelectByTicket(ticket)) continue;
      if(PositionGetInteger(POSITION_MAGIC)!=InpBotMagicNumber) continue;

      string symbol=PositionGetString(POSITION_SYMBOL);
      ENUM_POSITION_TYPE type=(ENUM_POSITION_TYPE)PositionGetInteger(POSITION_TYPE);
      if(type!=POSITION_TYPE_BUY && type!=POSITION_TYPE_SELL) continue;
      long positionIdentifier=PositionGetInteger(POSITION_IDENTIFIER);
      double entry=PositionGetDouble(POSITION_PRICE_OPEN);
      double originalVolume=PositionGetDouble(POSITION_VOLUME);
      double currentSL=PositionGetDouble(POSITION_SL);
      double originalTP=PositionGetDouble(POSITION_TP);
      if(positionIdentifier<=0 || entry<=0 || originalVolume<=0 || originalTP<=0) continue;

      MqlTick tick;
      if(!SymbolInfoTick(symbol,tick) || tick.bid<=0 || tick.ask<tick.bid ||
         tick.time_msc<=0) continue;
      // MqlTick.time_msc is broker-server time, not UTC. Compare it with
      // the terminal's estimated broker-server clock; the +999ms allowance
      // accounts for TimeTradeServer() exposing whole-second precision.
      long serverNowMs=(long)TimeTradeServer()*1000+999;
      long quoteAgeMs=serverNowMs-tick.time_msc;
      if(quoteAgeMs<0 || quoteAgeMs>3000) continue;
      double point=SymbolInfoDouble(symbol,SYMBOL_POINT);
      double tickSize=SymbolInfoDouble(symbol,SYMBOL_TRADE_TICK_SIZE);
      int digits=(int)SymbolInfoInteger(symbol,SYMBOL_DIGITS);
      long stops=(long)SymbolInfoInteger(symbol,SYMBOL_TRADE_STOPS_LEVEL);
      long freeze=(long)SymbolInfoInteger(symbol,SYMBOL_TRADE_FREEZE_LEVEL);
      if(point<=0 || tickSize<=0 || digits<0 || digits>8 || stops<0 || freeze<0) continue;

      double mark=(type==POSITION_TYPE_BUY ? tick.bid : tick.ask);
      double favorable=(type==POSITION_TYPE_BUY ? mark-entry : entry-mark);
      if(favorable<=0) continue;

      double rawSL=(type==POSITION_TYPE_BUY
                    ? entry+favorable*0.70
                    : entry-favorable*0.70);
      double proposed=(type==POSITION_TYPE_BUY
                       ? FloorPriceToTick(rawSL,tickSize,digits)
                       : CeilPriceToTick(rawSL,tickSize,digits));
      double minimumDistance=(double)MathMax(stops,freeze)*point;
      double epsilon=point*1e-7;

      // Hard invariant: SL remains strictly between entry and the original TP.
      if(type==POSITION_TYPE_BUY)
      {
         if(!(proposed>entry && proposed<originalTP) ||
            proposed>tick.bid-minimumDistance+epsilon) continue;
         if(currentSL>0 && proposed<=currentSL+tickSize*1e-7) continue;
      }
      else
      {
         if(!(proposed<entry && proposed>originalTP) ||
            proposed<tick.ask+minimumDistance-epsilon) continue;
         if(currentSL>0 && proposed>=currentSL-tickSize*1e-7) continue;
      }

      // TRADE_ACTION_SLTP is the only trade-server action issued by this EA.
      // It cannot create an entry or close a position.
      MqlTradeRequest request;
      MqlTradeResult result;
      ZeroMemory(request);
      ZeroMemory(result);
      request.action=TRADE_ACTION_SLTP;
      request.position=ticket;
      request.symbol=symbol;
      request.magic=(ulong)InpBotMagicNumber;
      request.sl=proposed;
      request.tp=originalTP;
      ResetLastError();
      bool submitted=OrderSend(request,result);
      uint retcode=result.retcode;
      if(!submitted || (retcode!=TRADE_RETCODE_DONE &&
                        retcode!=TRADE_RETCODE_NO_CHANGES))
      {
         Print("Young Tiger protection modify not confirmed. Ticket=",ticket,
               " retcode=",retcode," terminal_error=",GetLastError());
         continue;
      }

      // Broker confirmation is mandatory. Never trust the local request result alone.
      if(!PositionSelectByTicket(ticket)) continue;
      long confirmedIdentifier=PositionGetInteger(POSITION_IDENTIFIER);
      long confirmedMagic=PositionGetInteger(POSITION_MAGIC);
      ENUM_POSITION_TYPE confirmedType=(ENUM_POSITION_TYPE)PositionGetInteger(POSITION_TYPE);
      double confirmedEntry=PositionGetDouble(POSITION_PRICE_OPEN);
      double confirmedVolume=PositionGetDouble(POSITION_VOLUME);
      double confirmedSL=PositionGetDouble(POSITION_SL);
      double confirmedTP=PositionGetDouble(POSITION_TP);
      if(confirmedIdentifier!=positionIdentifier ||
         confirmedMagic!=InpBotMagicNumber || confirmedType!=type ||
         MathAbs(confirmedEntry-entry)>tickSize*0.51 ||
         MathAbs(confirmedVolume-originalVolume)>1e-8 ||
         MathAbs(confirmedSL-proposed)>tickSize*0.51 ||
         MathAbs(confirmedTP-originalTP)>tickSize*0.51)
      {
         Print("Young Tiger protection re-read identity/SL/TP mismatch. Ticket=",ticket,
               " position_id=",confirmedIdentifier);
         continue;
      }
      Print("Young Tiger DEMO protection confirmed. Ticket=",ticket,
            " SL=",DoubleToString(confirmedSL,digits),
            " TP unchanged=",DoubleToString(confirmedTP,digits));
   }
}

void PublishSnapshot()
{
   // Re-check on every timer cycle as well as OnInit. Account changes must
   // never carry an initialized telemetry session across into a REAL account.
   if(!g_ready || !IsBoundDemoAccountCurrent())
   {
      g_mode_ready = false;
      g_last_error = "Original DEMO account binding changed; telemetry and management halted";
      return;
   }

   bool terminal_connected = (bool)TerminalInfoInteger(TERMINAL_CONNECTED);
   bool terminal_trade_allowed = (bool)TerminalInfoInteger(TERMINAL_TRADE_ALLOWED);
   bool mql_trade_allowed = (bool)MQLInfoInteger(MQL_TRADE_ALLOWED);
   bool account_trade_allowed = (bool)AccountInfoInteger(ACCOUNT_TRADE_ALLOWED);
   bool expert_trade_allowed = (bool)AccountInfoInteger(ACCOUNT_TRADE_EXPERT);

   string timestamp = IsoUtcNow();
   string heartbeat = StringFormat(
      "{\"protocolVersion\":1,\"accountRef\":\"%s\","
      "\"accountMode\":\"%s\",\"terminalConnected\":%s,"
      "\"brokerConnected\":%s,\"terminalTradeAllowed\":%s,"
      "\"mqlTradeAllowed\":%s,\"accountTradeAllowed\":%s,"
      "\"expertTradeAllowed\":%s,\"botEnabled\":%s,\"killSwitchActive\":%s,\"killSwitchSupported\":true,"
      "\"broker\":\"MT5\",\"login\":\"%I64d\","
      "\"server\":\"%s\",\"company\":\"%s\","
      "\"accountCurrency\":\"%s\",\"timestamp\":\"%s\","
      "\"eaExecutionMode\":\"%s\"}",
      JsonEscape(InpAccountRef), CurrentAccountMode(),
      terminal_connected ? "true" : "false",
      terminal_connected ? "true" : "false",
      terminal_trade_allowed ? "true" : "false",
      mql_trade_allowed ? "true" : "false",
      account_trade_allowed ? "true" : "false",
      expert_trade_allowed ? "true" : "false",
      g_bot_enabled ? "true" : "false",
      InpEmergencyStopActive ? "true" : "false",
      AccountInfoInteger(ACCOUNT_LOGIN),
      JsonEscape(AccountInfoString(ACCOUNT_SERVER)),
      JsonEscape(AccountInfoString(ACCOUNT_COMPANY)),
      JsonEscape(AccountInfoString(ACCOUNT_CURRENCY)),
      timestamp,
      (InpEnableDemoExecutionProtocolV2 ? "DEMO_EXECUTION_V2" : (InpEnableDemoCommandControl ? "DEMO_CONTROL_V1" : "TELEMETRY_ONLY"))
   );

   bool heartbeat_ok = SendJson("/v1/terminal/heartbeat", heartbeat);
   g_snapshot_inventory_complete = true;
   string positions = BuildPositionSnapshots();
   string symbols = BuildSymbolSnapshots();
   string pendingOrders = BuildPendingOrderSnapshots();
   string recentDeals = BuildRecentDealSnapshots();
   string brokerDayHistory = BuildBrokerDayHistorySnapshot();
   if(!g_snapshot_inventory_complete)
   {
      Print("Young Tiger MT5 withheld account snapshot: broker position/order inventory is incomplete; server must treat the prior snapshot as stale.");
      if(!heartbeat_ok) Print("Young Tiger MT5 heartbeat issue: ", g_last_error);
      return;
   }
   string snapshot = StringFormat(
      "{\"protocolVersion\":1,\"accountRef\":\"%s\",\"login\":\"%I64d\","
      "\"accountMode\":\"%s\",\"server\":\"%s\",\"timestamp\":\"%s\","
      "\"balance\":%.2f,\"equity\":%.2f,\"margin\":%.2f,"
      "\"freeMargin\":%.2f,\"marginLevel\":%.2f,\"leverage\":%d,"
      "\"accountCurrency\":\"%s\",\"positions\":%s,\"symbols\":%s,"
      "\"pendingOrders\":%s,\"recentDeals\":%s,\"brokerDayHistory\":%s}",
      JsonEscape(InpAccountRef), AccountInfoInteger(ACCOUNT_LOGIN),
      CurrentAccountMode(), JsonEscape(AccountInfoString(ACCOUNT_SERVER)), g_snapshot_timestamp,
      g_snapshot_balance,
      AccountInfoDouble(ACCOUNT_EQUITY),
      AccountInfoDouble(ACCOUNT_MARGIN),
      AccountInfoDouble(ACCOUNT_MARGIN_FREE),
      AccountInfoDouble(ACCOUNT_MARGIN_LEVEL),
      (int)AccountInfoInteger(ACCOUNT_LEVERAGE),
      JsonEscape(AccountInfoString(ACCOUNT_CURRENCY)),
      positions, symbols, pendingOrders, recentDeals, brokerDayHistory
   );
   bool snapshot_ok = SendJson("/v1/terminal/snapshot", snapshot);
   if(!heartbeat_ok || !snapshot_ok)
      Print("Young Tiger MT5 bridge telemetry issue: ", g_last_error);
}


bool PostV2Acknowledgement(const string commandId,const string outcome,const string evidenceJson)
{
   string body="{\"eventId\":\""+commandId+"\",\"outcome\":\""+outcome+"\",\"evidence\":"+evidenceJson+"}";
   string url=InpBridgeBaseUrl+"/v2/terminal/execution-commands/"+commandId+"/ack";
   string headers="Content-Type: application/json\r\n"
                  "Accept: application/json\r\n"
                  "Authorization: Bearer "+InpBridgeToken+"\r\n"
                  "X-MT5-Account-Ref: "+InpAccountRef+"\r\n";
   char request_data[],response_data[];
   string response_headers;
   int copied=StringToCharArray(body,request_data,0,WHOLE_ARRAY,CP_UTF8);
   if(copied<=1) return false;
   ArrayResize(request_data,copied-1);
   ResetLastError();
   int status=WebRequest("POST",url,headers,InpHttpTimeoutMs,request_data,response_data,response_headers);
   if(status!=200) return false;
   string response=CharArrayToString(response_data,0,WHOLE_ARRAY,CP_UTF8);
   return StringFind(response,"\"accepted\":true")>=0;
}

bool V2IsConfiguredSymbol(const string symbol)
{
   string configured[];
   int count=StringSplit(InpSymbolsCSV,',',configured);
   if(count<1 || count>32) return false;
   for(int i=0;i<count;i++)
   {
      StringTrimLeft(configured[i]);
      StringTrimRight(configured[i]);
      if(configured[i]==symbol) return true;
   }
   return false;
}

bool V2FreshQuote(const string symbol,MqlTick &tick,double &point,int &digits)
{
   if(!SymbolSelect(symbol,true) || !SymbolInfoTick(symbol,tick)) return false;
   point=SymbolInfoDouble(symbol,SYMBOL_POINT);
   digits=(int)SymbolInfoInteger(symbol,SYMBOL_DIGITS);
   long quoteAge=(long)TimeTradeServer()*1000+999-tick.time_msc;
   return point>0 && digits>=0 && digits<=8 && tick.bid>0 && tick.ask>=tick.bid &&
          tick.time_msc>0 && quoteAge>=0 && quoteAge<=3000;
}

ENUM_ORDER_TYPE_FILLING V2FillingMode(const string symbol)
{
   long flags=SymbolInfoInteger(symbol,SYMBOL_FILLING_MODE);
   if((flags & SYMBOL_FILLING_FOK)==SYMBOL_FILLING_FOK) return ORDER_FILLING_FOK;
   if((flags & SYMBOL_FILLING_IOC)==SYMBOL_FILLING_IOC) return ORDER_FILLING_IOC;
   return ORDER_FILLING_RETURN;
}

bool V2ValidateMarketOrder(const YTExecutionCommandV2 &cmd,MqlTick &tick,double &point,int &digits)
{
   if(!IsBoundDemoAccountCurrent() || InpEmergencyStopActive ||
      !TerminalInfoInteger(TERMINAL_CONNECTED) || !TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) ||
      !MQLInfoInteger(MQL_TRADE_ALLOWED) || !AccountInfoInteger(ACCOUNT_TRADE_ALLOWED) ||
      !AccountInfoInteger(ACCOUNT_TRADE_EXPERT) || AccountInfoString(ACCOUNT_CURRENCY)!="USD") return false;
   if(!V2IsConfiguredSymbol(cmd.symbol) || !V2FreshQuote(cmd.symbol,tick,point,digits)) return false;
   if(SymbolInfoInteger(cmd.symbol,SYMBOL_TRADE_MODE)!=SYMBOL_TRADE_MODE_FULL) return false;
   double spread=(tick.ask-tick.bid)/point;
   if(!MathIsValidNumber(spread) || spread>8.0) return false;
   double expected=(cmd.side=="BUY" ? tick.ask : tick.bid);
   if(MathAbs(expected-cmd.expectedPrice)>point*20.0) return false;
   double minVol=SymbolInfoDouble(cmd.symbol,SYMBOL_VOLUME_MIN);
   double maxVol=SymbolInfoDouble(cmd.symbol,SYMBOL_VOLUME_MAX);
   double step=SymbolInfoDouble(cmd.symbol,SYMBOL_VOLUME_STEP);
   if(minVol<=0 || maxVol<minVol || step<=0 || cmd.volume<minVol-1e-9 ||
      cmd.volume>maxVol+1e-9 || MathAbs(cmd.volume/step-MathRound(cmd.volume/step))>1e-7) return false;
   long stops=SymbolInfoInteger(cmd.symbol,SYMBOL_TRADE_STOPS_LEVEL);
   double minDistance=(double)stops*point;
   if(cmd.side=="BUY")
   {
      if(!(cmd.stopLoss<tick.bid && cmd.takeProfit>tick.ask) ||
         tick.bid-cmd.stopLoss<minDistance || cmd.takeProfit-tick.ask<minDistance) return false;
   }
   else if(!(cmd.stopLoss>tick.ask && cmd.takeProfit<tick.bid) ||
           cmd.stopLoss-tick.ask<minDistance || tick.bid-cmd.takeProfit<minDistance) return false;
   double risk=0.0;
   ENUM_ORDER_TYPE type=(cmd.side=="BUY" ? ORDER_TYPE_BUY : ORDER_TYPE_SELL);
   if(!OrderCalcProfit(type,cmd.symbol,cmd.volume,expected,cmd.stopLoss,risk) ||
      !MathIsValidNumber(risk) || risk>=0 ||
      MathAbs(risk)>AccountInfoDouble(ACCOUNT_BALANCE)*0.005+0.01) return false;
   double margin=0.0;
   if(!OrderCalcMargin(type,cmd.symbol,cmd.volume,expected,margin) ||
      !MathIsValidNumber(margin) || margin<=0 || margin>AccountInfoDouble(ACCOUNT_MARGIN_FREE)*0.90) return false;
   int botExposures=0;
   double reservedRisk=MathAbs(risk);
   // Count and value every bot-owned open position and pending order. Missing
   // protection or an unpriceable risk component blocks a new entry.
   for(int i=0;i<PositionsTotal();i++)
   {
      ulong ticket=PositionGetTicket(i);
      if(ticket==0 || !PositionSelectByTicket(ticket) ||
         PositionGetInteger(POSITION_MAGIC)!=InpBotMagicNumber) continue;
      botExposures++;
      string openSymbol=PositionGetString(POSITION_SYMBOL);
      double openVolume=PositionGetDouble(POSITION_VOLUME);
      double openEntry=PositionGetDouble(POSITION_PRICE_OPEN);
      double openSL=PositionGetDouble(POSITION_SL);
      ENUM_POSITION_TYPE openType=(ENUM_POSITION_TYPE)PositionGetInteger(POSITION_TYPE);
      if(openSL<=0 || openVolume<=0 || openEntry<=0) return false;
      double loss=0.0;
      ENUM_ORDER_TYPE riskType=(openType==POSITION_TYPE_BUY ? ORDER_TYPE_BUY : ORDER_TYPE_SELL);
      if(!OrderCalcProfit(riskType,openSymbol,openVolume,openEntry,openSL,loss) ||
         !MathIsValidNumber(loss)) return false;
      reservedRisk+=MathMax(0.0,-loss);
   }
   for(int j=0;j<OrdersTotal();j++)
   {
      ulong orderTicket=OrderGetTicket(j);
      if(orderTicket==0 || !OrderSelect(orderTicket) ||
         OrderGetInteger(ORDER_MAGIC)!=InpBotMagicNumber) continue;
      ENUM_ORDER_TYPE orderType=(ENUM_ORDER_TYPE)OrderGetInteger(ORDER_TYPE);
      bool buy=(orderType==ORDER_TYPE_BUY_LIMIT || orderType==ORDER_TYPE_BUY_STOP ||
                orderType==ORDER_TYPE_BUY_STOP_LIMIT);
      bool sell=(orderType==ORDER_TYPE_SELL_LIMIT || orderType==ORDER_TYPE_SELL_STOP ||
                 orderType==ORDER_TYPE_SELL_STOP_LIMIT);
      if(!buy && !sell) continue;
      botExposures++;
      double orderSL=OrderGetDouble(ORDER_SL);
      double orderPrice=OrderGetDouble(ORDER_PRICE_OPEN);
      double orderVolume=OrderGetDouble(ORDER_VOLUME_CURRENT);
      if(orderSL<=0 || orderPrice<=0 || orderVolume<=0) return false;
      if(orderType==ORDER_TYPE_BUY_STOP_LIMIT || orderType==ORDER_TYPE_SELL_STOP_LIMIT)
         orderPrice=OrderGetDouble(ORDER_PRICE_STOPLIMIT);
      double loss=0.0;
      if(!OrderCalcProfit(buy ? ORDER_TYPE_BUY : ORDER_TYPE_SELL,
                          OrderGetString(ORDER_SYMBOL),orderVolume,orderPrice,orderSL,loss) ||
         !MathIsValidNumber(loss)) return false;
      reservedRisk+=MathMax(0.0,-loss);
   }
   return botExposures<15 &&
          reservedRisk<=AccountInfoDouble(ACCOUNT_BALANCE)*0.02+0.01;
}

bool V2CollectOrderDeals(const ulong orderTicket,const string symbol,const string side,const bool entry,
                         string &ticketsJson,double &volume,double &averagePrice)
{
   ticketsJson="["; volume=0.0; averagePrice=0.0;
   if(!HistorySelect(TimeCurrent()-86400,TimeCurrent())) return false;
   int total=HistoryDealsTotal();
   if(total>500) return false;
   double weighted=0.0; int matched=0;
   for(int i=0;i<total;i++)
   {
      ulong deal=HistoryDealGetTicket(i);
      if(deal==0 || HistoryDealGetInteger(deal,DEAL_ORDER)!=(long)orderTicket ||
         HistoryDealGetInteger(deal,DEAL_MAGIC)!=InpBotMagicNumber ||
         HistoryDealGetString(deal,DEAL_SYMBOL)!=symbol) continue;
      long dealType=HistoryDealGetInteger(deal,DEAL_TYPE);
      long entryType=HistoryDealGetInteger(deal,DEAL_ENTRY);
      long expectedType=(side=="BUY" ? (entry ? DEAL_TYPE_BUY : DEAL_TYPE_SELL)
                                     : (entry ? DEAL_TYPE_SELL : DEAL_TYPE_BUY));
      if(dealType!=expectedType || (entry && entryType!=DEAL_ENTRY_IN) ||
         (!entry && entryType!=DEAL_ENTRY_OUT && entryType!=DEAL_ENTRY_OUT_BY && entryType!=DEAL_ENTRY_INOUT)) continue;
      double v=HistoryDealGetDouble(deal,DEAL_VOLUME), p=HistoryDealGetDouble(deal,DEAL_PRICE);
      if(v<=0 || p<=0) return false;
      if(matched>0) ticketsJson+=",";
      ticketsJson+="\""+StringFormat("%I64u",deal)+"\"";
      matched++; volume+=v; weighted+=v*p;
   }
   ticketsJson+="]";
   if(matched<1 || volume<=0) return false;
   averagePrice=weighted/volume;
   return true;
}

bool V2ExecuteMarket(const YTExecutionCommandV2 &cmd)
{
   MqlTick tick; double point=0; int digits=0;
   if(!V2ValidateMarketOrder(cmd,tick,point,digits)) return false;
   MqlTradeRequest request; MqlTradeCheckResult check; MqlTradeResult result;
   ZeroMemory(request); ZeroMemory(check); ZeroMemory(result);
   request.action=TRADE_ACTION_DEAL; request.symbol=cmd.symbol;
   request.magic=(ulong)InpBotMagicNumber; request.volume=cmd.volume;
   request.type=(cmd.side=="BUY" ? ORDER_TYPE_BUY : ORDER_TYPE_SELL);
   request.price=(cmd.side=="BUY" ? tick.ask : tick.bid);
   request.sl=NormalizeDouble(cmd.stopLoss,digits); request.tp=NormalizeDouble(cmd.takeProfit,digits);
   request.deviation=20; request.type_filling=V2FillingMode(cmd.symbol);
   request.type_time=ORDER_TIME_GTC; request.comment="YT:"+StringSubstr(cmd.id,0,28);
   if(!OrderCheck(request,check) ||
      (check.retcode!=TRADE_RETCODE_DONE && check.retcode!=TRADE_RETCODE_PLACED)) return false;
   ZeroMemory(result); ResetLastError();
   bool sent=OrderSend(request,result);
   if(!sent || (result.retcode!=TRADE_RETCODE_DONE && result.retcode!=TRADE_RETCODE_DONE_PARTIAL) || result.order==0)
   {
      Print("Young Tiger V2 market send is ambiguous/rejected. command=",cmd.id,
            " retcode=",result.retcode," terminal_error=",GetLastError());
      return false;
   }
   string dealTickets=""; double filled=0,average=0;
   if(!V2CollectOrderDeals(result.order,cmd.symbol,cmd.side,true,dealTickets,filled,average) ||
      MathAbs(filled-cmd.volume)>1e-7)
   {
      Print("Young Tiger V2 partial/unreconciled fill; no automatic retry. command=",cmd.id);
      return false;
   }
   PublishSnapshot();
   string evidence=StringFormat(
      "{\"terminalStatus\":\"CONFIRMED\",\"brokerConfirmed\":true,\"symbol\":\"%s\",\"direction\":\"%s\","
      "\"brokerOrderId\":\"%I64u\",\"brokerDealTickets\":%s,\"filledVolume\":%.8f,\"averageFillPrice\":%.10f}",
      JsonEscape(cmd.symbol),cmd.side,result.order,dealTickets,filled,average);
   return PostV2Acknowledgement(cmd.id,"APPLIED",evidence);
}

bool V2ExecuteClose(const YTExecutionCommandV2 &cmd)
{
   if(!IsBoundDemoAccountCurrent() || InpEmergencyStopActive ||
      !TerminalInfoInteger(TERMINAL_CONNECTED) || !TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) ||
      !MQLInfoInteger(MQL_TRADE_ALLOWED) || !AccountInfoInteger(ACCOUNT_TRADE_ALLOWED) ||
      !AccountInfoInteger(ACCOUNT_TRADE_EXPERT) || !PositionSelectByTicket(cmd.positionTicket) ||
      PositionGetInteger(POSITION_MAGIC)!=InpBotMagicNumber ||
      (ulong)PositionGetInteger(POSITION_IDENTIFIER)!=cmd.positionIdentifier ||
      cmd.volume>PositionGetDouble(POSITION_VOLUME)+1e-8) return false;
   string symbol=PositionGetString(POSITION_SYMBOL);
   ENUM_POSITION_TYPE type=(ENUM_POSITION_TYPE)PositionGetInteger(POSITION_TYPE);
   if(type!=POSITION_TYPE_BUY && type!=POSITION_TYPE_SELL) return false;
   string side=(type==POSITION_TYPE_BUY ? "BUY" : "SELL");
   MqlTick tick; double point=0; int digits=0;
   if(!V2FreshQuote(symbol,tick,point,digits)) return false;
   MqlTradeRequest request; MqlTradeCheckResult check; MqlTradeResult result;
   ZeroMemory(request); ZeroMemory(check); ZeroMemory(result);
   request.action=TRADE_ACTION_DEAL; request.position=cmd.positionTicket; request.symbol=symbol;
   request.magic=(ulong)InpBotMagicNumber; request.volume=cmd.volume;
   request.type=(type==POSITION_TYPE_BUY ? ORDER_TYPE_SELL : ORDER_TYPE_BUY);
   request.price=(type==POSITION_TYPE_BUY ? tick.bid : tick.ask);
   request.deviation=20; request.type_filling=V2FillingMode(symbol);
   request.comment="YT:"+StringSubstr(cmd.id,0,28);
   if(!OrderCheck(request,check) ||
      (check.retcode!=TRADE_RETCODE_DONE && check.retcode!=TRADE_RETCODE_PLACED)) return false;
   ZeroMemory(result);
   if(!OrderSend(request,result) ||
      (result.retcode!=TRADE_RETCODE_DONE && result.retcode!=TRADE_RETCODE_DONE_PARTIAL) || result.order==0) return false;
   string deals=""; double closed=0,average=0;
   if(!V2CollectOrderDeals(result.order,symbol,side,false,deals,closed,average) ||
      MathAbs(closed-cmd.volume)>1e-7) return false;
   double remaining=0;
   if(PositionSelectByTicket(cmd.positionTicket)) remaining=PositionGetDouble(POSITION_VOLUME);
   PublishSnapshot();
   string evidence=StringFormat(
      "{\"terminalStatus\":\"CONFIRMED\",\"brokerConfirmed\":true,\"positionTicket\":\"%I64u\","
      "\"positionIdentifier\":\"%I64u\",\"brokerOrderId\":\"%I64u\",\"brokerDealTickets\":%s,"
      "\"symbol\":\"%s\",\"direction\":\"%s\",\"closedVolume\":%.8f,\"remainingVolume\":%.8f}",
      cmd.positionTicket,cmd.positionIdentifier,result.order,deals,JsonEscape(symbol),side,closed,remaining);
   return PostV2Acknowledgement(cmd.id,"APPLIED",evidence);
}

bool V2ModifyProtection(const YTExecutionCommandV2 &cmd)
{
   if(!IsBoundDemoAccountCurrent() || InpEmergencyStopActive ||
      !TerminalInfoInteger(TERMINAL_CONNECTED) || !TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) ||
      !MQLInfoInteger(MQL_TRADE_ALLOWED) || !AccountInfoInteger(ACCOUNT_TRADE_ALLOWED) ||
      !AccountInfoInteger(ACCOUNT_TRADE_EXPERT) || !PositionSelectByTicket(cmd.positionTicket) ||
      PositionGetInteger(POSITION_MAGIC)!=InpBotMagicNumber ||
      (ulong)PositionGetInteger(POSITION_IDENTIFIER)!=cmd.positionIdentifier) return false;
   string symbol=PositionGetString(POSITION_SYMBOL);
   ENUM_POSITION_TYPE type=(ENUM_POSITION_TYPE)PositionGetInteger(POSITION_TYPE);
   double entry=PositionGetDouble(POSITION_PRICE_OPEN), tp=PositionGetDouble(POSITION_TP);
   if(tp<=0 || entry<=0) return false;
   bool buy=(type==POSITION_TYPE_BUY);
   double tickSize=SymbolInfoDouble(symbol,SYMBOL_TRADE_TICK_SIZE);
   double oldSL=PositionGetDouble(POSITION_SL);
   if((buy && (!(entry<cmd.stopLoss && cmd.stopLoss<tp) || (oldSL>0 && cmd.stopLoss<oldSL))) ||
      (!buy && (!(entry>cmd.stopLoss && cmd.stopLoss>tp) || (oldSL>0 && cmd.stopLoss>oldSL))) ||
      tickSize<=0 || MathAbs(cmd.takeProfit-tp)>tickSize*0.51) return false;
   MqlTick tick; double point=0; int digits=0;
   if(!V2FreshQuote(symbol,tick,point,digits)) return false;
   double distance=(double)MathMax(SymbolInfoInteger(symbol,SYMBOL_TRADE_STOPS_LEVEL),
                                   SymbolInfoInteger(symbol,SYMBOL_TRADE_FREEZE_LEVEL))*point;
   if((buy && cmd.stopLoss>tick.bid-distance) || (!buy && cmd.stopLoss<tick.ask+distance)) return false;
   MqlTradeRequest request; MqlTradeResult result;
   ZeroMemory(request); ZeroMemory(result);
   request.action=TRADE_ACTION_SLTP; request.position=cmd.positionTicket;
   request.symbol=symbol; request.magic=(ulong)InpBotMagicNumber;
   request.sl=NormalizeDouble(cmd.stopLoss,digits); request.tp=tp;
   if(!OrderSend(request,result) ||
      (result.retcode!=TRADE_RETCODE_DONE && result.retcode!=TRADE_RETCODE_NO_CHANGES)) return false;
   if(!PositionSelectByTicket(cmd.positionTicket) ||
      (ulong)PositionGetInteger(POSITION_IDENTIFIER)!=cmd.positionIdentifier ||
      MathAbs(PositionGetDouble(POSITION_SL)-cmd.stopLoss)>tickSize*0.51 ||
      MathAbs(PositionGetDouble(POSITION_TP)-tp)>tickSize*0.51) return false;
   double confirmedSL=PositionGetDouble(POSITION_SL);
   PublishSnapshot();
   string evidence=StringFormat(
      "{\"terminalStatus\":\"CONFIRMED\",\"brokerConfirmed\":true,\"positionTicket\":\"%I64u\","
      "\"positionIdentifier\":\"%I64u\",\"direction\":\"%s\",\"entryPrice\":%.10f,"
      "\"confirmedStopLoss\":%.10f,\"confirmedTakeProfit\":%.10f}",
      cmd.positionTicket,cmd.positionIdentifier,(buy ? "BUY" : "SELL"),entry,confirmedSL,tp);
   return PostV2Acknowledgement(cmd.id,"APPLIED",evidence);
}


bool V2FindHistoryOrder(const YTExecutionCommandV2 &cmd,ulong &orderTicket,string &symbol,
                        ENUM_ORDER_TYPE &orderType)
{
   orderTicket=0; symbol="";
   if(!HistorySelect(TimeCurrent()-7*86400,TimeCurrent())) return false;
   int total=HistoryOrdersTotal();
   if(total>2000) return false;
   string tag="YT:"+StringSubstr(cmd.id,0,28);
   for(int i=total-1;i>=0;i--)
   {
      ulong ticket=HistoryOrderGetTicket(i);
      if(ticket==0 || HistoryOrderGetString(ticket,ORDER_COMMENT)!=tag ||
         HistoryOrderGetInteger(ticket,ORDER_MAGIC)!=InpBotMagicNumber) continue;
      string candidateSymbol=HistoryOrderGetString(ticket,ORDER_SYMBOL);
      ENUM_ORDER_TYPE candidateType=(ENUM_ORDER_TYPE)HistoryOrderGetInteger(ticket,ORDER_TYPE);
      if(candidateSymbol=="") continue;
      if(cmd.commandType=="PLACE_MARKET_ORDER" &&
         (candidateSymbol!=cmd.symbol ||
          (cmd.side=="BUY" && candidateType!=ORDER_TYPE_BUY) ||
          (cmd.side=="SELL" && candidateType!=ORDER_TYPE_SELL))) continue;
      if(cmd.commandType=="CLOSE_POSITION" &&
         candidateType!=ORDER_TYPE_BUY && candidateType!=ORDER_TYPE_SELL) continue;
      orderTicket=ticket; symbol=candidateSymbol; orderType=candidateType;
      return true;
   }
   return false;
}

bool V2RecoverPending(const YTExecutionCommandV2 &cmd)
{
   if(cmd.commandType=="MODIFY_PROTECTION")
   {
      if(!PositionSelectByTicket(cmd.positionTicket) ||
         (ulong)PositionGetInteger(POSITION_IDENTIFIER)!=cmd.positionIdentifier ||
         PositionGetInteger(POSITION_MAGIC)!=InpBotMagicNumber) return false;
      string symbol=PositionGetString(POSITION_SYMBOL);
      double entry=PositionGetDouble(POSITION_PRICE_OPEN);
      double sl=PositionGetDouble(POSITION_SL), tp=PositionGetDouble(POSITION_TP);
      ENUM_POSITION_TYPE type=(ENUM_POSITION_TYPE)PositionGetInteger(POSITION_TYPE);
      bool buy=(type==POSITION_TYPE_BUY);
      if((buy && !(entry<sl && sl<tp)) || (!buy && !(entry>sl && sl>tp)) ||
         MathAbs(sl-cmd.stopLoss)>SymbolInfoDouble(symbol,SYMBOL_TRADE_TICK_SIZE)*0.51 ||
         MathAbs(tp-cmd.takeProfit)>SymbolInfoDouble(symbol,SYMBOL_TRADE_TICK_SIZE)*0.51) return false;
      PublishSnapshot();
      string evidence=StringFormat(
         "{\"terminalStatus\":\"CONFIRMED\",\"brokerConfirmed\":true,\"positionTicket\":\"%I64u\","
         "\"positionIdentifier\":\"%I64u\",\"direction\":\"%s\",\"entryPrice\":%.10f,"
         "\"confirmedStopLoss\":%.10f,\"confirmedTakeProfit\":%.10f}",
         cmd.positionTicket,cmd.positionIdentifier,(buy ? "BUY" : "SELL"),entry,sl,tp);
      return PostV2Acknowledgement(cmd.id,"APPLIED",evidence);
   }

   ulong orderTicket=0; string symbol=""; ENUM_ORDER_TYPE orderType;
   if(!V2FindHistoryOrder(cmd,orderTicket,symbol,orderType)) return false;
   bool entry=(cmd.commandType=="PLACE_MARKET_ORDER");
   string side=(entry ? cmd.side : (orderType==ORDER_TYPE_SELL ? "BUY" : "SELL"));
   string dealTickets=""; double volume=0,average=0;
   if(!V2CollectOrderDeals(orderTicket,symbol,side,entry,dealTickets,volume,average)) return false;
   if(MathAbs(volume-cmd.volume)>1e-7) return false;

   PublishSnapshot();
   if(entry)
   {
      string evidence=StringFormat(
         "{\"terminalStatus\":\"CONFIRMED\",\"brokerConfirmed\":true,\"symbol\":\"%s\",\"direction\":\"%s\","
         "\"brokerOrderId\":\"%I64u\",\"brokerDealTickets\":%s,\"filledVolume\":%.8f,\"averageFillPrice\":%.10f}",
         JsonEscape(symbol),side,orderTicket,dealTickets,volume,average);
      return PostV2Acknowledgement(cmd.id,"APPLIED",evidence);
   }

   double remaining=0;
   if(PositionSelectByTicket(cmd.positionTicket))
   {
      if((ulong)PositionGetInteger(POSITION_IDENTIFIER)!=cmd.positionIdentifier ||
         PositionGetInteger(POSITION_MAGIC)!=InpBotMagicNumber ||
         PositionGetString(POSITION_SYMBOL)!=symbol ||
         (ENUM_POSITION_TYPE)PositionGetInteger(POSITION_TYPE)!=(side=="BUY" ? POSITION_TYPE_BUY : POSITION_TYPE_SELL))
         return false;
      remaining=PositionGetDouble(POSITION_VOLUME);
   }
   string evidence=StringFormat(
      "{\"terminalStatus\":\"CONFIRMED\",\"brokerConfirmed\":true,\"positionTicket\":\"%I64u\","
      "\"positionIdentifier\":\"%I64u\",\"brokerOrderId\":\"%I64u\",\"brokerDealTickets\":%s,"
      "\"symbol\":\"%s\",\"direction\":\"%s\",\"closedVolume\":%.8f,\"remainingVolume\":%.8f}",
      cmd.positionTicket,cmd.positionIdentifier,orderTicket,dealTickets,JsonEscape(symbol),side,volume,remaining);
   return PostV2Acknowledgement(cmd.id,"APPLIED",evidence);
}

bool ProcessV2CommandLine(const string line)
{
   YTExecutionCommandV2 cmd;
   if(!YTExecV2Parse(line,InpAccountRef,InpBotMagicNumber,cmd)) return false;
   string oldKey="",oldStatus="";
   if(YTExecV2JournalFind(g_v2_ledger_file,cmd.id,oldKey,oldStatus))
   {
      if(oldKey=="CORRUPT" || oldKey!=cmd.idempotencyKey) return false;
      if(oldStatus=="PENDING")
      {
         if(!V2RecoverPending(cmd)) return false;
         return YTExecV2JournalAppend(g_v2_ledger_file,cmd.id,cmd.idempotencyKey,
                                     "APPLIED","","","","",InpCommandLedgerMaxBytes);
      }
      if(oldStatus=="UNKNOWN") return PostV2Acknowledgement(cmd.id,"UNKNOWN","{}");
      return PostV2Acknowledgement(cmd.id,(oldStatus=="APPLIED" ? "RECEIVED" : "REJECTED"),"{}");
   }
   if(!YTExecV2JournalAppend(g_v2_ledger_file,cmd.id,cmd.idempotencyKey,
                             "PENDING","","","","",InpCommandLedgerMaxBytes)) return false;

   bool applied=false;
   if(cmd.commandType=="PLACE_MARKET_ORDER") applied=V2ExecuteMarket(cmd);
   else if(cmd.commandType=="CLOSE_POSITION") applied=V2ExecuteClose(cmd);
   else if(cmd.commandType=="MODIFY_PROTECTION") applied=V2ModifyProtection(cmd);
   else if(cmd.commandType=="CANCEL_ORDER")
   {
      YTExecV2JournalAppend(g_v2_ledger_file,cmd.id,cmd.idempotencyKey,
                            "REJECTED","","","","",InpCommandLedgerMaxBytes);
      return PostV2Acknowledgement(cmd.id,"REJECTED","{}");
   }
   if(!applied)
   {
      // Keep PENDING so a redelivery first checks broker history. Never resubmit
      // an ambiguous trade simply because an HTTP response or terminal process failed.
      return false;
   }
   return YTExecV2JournalAppend(g_v2_ledger_file,cmd.id,cmd.idempotencyKey,
                                "APPLIED","","","","",InpCommandLedgerMaxBytes);
}

void PollDemoExecutionCommandsV2()
{
   if(!InpEnableDemoExecutionProtocolV2 || !g_ready || !g_mode_ready ||
      !IsBoundDemoAccountCurrent() || TimeCurrent()-g_last_v2_command_poll<InpCommandPollSeconds) return;
   g_last_v2_command_poll=TimeCurrent();
   if(!TerminalInfoInteger(TERMINAL_CONNECTED)) return;
   string url=InpBridgeBaseUrl+"/v2/terminal/execution-commands.txt";
   string headers="Accept: text/plain\r\n"
                  "Authorization: Bearer "+InpBridgeToken+"\r\n"
                  "X-MT5-Account-Ref: "+InpAccountRef+"\r\n";
   char request_data[],response_data[]; string response_headers;
   ArrayResize(request_data,0);
   int status=WebRequest("GET",url,headers,InpHttpTimeoutMs,request_data,response_data,response_headers);
   if(status!=200) return;
   string response=CharArrayToString(response_data,0,WHOLE_ARRAY,CP_UTF8);
   if(StringLen(response)<1 || StringLen(response)>8192) return;
   string lines[]; int count=StringSplit(response,'\n',lines);
   if(count<1 || count>6) return;
   string emptyRecord="YTMT5EMPTY2|"+InpAccountRef+"|DEMO";
   for(int i=0;i<count;i++)
   {
      string line=lines[i];
      if(line=="") continue;
      if(line==emptyRecord) continue;
      if(StringFind(line,"YTMT5CMD2|")==0)
      {
         if(!ProcessV2CommandLine(line+"\n"))
            Print("Young Tiger V2 rejected or could not safely process a DEMO execution command.");
         continue;
      }
      Print("Young Tiger V2 rejected unknown execution response record.");
      return;
   }
}

int OnInit()
{
   if(!IsSafeBridgeUrl(InpBridgeBaseUrl) ||
      !IsSafeHeaderValue(InpBridgeToken, 24, 512) ||
      !IsValidAccountRef(InpAccountRef) ||
      !IsSafeSymbolsList(InpSymbolsCSV) ||
      InpBotMagicNumber <= 0 ||
      InpHeartbeatSeconds < 1 || InpHeartbeatSeconds > 10 ||
      InpHttpTimeoutMs < 500 || InpHttpTimeoutMs > 10000 ||
      InpCommandPollSeconds < 1 || InpCommandPollSeconds > 10 ||
      InpCommandLedgerMaxBytes < 65536 || InpCommandLedgerMaxBytes > 8388608)
   {
      Print("Young Tiger bridge configuration invalid. HTTPS, token, account ref, positive bot magic number and bounded intervals are required.");
      return INIT_PARAMETERS_INCORRECT;
   }

   // The terminal bridge is DEMO-only. REAL accounts must not initialize this EA,
   // even for telemetry, so a future execution build cannot inherit a live-account path.
   if(CurrentAccountMode() != "DEMO")
   {
      Print("Young Tiger MT5 bridge refuses to initialize: DEMO account required; REAL execution is locked.");
      return INIT_FAILED;
   }

   g_bound_login=(long)AccountInfoInteger(ACCOUNT_LOGIN);
   g_bound_server=AccountInfoString(ACCOUNT_SERVER);
   if(g_bound_login<=0 || StringLen(g_bound_server)<1 || StringLen(g_bound_server)>128)
   {
      Print("Young Tiger MT5 bridge refuses initialization: broker login/server identity is invalid.");
      return INIT_FAILED;
   }

   g_ledger_file = "YoungTigerFX_" + InpAccountRef + ".ledger";
   g_v2_ledger_file = "YoungTigerFX_" + InpAccountRef + ".v2.ledger";
   string globalKey="YT.BOT."+InpAccountRef;
   g_bot_enabled = (GlobalVariableCheck(globalKey) && GlobalVariableGet(globalKey)>0.5);
   g_mode_ready = true;
   g_ready = true;
   EventSetTimer(InpHeartbeatSeconds);
   Print("Young Tiger MT5 " + CurrentAccountMode() + " bridge initialized. V1 control=", InpEnableDemoCommandControl, " V2 execution handshake=", InpEnableDemoExecutionProtocolV2, ". V2 broker execution is installed but remains disabled pending MetaEditor compile and paired DEMO acceptance.");
   PublishSnapshot();
   return INIT_SUCCEEDED;
}

void OnTimer()
{
   PollDemoCommands();
   PollDemoExecutionCommandsV2();
   ManageBotPositionProtection();
   PublishSnapshot();
}

void OnTick()
{
   ManageBotPositionProtection();
}

void OnDeinit(const int reason)
{
   EventKillTimer();
   g_ready = false;
   Print("Young Tiger MT5 telemetry bridge stopped. Reason=", reason);
}
