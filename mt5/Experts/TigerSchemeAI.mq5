#property strict
#property version   "1.00"
#property description "Tiger Scheme AI Bot standalone MT5 Expert Advisor. DEMO-only, license-bound, automated multi-confirmation execution."

input string InpLicenseKey = "";
input string InpLicenseApiUrl = "https://traderwin-naq2.vercel.app/api/bot-license/activate";
input string InpMarketGateApiUrl = "https://traderwin-naq2.vercel.app/api/bot-license/market-gate";
input string InpScalpingDecisionApiUrl = "https://traderwin-naq2.vercel.app/api/bot-license/scalping-decision";
input long   InpMagicNumber = 62026002;
input double InpRiskPercent = 0.25;
input double InpMaxTotalOpenRiskPercent = 2.0;
input double InpDailyLossLimitPercent = 20.0;
input int    InpMaxConcurrentPositions = 15;
input int    InpMaxSpreadPoints = 80;
input int    InpFastEmaPeriod = 9;
input int    InpSlowEmaPeriod = 21;
input int    InpTrendEmaPeriod = 50;
input int    InpRsiPeriod = 14;
input int    InpAtrPeriod = 14;
input double InpStopAtrMultiplier = 1.5;
input double InpRewardRisk = 1.5;
input int    InpLicenseRefreshSeconds = 300;
input int    InpHttpTimeoutMs = 5000;

int g_fastEma = INVALID_HANDLE;
int g_slowEma = INVALID_HANDLE;
int g_trendEma = INVALID_HANDLE;
int g_m15FastEma = INVALID_HANDLE;
int g_m15SlowEma = INVALID_HANDLE;
int g_h4TrendEma = INVALID_HANDLE;
int g_rsi = INVALID_HANDLE;
int g_atr = INVALID_HANDLE;
datetime g_lastBar = 0;
datetime g_dayStartAt = 0;
datetime g_lastLicenseCheck = 0;
bool g_licenseVerified = false;
long g_boundLogin = 0;
string g_boundServer = "";
bool g_dailyHalt = false;
bool g_profitLockTriggered = false;
double g_dayStartBalance = 0.0;
double g_peakFloatingUsd = 0.0;
string g_lastStatus = "INITIALIZING";
string g_peakKey = "";
string g_dailyHaltKey = "";
string g_profitLockKey = "";
string g_entryLockKey = "";

bool ResolveSymbolFillingMode(const string symbol,ENUM_ORDER_TYPE_FILLING &filling)
{
   long modes=SymbolInfoInteger(symbol,SYMBOL_FILLING_MODE);
   long execution=SymbolInfoInteger(symbol,SYMBOL_TRADE_EXEMODE);
   bool allowsFok=(modes & SYMBOL_FILLING_FOK)==SYMBOL_FILLING_FOK;
   bool allowsIoc=(modes & SYMBOL_FILLING_IOC)==SYMBOL_FILLING_IOC;
   // RETURN is not valid for Market Execution. Never guess an unsupported mode.
   if(execution==SYMBOL_TRADE_EXECUTION_MARKET)
   {
      if(allowsIoc) { filling=ORDER_FILLING_IOC; return true; }
      if(allowsFok) { filling=ORDER_FILLING_FOK; return true; }
      return false;
   }
   if(allowsIoc) { filling=ORDER_FILLING_IOC; return true; }
   if(allowsFok) { filling=ORDER_FILLING_FOK; return true; }
   filling=ORDER_FILLING_RETURN;
   return true;
}

bool CloseBotPosition(const ulong ticket)
{
   if(ticket==0 || !PositionSelectByTicket(ticket)) return false;
   string symbol=PositionGetString(POSITION_SYMBOL);
   ENUM_POSITION_TYPE side=(ENUM_POSITION_TYPE)PositionGetInteger(POSITION_TYPE);
   double volume=PositionGetDouble(POSITION_VOLUME);
   ulong positionId=(ulong)PositionGetInteger(POSITION_IDENTIFIER);
   MqlTick tick;
   if(symbol=="" || volume<=0 || positionId==0 ||
      PositionGetInteger(POSITION_MAGIC)!=InpMagicNumber ||
      !SymbolInfoTick(symbol,tick) || tick.bid<=0 || tick.ask<tick.bid) return false;
   MqlTradeRequest request;
   MqlTradeResult result;
   ZeroMemory(request); ZeroMemory(result);
   request.action=TRADE_ACTION_DEAL;
   request.position=ticket;
   request.symbol=symbol;
   request.magic=(ulong)InpMagicNumber;
   request.volume=volume;
   request.type=(side==POSITION_TYPE_BUY ? ORDER_TYPE_SELL : ORDER_TYPE_BUY);
   request.price=(side==POSITION_TYPE_BUY ? tick.bid : tick.ask);
   request.deviation=20;
   if(!ResolveSymbolFillingMode(symbol,request.type_filling)) return false;
   request.comment="Tiger Scheme risk close";
   if(!OrderSend(request,result) || result.retcode!=TRADE_RETCODE_DONE ||
      result.order==0 || result.deal==0) return false;

   // Aggregate every deal for this exact close order. A broker may split one
   // full close into multiple deals; never infer closure from only the last deal.
   datetime serverNow=TimeTradeServer();
   if(serverNow<=0 || !HistorySelect(serverNow-180,serverNow+5)) return false;
   ENUM_DEAL_TYPE expected=(side==POSITION_TYPE_BUY ? DEAL_TYPE_SELL : DEAL_TYPE_BUY);
   double closedVolume=0.0;
   int matchingDeals=0;
   for(int i=0;i<HistoryDealsTotal();i++)
   {
      ulong deal=HistoryDealGetTicket(i);
      if(deal==0) continue;
      if((ulong)HistoryDealGetInteger(deal,DEAL_ORDER)!=(ulong)result.order) continue;
      if(HistoryDealGetInteger(deal,DEAL_MAGIC)!=InpMagicNumber ||
         HistoryDealGetString(deal,DEAL_SYMBOL)!=symbol ||
         (ENUM_DEAL_TYPE)HistoryDealGetInteger(deal,DEAL_TYPE)!=expected ||
         (ENUM_DEAL_ENTRY)HistoryDealGetInteger(deal,DEAL_ENTRY)!=DEAL_ENTRY_OUT ||
         (ulong)HistoryDealGetInteger(deal,DEAL_POSITION_ID)!=positionId)
         return false;
      double dealVolume=HistoryDealGetDouble(deal,DEAL_VOLUME);
      if(!MathIsValidNumber(dealVolume) || dealVolume<=0) return false;
      closedVolume+=dealVolume;
      matchingDeals++;
   }
   double step=SymbolInfoDouble(symbol,SYMBOL_VOLUME_STEP);
   if(matchingDeals==0 || step<=0 || MathAbs(closedVolume-volume)>step*0.5)
      return false;
   return !PositionSelectByTicket(ticket);
}

bool ModifyBotPositionStop(const ulong ticket,const string symbol,
                           const double stopLoss,const double takeProfit)
{
   MqlTradeRequest request;
   MqlTradeResult result;
   ZeroMemory(request); ZeroMemory(result);
   request.action=TRADE_ACTION_SLTP;
   request.position=ticket;
   request.symbol=symbol;
   request.magic=(ulong)InpMagicNumber;
   request.sl=stopLoss;
   request.tp=takeProfit;
   if(!OrderSend(request,result) || result.retcode!=TRADE_RETCODE_DONE)
      return false;
   if(!PositionSelectByTicket(ticket)) return false;
   double confirmed=PositionGetDouble(POSITION_SL);
   double point=SymbolInfoDouble(symbol,SYMBOL_POINT);
   return point>0 && MathAbs(confirmed-stopLoss)<=point*0.5 &&
          MathAbs(PositionGetDouble(POSITION_TP)-takeProfit)<=point*0.5;
}

bool VerifyEntryExecutionEvidence(const MqlTradeResult &result,
                                   const ENUM_ORDER_TYPE side,
                                   const double requestedVolume)
{
   // A successful OrderSend/retcode is not sufficient evidence of a complete fill.
   // Reconcile every deal for this exact order and require one matching live position.
   if(result.order==0 || result.deal==0 || requestedVolume<=0) return false;
   datetime now=TimeTradeServer();
   if(now<=0 || !HistorySelect(now-180,now+5)) return false;

   double filledVolume=0.0;
   ulong positionId=0;
   ENUM_DEAL_TYPE expected=(side==ORDER_TYPE_BUY ? DEAL_TYPE_BUY : DEAL_TYPE_SELL);
   int matchingDeals=0;
   for(int i=0;i<HistoryDealsTotal();i++)
   {
      ulong deal=HistoryDealGetTicket(i);
      if(deal==0) continue;
      if((ulong)HistoryDealGetInteger(deal,DEAL_ORDER)!=(ulong)result.order) continue;
      if(HistoryDealGetInteger(deal,DEAL_MAGIC)!=InpMagicNumber ||
         HistoryDealGetString(deal,DEAL_SYMBOL)!=_Symbol ||
         (ENUM_DEAL_TYPE)HistoryDealGetInteger(deal,DEAL_TYPE)!=expected ||
         (ENUM_DEAL_ENTRY)HistoryDealGetInteger(deal,DEAL_ENTRY)!=DEAL_ENTRY_IN)
         return false;
      double dealVolume=HistoryDealGetDouble(deal,DEAL_VOLUME);
      double dealPrice=HistoryDealGetDouble(deal,DEAL_PRICE);
      ulong thisPosition=(ulong)HistoryDealGetInteger(deal,DEAL_POSITION_ID);
      if(!MathIsValidNumber(dealVolume) || dealVolume<=0 ||
         !MathIsValidNumber(dealPrice) || dealPrice<=0 || thisPosition==0)
         return false;
      if(positionId!=0 && positionId!=thisPosition) return false;
      positionId=thisPosition;
      filledVolume+=dealVolume;
      matchingDeals++;
   }
   double step=SymbolInfoDouble(_Symbol,SYMBOL_VOLUME_STEP);
   if(matchingDeals==0 || positionId==0 || step<=0 ||
      MathAbs(filledVolume-requestedVolume)>step*0.5)
      return false;

   bool positionFound=false;
   for(int i=PositionsTotal()-1;i>=0;i--)
   {
      ulong ticket=PositionGetTicket(i);
      if(ticket==0 || !PositionSelectByTicket(ticket)) continue;
      if((ulong)PositionGetInteger(POSITION_IDENTIFIER)!=positionId) continue;
      if(PositionGetInteger(POSITION_MAGIC)!=InpMagicNumber ||
         PositionGetString(POSITION_SYMBOL)!=_Symbol)
         return false;
      ENUM_POSITION_TYPE expectedPosition=(side==ORDER_TYPE_BUY ? POSITION_TYPE_BUY : POSITION_TYPE_SELL);
      if((ENUM_POSITION_TYPE)PositionGetInteger(POSITION_TYPE)!=expectedPosition)
         return false;
      double liveVolume=PositionGetDouble(POSITION_VOLUME);
      if(MathAbs(liveVolume-filledVolume)>step*0.5) return false;
      positionFound=true;
      break;
   }
   return positionFound;
}

bool SendBotMarketOrder(const ENUM_ORDER_TYPE side,const double volume,
                        const double stopLoss,const double takeProfit)
{
   MqlTick tick;
   if(!SymbolInfoTick(_Symbol,tick) || tick.bid<=0 || tick.ask<tick.bid) return false;
   MqlTradeRequest request;
   MqlTradeResult result;
   ZeroMemory(request); ZeroMemory(result);
   request.action=TRADE_ACTION_DEAL;
   request.symbol=_Symbol;
   request.magic=(ulong)InpMagicNumber;
   request.volume=volume;
   request.type=side;
   request.price=(side==ORDER_TYPE_BUY ? tick.ask : tick.bid);
   request.sl=stopLoss;
   request.tp=takeProfit;
   request.deviation=20;
   if(!ResolveSymbolFillingMode(_Symbol,request.type_filling)) return false;
   request.comment=(side==ORDER_TYPE_BUY ? "Tiger Scheme sweep BUY" : "Tiger Scheme sweep SELL");
   if(!OrderSend(request,result)) return false;
   if(result.retcode!=TRADE_RETCODE_DONE)
   {
      if(result.retcode==TRADE_RETCODE_DONE_PARTIAL)
         g_lastStatus="BROKER_PARTIAL_FILL_RECONCILIATION_REQUIRED";
      return false;
   }
   if(!VerifyEntryExecutionEvidence(result,side,volume))
   {
      g_lastStatus="BROKER_FILL_EVIDENCE_UNRESOLVED";
      return false;
   }
   return true;
}

string JsonEscape(const string value)
{
   string out="";
   for(int i=0;i<StringLen(value);i++)
   {
      ushort c=StringGetCharacter(value,i);
      if(c=='\\') out+="\\\\";
      else if(c=='"') out+="\\\"";
      else if(c<32) return "";
      else out+=StringSubstr(value,i,1);
   }
   return out;
}

bool IsSafeLicenseInput()
{
   if(StringLen(InpLicenseKey)<20 || StringLen(InpLicenseKey)>80) return false;
   for(int i=0;i<StringLen(InpLicenseKey);i++)
   {
      ushort c=StringGetCharacter(InpLicenseKey,i);
      if(!((c>='A'&&c<='Z')||(c>='0'&&c<='9')||c=='-')) return false;
   }
   return StringFind(InpLicenseApiUrl,"https://")==0 &&
          StringFind(InpLicenseApiUrl,"?")<0 && StringFind(InpLicenseApiUrl,"#")<0 &&
          StringFind(InpMarketGateApiUrl,"https://")==0 &&
          StringFind(InpMarketGateApiUrl,"?")<0 && StringFind(InpMarketGateApiUrl,"#")<0 &&
          StringFind(InpScalpingDecisionApiUrl,"https://")==0 &&
          StringFind(InpScalpingDecisionApiUrl,"?")<0 && StringFind(InpScalpingDecisionApiUrl,"#")<0;
}

bool IsBoundDemoAccountCurrent()
{
   return g_boundLogin>0 && g_boundServer!="" &&
          AccountInfoInteger(ACCOUNT_LOGIN)==g_boundLogin &&
          AccountInfoString(ACCOUNT_SERVER)==g_boundServer &&
          (ENUM_ACCOUNT_TRADE_MODE)AccountInfoInteger(ACCOUNT_TRADE_MODE)==ACCOUNT_TRADE_MODE_DEMO;
}

bool VerifyLicense(const string action)
{
   if(!IsSafeLicenseInput()) { g_lastStatus="LICENSE_INPUT_INVALID"; return false; }
   // Throttle failed as well as successful checks; do not hammer the license API.
   g_lastLicenseCheck=TimeCurrent();
   string body="{\"licenseKey\":\""+JsonEscape(InpLicenseKey)+
      "\",\"mt5Login\":\""+IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN))+
      "\",\"mt5Server\":\""+JsonEscape(AccountInfoString(ACCOUNT_SERVER))+
      "\",\"action\":\""+action+"\"}";
   char request[],response[];
   string headers="Content-Type: application/json\r\nAccept: application/json\r\n";
   int copied=StringToCharArray(body,request,0,WHOLE_ARRAY,CP_UTF8);
   if(copied<=1) return false;
   ArrayResize(request,copied-1);
   string responseHeaders;
   ResetLastError();
   int status=WebRequest("POST",InpLicenseApiUrl,headers,InpHttpTimeoutMs,
                         request,response,responseHeaders);
   if(status!=200) { g_lastStatus="LICENSE_HTTP_"+IntegerToString(status); return false; }
   string payload=CharArrayToString(response,0,WHOLE_ARRAY,CP_UTF8);
   if(StringFind(payload,"\"valid\":true")<0 ||
      StringFind(payload,"\"accountBound\":true")<0 ||
      StringFind(payload,"\"productCode\":\"MT5_")<0)
   { g_lastStatus="LICENSE_REJECTED"; return false; }
   g_lastLicenseCheck=TimeCurrent();
   g_lastStatus="LICENSE_VERIFIED_DEMO";
   return true;
}

bool ExtractJsonInteger(const string payload,const string key,long &value)
{
   string needle="\""+key+"\":";
   int at=StringFind(payload,needle);
   if(at<0) return false;
   at+=StringLen(needle);
   while(at<StringLen(payload) && StringGetCharacter(payload,at)==' ') at++;
   int end=at;
   if(end<StringLen(payload) && StringGetCharacter(payload,end)=='-') end++;
   while(end<StringLen(payload))
   {
      ushort c=StringGetCharacter(payload,end);
      if(c<'0' || c>'9') break;
      end++;
   }
   if(end==at || (end==at+1 && StringGetCharacter(payload,at)=='-')) return false;
   value=StringToInteger(StringSubstr(payload,at,end-at));
   return true;
}

bool VerifyMarketIntelligenceGate(const MqlTick &tick,const string direction,const double confidence,const datetime signalEpoch,const double riskReward)
{
   if(!IsSafeLicenseInput()) { g_lastStatus="MARKET_GATE_LICENSE_INPUT_INVALID"; return false; }
   datetime serverNow=TimeTradeServer();
   long quoteAgeMs=((long)serverNow-(long)tick.time)*1000;
   if(serverNow<=0 || tick.time<=0 || quoteAgeMs<0 || quoteAgeMs>5000)
   {
      g_lastStatus="MARKET_GATE_QUOTE_STALE";
      return false;
   }
   string symbol=_Symbol;
   StringToUpper(symbol);
   string body="{\"licenseKey\":\""+JsonEscape(InpLicenseKey)+
      "\",\"mt5Login\":\""+IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN))+
      "\",\"mt5Server\":\""+JsonEscape(AccountInfoString(ACCOUNT_SERVER))+
      "\",\"instrument\":\""+JsonEscape(symbol)+
      "\",\"accountMode\":\"DEMO\""+
      ",\"direction\":\""+direction+"\""+
      ",\"confidence\":"+DoubleToString(confidence,1)+
      ",\"signalEpoch\":"+IntegerToString((long)signalEpoch)+
      ",\"riskReward\":"+DoubleToString(riskReward,2)+
      ",\"quoteAgeMs\":"+IntegerToString(quoteAgeMs)+
      ",\"bid\":"+DoubleToString(tick.bid,(int)SymbolInfoInteger(symbol,SYMBOL_DIGITS))+
      ",\"ask\":"+DoubleToString(tick.ask,(int)SymbolInfoInteger(symbol,SYMBOL_DIGITS))+"}";
   char request[],response[];
   string headers="Content-Type: application/json\r\nAccept: application/json\r\n";
   int copied=StringToCharArray(body,request,0,WHOLE_ARRAY,CP_UTF8);
   if(copied<=1) { g_lastStatus="MARKET_GATE_REQUEST_INVALID"; return false; }
   ArrayResize(request,copied-1);
   string responseHeaders;
   ResetLastError();
   int status=WebRequest("POST",InpMarketGateApiUrl,headers,InpHttpTimeoutMs,
                         request,response,responseHeaders);
   if(status!=200)
   {
      g_lastStatus="MARKET_GATE_HTTP_"+IntegerToString(status);
      return false;
   }
   string payload=CharArrayToString(response,0,WHOLE_ARRAY,CP_UTF8);
   long expiresAt=0;
   long now=TimeGMT();
   if(StringFind(payload,"\"schemaVersion\":1")<0 ||
      StringFind(payload,"\"decision\":\"ALLOW\"")<0 ||
      StringFind(payload,"\"allowEntries\":true")<0 ||
      StringFind(payload,"\"accountMode\":\"DEMO\"")<0 ||
      StringFind(payload,"\"executionAuthorized\":false")<0 ||
      StringFind(payload,"\"instrument\":\""+symbol+"\"")<0 ||
      StringFind(payload,"\"decision\":\"SIGNAL_READY_FOR_RISK_GATE\"")<0 ||
      StringFind(payload,"\"direction\":\""+direction+"\"")<0 ||
      !ExtractJsonInteger(payload,"expiresAtUnix",expiresAt) ||
      expiresAt<now || expiresAt>now+60)
   {
      g_lastStatus="MARKET_INTELLIGENCE_BLOCKED";
      return false;
   }
   g_lastStatus="MARKET_INTELLIGENCE_PASS";
   return true;
}

int CountBotPositions()
{
   int count=0;
   for(int i=PositionsTotal()-1;i>=0;i--)
   {
      ulong ticket=PositionGetTicket(i);
      if(ticket==0 || !PositionSelectByTicket(ticket)) continue;
      if(PositionGetInteger(POSITION_MAGIC)==InpMagicNumber) count++;
   }
   return count;
}

double BotFloatingProfit()
{
   double total=0.0;
   for(int i=PositionsTotal()-1;i>=0;i--)
   {
      ulong ticket=PositionGetTicket(i);
      if(ticket==0 || !PositionSelectByTicket(ticket)) continue;
      if(PositionGetInteger(POSITION_MAGIC)!=InpMagicNumber) continue;
      total+=PositionGetDouble(POSITION_PROFIT)+PositionGetDouble(POSITION_SWAP);
   }
   return total;
}

bool CloseAllBotPositions()
{
   bool all=true;
   for(int i=PositionsTotal()-1;i>=0;i--)
   {
      ulong ticket=PositionGetTicket(i);
      if(ticket==0 || !PositionSelectByTicket(ticket)) { all=false; continue; }
      if(PositionGetInteger(POSITION_MAGIC)!=InpMagicNumber) continue;
      if(!CloseBotPosition(ticket)) all=false;
   }
   return all;
}

bool RefreshDayStartBalance()
{
   datetime now=TimeTradeServer();
   if(now<=0) return false;
   MqlDateTime day;
   TimeToStruct(now,day);
   day.hour=0; day.min=0; day.sec=0;
   datetime start=StructToTime(day);
   if(start<=0 || !HistorySelect(start,now)) return false;
   double realized=0.0;
   for(int i=0;i<HistoryDealsTotal();i++)
   {
      ulong deal=HistoryDealGetTicket(i);
      if(deal==0) return false;
      realized+=HistoryDealGetDouble(deal,DEAL_PROFIT)+
                HistoryDealGetDouble(deal,DEAL_COMMISSION)+
                HistoryDealGetDouble(deal,DEAL_SWAP)+
                HistoryDealGetDouble(deal,DEAL_FEE);
   }
   g_dayStartBalance=AccountInfoDouble(ACCOUNT_BALANCE)-realized;
   g_dayStartAt=start;
   // Persist a daily halt per broker day/account/magic. Restarting the EA or
   // recovering equity must never silently re-enable entries before day rollover.
   g_dailyHaltKey="TG_DH_"+IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN))+"_"+
                  IntegerToString(InpMagicNumber)+"_"+IntegerToString((long)start);
   g_dailyHalt=GlobalVariableCheck(g_dailyHaltKey) && GlobalVariableGet(g_dailyHaltKey)>0.5;
   return MathIsValidNumber(g_dayStartBalance) && g_dayStartBalance>0;
}

bool CheckDailyLossGuard()
{
   datetime brokerNow=TimeTradeServer();
   if(brokerNow<=0) return false;
   MqlDateTime currentDay;
   TimeToStruct(brokerNow,currentDay);
   currentDay.hour=0; currentDay.min=0; currentDay.sec=0;
   datetime currentDayStart=StructToTime(currentDay);
   if(g_dayStartBalance<=0 || currentDayStart!=g_dayStartAt)
      if(!RefreshDayStartBalance()) return false;
   double equity=AccountInfoDouble(ACCOUNT_EQUITY);
   double floor=g_dayStartBalance*(1.0-InpDailyLossLimitPercent/100.0);
   if(!MathIsValidNumber(equity) || equity<=0) return false;
   if(equity<=floor)
   {
      g_dailyHalt=true;
      if(g_dailyHaltKey!="")
      {
         GlobalVariableSet(g_dailyHaltKey,1.0);
         GlobalVariablesFlush();
      }
      g_lastStatus="DAILY_LOSS_LIMIT";
      return false;
   }
   return !g_dailyHalt;
}

void ManageProfitProtection()
{
   if(CountBotPositions()==0)
   {
      g_peakFloatingUsd=0.0;
      g_profitLockTriggered=false;
      if(g_peakKey!="") GlobalVariableSet(g_peakKey,0.0);
      if(g_profitLockKey!="") GlobalVariableSet(g_profitLockKey,0.0);
      GlobalVariablesFlush();
      return;
   }
   if(g_profitLockTriggered)
   {
      CloseAllBotPositions();
      g_lastStatus="PORTFOLIO_PROFIT_GIVEBACK_GUARD_CLOSE_PENDING";
      return;
   }
   double floating=BotFloatingProfit();
   if(AccountInfoString(ACCOUNT_CURRENCY)=="USD")
   {
      if(floating>g_peakFloatingUsd)
      {
         g_peakFloatingUsd=floating;
         if(g_peakKey!="") { GlobalVariableSet(g_peakKey,g_peakFloatingUsd); GlobalVariablesFlush(); }
      }
      if(g_peakFloatingUsd>=20.0 && floating<=g_peakFloatingUsd*0.80)
      {
         g_profitLockTriggered=true;
         if(g_profitLockKey!="")
         {
            GlobalVariableSet(g_profitLockKey,1.0);
            GlobalVariablesFlush();
         }
         CloseAllBotPositions();
         g_lastStatus="PORTFOLIO_PROFIT_GIVEBACK_GUARD";
         return;
      }
   }

   for(int i=PositionsTotal()-1;i>=0;i--)
   {
      ulong ticket=PositionGetTicket(i);
      if(ticket==0 || !PositionSelectByTicket(ticket)) continue;
      if(PositionGetInteger(POSITION_MAGIC)!=InpMagicNumber) continue;
      string symbol=PositionGetString(POSITION_SYMBOL);
      ENUM_POSITION_TYPE side=(ENUM_POSITION_TYPE)PositionGetInteger(POSITION_TYPE);
      double entry=PositionGetDouble(POSITION_PRICE_OPEN);
      double oldSl=PositionGetDouble(POSITION_SL);
      double tp=PositionGetDouble(POSITION_TP);
      MqlTick tick;
      if(!SymbolInfoTick(symbol,tick) || tick.bid<=0 || tick.ask<tick.bid || tp<=0) continue;
      double targetDistance=MathAbs(tp-entry);
      double favourable=(side==POSITION_TYPE_BUY ? tick.bid-entry : entry-tick.ask);
      if(targetDistance<=0 || favourable<targetDistance*0.70) continue;
      double candidate=(side==POSITION_TYPE_BUY ? entry+favourable*0.70 : entry-favourable*0.70);
      double point=SymbolInfoDouble(symbol,SYMBOL_POINT);
      int digits=(int)SymbolInfoInteger(symbol,SYMBOL_DIGITS);
      long stops=SymbolInfoInteger(symbol,SYMBOL_TRADE_STOPS_LEVEL);
      long freeze=SymbolInfoInteger(symbol,SYMBOL_TRADE_FREEZE_LEVEL);
      double minDistance=(double)MathMax(1,MathMax(stops,freeze))*point;
      if(side==POSITION_TYPE_BUY)
      {
         candidate=MathMin(candidate,tick.bid-minDistance);
         if(candidate<=entry || candidate>=tp || (oldSl>0 && candidate<=oldSl+point)) continue;
      }
      else
      {
         candidate=MathMax(candidate,tick.ask+minDistance);
         if(candidate>=entry || candidate<=tp || (oldSl>0 && candidate>=oldSl-point)) continue;
      }
      candidate=NormalizeDouble(candidate,digits);
      if(!ModifyBotPositionStop(ticket,symbol,candidate,tp))
         Print("Tiger Scheme could not confirm protective stop update. Ticket=",ticket);
   }
}

string BuildCandleArrayJson(const ENUM_TIMEFRAMES timeframe,const int count)
{
   if(count<25 || count>240) return "";
   MqlRates rates[];
   ArraySetAsSeries(rates,true);
   if(CopyRates(_Symbol,timeframe,1,count,rates)!=count) return "";
   int digits=(int)SymbolInfoInteger(_Symbol,SYMBOL_DIGITS);
   string json="[";
   for(int i=count-1;i>=0;i--)
   {
      if(rates[i].time<=0 || rates[i].open<=0 || rates[i].high<rates[i].low ||
         rates[i].low<=0 || rates[i].open<rates[i].low || rates[i].open>rates[i].high ||
         rates[i].close<rates[i].low || rates[i].close>rates[i].high) return "";
      if(i<count-1) json+=",";
      json+="{\"epoch\":"+IntegerToString((long)rates[i].time)+
         ",\"open\":"+DoubleToString(rates[i].open,digits)+
         ",\"high\":"+DoubleToString(rates[i].high,digits)+
         ",\"low\":"+DoubleToString(rates[i].low,digits)+
         ",\"close\":"+DoubleToString(rates[i].close,digits)+"}";
   }
   return json+"]";
}

bool ExtractJsonNumber(const string payload,const string key,double &value)
{
   string needle="\""+key+"\":";
   int at=StringFind(payload,needle);
   if(at<0) return false;
   at+=StringLen(needle);
   while(at<StringLen(payload) && (StringGetCharacter(payload,at)==' ' ||
         StringGetCharacter(payload,at)=='\t')) at++;
   int end=at;
   while(end<StringLen(payload))
   {
      ushort c=StringGetCharacter(payload,end);
      if(!((c>='0'&&c<='9') || c=='-' || c=='+' || c=='.' || c=='e' || c=='E')) break;
      end++;
   }
   if(end<=at) return false;
   value=StringToDouble(StringSubstr(payload,at,end-at));
   return MathIsValidNumber(value);
}

bool GetSharedScalpingDecision(const MqlTick &tick,string &direction,
                               double &entry,double &stopLoss,double &takeProfit,
                               double &riskReward,double &confidence,long &signalEpoch,long &marketGateExpiry)
{
   direction="WAIT";
   string m1=BuildCandleArrayJson(PERIOD_M1,60);
   string m5=BuildCandleArrayJson(PERIOD_M5,30);
   string m15=BuildCandleArrayJson(PERIOD_M15,25);
   string h1=BuildCandleArrayJson(PERIOD_H1,25);
   string h4=BuildCandleArrayJson(PERIOD_H4,25);
   if(m1=="" || m5=="" || m15=="" || h1=="" || h4=="")
   { g_lastStatus="SHARED_STRATEGY_CANDLES_UNAVAILABLE"; return false; }

   string symbol=_Symbol;
   StringToUpper(symbol);
   long quoteEpoch=(long)tick.time;
   string body="{\"licenseKey\":\""+JsonEscape(InpLicenseKey)+
      "\",\"mt5Login\":\""+IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN))+
      "\",\"mt5Server\":\""+JsonEscape(AccountInfoString(ACCOUNT_SERVER))+
      "\",\"instrument\":\""+JsonEscape(symbol)+
      "\",\"accountMode\":\"DEMO\""+
      ",\"bid\":"+DoubleToString(tick.bid,(int)SymbolInfoInteger(_Symbol,SYMBOL_DIGITS))+
      ",\"ask\":"+DoubleToString(tick.ask,(int)SymbolInfoInteger(_Symbol,SYMBOL_DIGITS))+
      ",\"quoteAsOfUnix\":"+IntegerToString(quoteEpoch)+
      ",\"candles\":"+m1+
      ",\"trendCandles\":"+m5+
      ",\"contextCandles\":{\"M15\":"+m15+",\"H1\":"+h1+",\"H4\":"+h4+"}}";
   char request[],response[];
   string headers="Content-Type: application/json\r\nAccept: application/json\r\n";
   int copied=StringToCharArray(body,request,0,WHOLE_ARRAY,CP_UTF8);
   if(copied<=1) { g_lastStatus="SHARED_STRATEGY_REQUEST_INVALID"; return false; }
   ArrayResize(request,copied-1);
   string responseHeaders;
   ResetLastError();
   int status=WebRequest("POST",InpScalpingDecisionApiUrl,headers,InpHttpTimeoutMs,
                         request,response,responseHeaders);
   if(status!=200)
   { g_lastStatus="SHARED_STRATEGY_HTTP_"+IntegerToString(status); return false; }
   string payload=CharArrayToString(response,0,WHOLE_ARRAY,CP_UTF8);
   long expiry=0;
   if(StringFind(payload,"\"schemaVersion\":1")<0 ||
      StringFind(payload,"\"status\":\"DECISION\"")<0 ||
      StringFind(payload,"\"strategyVersion\":\"SHARED_SCALPING_ENGINE_V1\"")<0 ||
      StringFind(payload,"\"executionAuthorized\":false")<0 ||
      StringFind(payload,"\"instrument\":\""+symbol+"\"")<0 ||
      !ExtractJsonInteger(payload,"expiresAtUnix",expiry) ||
      !ExtractJsonInteger(payload,"marketGateExpiresAtUnix",marketGateExpiry) ||
      expiry<(long)TimeGMT() || expiry>(long)TimeGMT()+10 ||
      marketGateExpiry<(long)TimeGMT() || marketGateExpiry>(long)TimeGMT()+60)
   { g_lastStatus="SHARED_STRATEGY_WAIT_OR_STALE"; return false; }
   if(StringFind(payload,"\"direction\":\"BUY\"")>=0) direction="BUY";
   else if(StringFind(payload,"\"direction\":\"SELL\"")>=0) direction="SELL";
   else { g_lastStatus="SHARED_STRATEGY_DIRECTION_INVALID"; return false; }
   if(!ExtractJsonNumber(payload,"entry",entry) ||
      !ExtractJsonNumber(payload,"stopLoss",stopLoss) ||
      !ExtractJsonNumber(payload,"takeProfit",takeProfit) ||
      !ExtractJsonNumber(payload,"riskReward",riskReward) ||
      !ExtractJsonNumber(payload,"confidence",confidence) ||
      !ExtractJsonInteger(payload,"signalEpoch",signalEpoch))
   { g_lastStatus="SHARED_STRATEGY_LEVELS_INVALID"; return false; }
   if(entry<=0 || stopLoss<=0 || takeProfit<=0 || riskReward<1.5 || riskReward>3.0 ||
      confidence<0 || confidence>100 || signalEpoch<=0 ||
      (direction=="BUY" && !(stopLoss<entry && takeProfit>entry)) ||
      (direction=="SELL" && !(stopLoss>entry && takeProfit<entry)))
   { g_lastStatus="SHARED_STRATEGY_LEVELS_INVALID"; return false; }
   return true;
}

bool IsDecisionCheckDue()
{
   // The shared engine uses completed candles plus the live tick for its
   // continuation trigger. Check once per second, not once per M5 candle.
   uint nowMs=GetTickCount();
   if(g_lastDecisionMs!=0 && (uint)(nowMs-g_lastDecisionMs)<1000) return false;
   g_lastDecisionMs=nowMs;
   return true;
}

double CurrentBotOpenRiskCash(bool &valid)
{
   valid=false;
   double total=0.0;
   for(int i=PositionsTotal()-1;i>=0;i--)
   {
      ulong ticket=PositionGetTicket(i);
      if(ticket==0 || !PositionSelectByTicket(ticket)) return 0.0;
      if(PositionGetInteger(POSITION_MAGIC)!=InpMagicNumber) continue;
      string symbol=PositionGetString(POSITION_SYMBOL);
      double entry=PositionGetDouble(POSITION_PRICE_OPEN);
      double stop=PositionGetDouble(POSITION_SL);
      double volume=PositionGetDouble(POSITION_VOLUME);
      ENUM_POSITION_TYPE side=(ENUM_POSITION_TYPE)PositionGetInteger(POSITION_TYPE);
      if(symbol=="" || entry<=0 || stop<=0 || volume<=0) return 0.0;
      ENUM_ORDER_TYPE type=(side==POSITION_TYPE_BUY ? ORDER_TYPE_BUY : ORDER_TYPE_SELL);
      double pnlAtStop=0.0;
      if(!OrderCalcProfit(type,symbol,volume,entry,stop,pnlAtStop) || !MathIsValidNumber(pnlAtStop)) return 0.0;
      total+=MathCeil(MathMax(0.0,-pnlAtStop)*100.0)/100.0;
   }
   valid=MathIsValidNumber(total) && total>=0;
   return valid ? total : 0.0;
}
double CalculateVolume(const ENUM_ORDER_TYPE type,const double entry,const double sl)
{
   double riskCash=AccountInfoDouble(ACCOUNT_EQUITY)*InpRiskPercent/100.0;
   double oneLotPnl=0.0;
   if(riskCash<=0 || !OrderCalcProfit(type,_Symbol,1.0,entry,sl,oneLotPnl)) return 0.0;
   double lossPerLot=MathAbs(oneLotPnl);
   if(lossPerLot<=0 || !MathIsValidNumber(lossPerLot)) return 0.0;
   double raw=riskCash/lossPerLot;
   double step=SymbolInfoDouble(_Symbol,SYMBOL_VOLUME_STEP);
   double minVol=SymbolInfoDouble(_Symbol,SYMBOL_VOLUME_MIN);
   double maxVol=SymbolInfoDouble(_Symbol,SYMBOL_VOLUME_MAX);
   if(step<=0 || minVol<=0 || maxVol<minVol) return 0.0;
   double volume=MathFloor(raw/step)*step;
   if(volume<minVol) return 0.0;
   volume=MathMin(volume,maxVol);
   double margin=0.0;
   if(!OrderCalcMargin(type,_Symbol,volume,entry,margin) ||
      margin>AccountInfoDouble(ACCOUNT_MARGIN_FREE)*0.80) return 0.0;
   double plannedPnl=0.0;
   bool openRiskValid=false;
   double currentRisk=CurrentBotOpenRiskCash(openRiskValid);
   double equity=AccountInfoDouble(ACCOUNT_EQUITY);
   if(!openRiskValid || !OrderCalcProfit(type,_Symbol,volume,entry,sl,plannedPnl) ||
      !MathIsValidNumber(plannedPnl) || !MathIsValidNumber(equity) || equity<=0) return 0.0;
   double plannedRisk=MathCeil(MathMax(0.0,-plannedPnl)*100.0)/100.0;
   double totalRiskLimit=equity*InpMaxTotalOpenRiskPercent/100.0;
   if(currentRisk+plannedRisk>totalRiskLimit) { g_lastStatus="MAX_TOTAL_OPEN_RISK_REACHED"; return 0.0; }
   return NormalizeDouble(volume,8);
}

void EvaluateAndTradeLocked()
{
   if(!g_licenseVerified || g_dailyHalt || g_profitLockTriggered || !CheckDailyLossGuard() ||
      !TerminalInfoInteger(TERMINAL_CONNECTED) ||
      !MQLInfoInteger(MQL_TRADE_ALLOWED) ||
      !AccountInfoInteger(ACCOUNT_TRADE_ALLOWED)) return;
   if(CountBotPositions()>=InpMaxConcurrentPositions) return;
   MqlTick tick;
   if(!SymbolInfoTick(_Symbol,tick) || tick.bid<=0 || tick.ask<tick.bid) return;
   double point=SymbolInfoDouble(_Symbol,SYMBOL_POINT);
   if(point<=0 || (tick.ask-tick.bid)/point>InpMaxSpreadPoints) return;

   string direction;
   double sharedEntry=0,sl=0,tp=0,riskReward=0,confidence=0;
   datetime signalEpoch=0;
   if(!GetSharedScalpingDecision(tick,direction,sharedEntry,sl,tp,riskReward,confidence,signalEpoch))
      return;
   double entry=(direction=="BUY" ? tick.ask : tick.bid);
   double maxDrift=MathMax((tick.ask-tick.bid)*3.0,point*10.0);
   if(MathAbs(entry-sharedEntry)>maxDrift)
   { g_lastStatus="SHARED_STRATEGY_QUOTE_DRIFT"; return; }

   string signalKey="TGSIG_"+IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN))+"_"+
                    IntegerToString(InpMagicNumber)+"_"+StringSubstr(_Symbol,0,12);
   if(GlobalVariableCheck(signalKey) && GlobalVariableGet(signalKey)>=(double)signalEpoch) return;
   if(!VerifyMarketIntelligenceGate(tick,direction,confidence,signalEpoch,riskReward)) return;

   ENUM_ORDER_TYPE orderType=(direction=="BUY" ? ORDER_TYPE_BUY : ORDER_TYPE_SELL);
   int digits=(int)SymbolInfoInteger(_Symbol,SYMBOL_DIGITS);
   sl=NormalizeDouble(sl,digits);
   tp=NormalizeDouble(tp,digits);
   long stops=SymbolInfoInteger(_Symbol,SYMBOL_TRADE_STOPS_LEVEL);
   long freeze=SymbolInfoInteger(_Symbol,SYMBOL_TRADE_FREEZE_LEVEL);
   double minStopDistance=(double)MathMax(1,MathMax(stops,freeze))*point;
   if((direction=="BUY" && !(sl<entry && tp>entry)) ||
      (direction=="SELL" && !(sl>entry && tp<entry)) ||
      MathAbs(entry-sl)<minStopDistance || MathAbs(entry-tp)<minStopDistance)
   { g_lastStatus="SHARED_STRATEGY_BROKER_STOPS_INVALID"; return; }
   double volume=CalculateVolume(orderType,entry,sl);
   if(volume<=0) { g_lastStatus="RISK_SIZE_BELOW_BROKER_MINIMUM"; return; }
   GlobalVariableSet(signalKey,(double)signalEpoch);
   GlobalVariablesFlush();
   bool sent=SendBotMarketOrder(orderType,volume,sl,tp);
   if(!sent)
   {
      g_lastStatus="BROKER_ORDER_NOT_CONFIRMED";
      Print("Tiger Scheme entry was not confirmed by the broker. No success is assumed.");
      return;
   }
   g_lastStatus=(direction=="BUY" ? "DEMO_BUY_SUBMITTED" : "DEMO_SELL_SUBMITTED");
}

bool AcquireEntryLock(double &token)
{
   token=0.0;
   if(g_entryLockKey=="") return false;
   if(!GlobalVariableCheck(g_entryLockKey)) GlobalVariableTemp(g_entryLockKey);
   if(!GlobalVariableCheck(g_entryLockKey)) return false;
   double current=GlobalVariableGet(g_entryLockKey);
   datetime now=TimeLocal();
   if(current!=0.0 && now-(datetime)current<30) return false;
   token=(double)now+(double)(GetTickCount()%1000)/1000.0;
   return GlobalVariableSetOnCondition(g_entryLockKey,token,current);
}

void ReleaseEntryLock(const double token)
{
   if(token>0.0 && g_entryLockKey!="")
      GlobalVariableSetOnCondition(g_entryLockKey,0.0,token);
}

void EvaluateAndTrade()
{
   double lockToken=0.0;
   if(!AcquireEntryLock(lockToken)) return;
   EvaluateAndTradeLocked();
   ReleaseEntryLock(lockToken);
}

int OnInit()
{
   if(InpMagicNumber!=62026002 ||
      InpRiskPercent<=0 || InpRiskPercent>0.25 ||
      InpMaxTotalOpenRiskPercent<=0 || InpMaxTotalOpenRiskPercent>2.0 ||
      InpDailyLossLimitPercent<=0 || InpDailyLossLimitPercent>20 ||
      InpMaxConcurrentPositions<1 || InpMaxConcurrentPositions>15 ||
      InpMaxSpreadPoints<1 || InpMaxSpreadPoints>500 ||
      InpLicenseRefreshSeconds<60 || InpLicenseRefreshSeconds>600 ||
      InpHttpTimeoutMs<1000 || InpHttpTimeoutMs>15000)
      return INIT_PARAMETERS_INCORRECT;
   if(AccountInfoString(ACCOUNT_CURRENCY)!="USD")
   {
      Print("Tiger Scheme currently requires a USD-denominated DEMO account so USD portfolio guards remain accurate.");
      return INIT_FAILED;
   }
   if((ENUM_ACCOUNT_TRADE_MODE)AccountInfoInteger(ACCOUNT_TRADE_MODE)!=ACCOUNT_TRADE_MODE_DEMO)
   {
      Print("Tiger Scheme is DEMO-only. REAL and contest accounts are blocked.");
      return INIT_FAILED;
   }
   if((ENUM_ACCOUNT_MARGIN_MODE)AccountInfoInteger(ACCOUNT_MARGIN_MODE)!=ACCOUNT_MARGIN_MODE_RETAIL_HEDGING)
   {
      Print("Tiger Scheme requires an MT5 hedging account so bot-owned and manual positions remain isolated.");
      return INIT_FAILED;
   }
   g_boundLogin=AccountInfoInteger(ACCOUNT_LOGIN);
   g_boundServer=AccountInfoString(ACCOUNT_SERVER);
   g_licenseVerified=VerifyLicense("ACTIVATE");
   if(!g_licenseVerified) return INIT_FAILED;
   if(!RefreshDayStartBalance()) return INIT_FAILED;
   g_peakKey="TIGER_SCHEME_PEAK_"+IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN))+"_"+IntegerToString(InpMagicNumber);
   g_profitLockKey="TG_PL_"+IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN))+"_"+IntegerToString(InpMagicNumber);
   g_entryLockKey="TIGER_SCHEME_LOCK_"+IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN))+"_"+IntegerToString(InpMagicNumber);
   if(!GlobalVariableCheck(g_entryLockKey)) GlobalVariableTemp(g_entryLockKey);
   if(GlobalVariableCheck(g_peakKey)) g_peakFloatingUsd=MathMax(0.0,GlobalVariableGet(g_peakKey));
   if(CountBotPositions()==0)
   {
      g_peakFloatingUsd=0.0;
      g_profitLockTriggered=false;
      GlobalVariableSet(g_profitLockKey,0.0);
   }
   else
   {
      g_peakFloatingUsd=MathMax(g_peakFloatingUsd,BotFloatingProfit());
      g_profitLockTriggered=GlobalVariableCheck(g_profitLockKey) && GlobalVariableGet(g_profitLockKey)>0.5;
   }
   GlobalVariableSet(g_peakKey,g_peakFloatingUsd);
   GlobalVariablesFlush();
   EventSetTimer(5);
   g_lastStatus="READY_DEMO";
   return INIT_SUCCEEDED;
}

void OnTimer()
{
   if(!IsBoundDemoAccountCurrent())
   {
      g_licenseVerified=false;
      g_lastStatus="ACCOUNT_IDENTITY_CHANGED_BLOCKED";
      return;
   }
   if(TimeCurrent()-g_lastLicenseCheck>=InpLicenseRefreshSeconds)
      g_licenseVerified=VerifyLicense("VERIFY");
   bool dailyAllowed=CheckDailyLossGuard();
   if(!dailyAllowed && g_dailyHalt)
   {
      bool allClosed=CloseAllBotPositions();
      g_lastStatus=allClosed ? "DAILY_LOSS_LIMIT" : "DAILY_LOSS_GUARD_CLOSE_PENDING";
   }
   else if(!dailyAllowed)
      g_lastStatus="DAILY_LOSS_GUARD_UNAVAILABLE";
   // Existing DEMO positions remain managed even when license verification or
   // the daily entry gate is unavailable. New entries remain blocked.
   ManageProfitProtection();
   Comment("TIGER SCHEME AI BOT | ",g_lastStatus,
           "\nAccount: DEMO | Symbol: ",_Symbol,
           "\nBot positions: ",CountBotPositions(),"/",InpMaxConcurrentPositions,
           "\nRisk/trade: ",DoubleToString(InpRiskPercent,2),"%",
           "\nDaily loss cap: ",DoubleToString(InpDailyLossLimitPercent,1),"%");
}

void OnTick()
{
   if(!IsBoundDemoAccountCurrent()) return;
   // Keep managing existing bot-owned positions if a license renewal fails.
   if(CountBotPositions()>0) ManageProfitProtection();
   if(!g_licenseVerified || g_dailyHalt || g_profitLockTriggered) return;
   if(IsDecisionCheckDue()) EvaluateAndTrade();
}

void OnDeinit(const int reason)
{
   EventKillTimer();
   Comment("");
}bool IsNewM5Bar()
{
   datetime bar=iTime(_Symbol,PERIOD_M5,0);
   if(bar<=0 || bar==g_lastBar) return false;
   g_lastBar=bar;
   return true;
}

bool GetValue(const int handle,const int shift,double &value)
{
   double data[];
   ArraySetAsSeries(data,true);
   if(handle==INVALID_HANDLE || CopyBuffer(handle,0,shift,1,data)!=1) return false;
   value=data[0];
   return MathIsValidNumber(value) && value>0;
}

bool HasSweepContinuation(bool &buy,bool &sell)
{
   buy=false; sell=false;
   MqlRates r[];
   ArraySetAsSeries(r,true);
   if(CopyRates(_Symbol,PERIOD_M5,1,12,r)!=12) return false;
   double priorLow=DBL_MAX,priorHigh=0.0;
   for(int i=2;i<12;i++)
   {
      priorLow=MathMin(priorLow,r[i].low);
      priorHigh=MathMax(priorHigh,r[i].high);
   }
   bool bullishSweep=r[1].low<priorLow && r[1].close>priorLow;
   bool bearishSweep=r[1].high>priorHigh && r[1].close<priorHigh;
   buy=bullishSweep && r[0].close>r[1].high;
   sell=bearishSweep && r[0].close<r[1].low;
   return true;
}

double CurrentBotOpenRiskCash(bool &valid)
{
   valid=false;
   double total=0.0;
   for(int i=PositionsTotal()-1;i>=0;i--)
   {
      ulong ticket=PositionGetTicket(i);
      if(ticket==0 || !PositionSelectByTicket(ticket)) return 0.0;
      if(PositionGetInteger(POSITION_MAGIC)!=InpMagicNumber) continue;
      string symbol=PositionGetString(POSITION_SYMBOL);
      double entry=PositionGetDouble(POSITION_PRICE_OPEN);
      double stop=PositionGetDouble(POSITION_SL);
      double volume=PositionGetDouble(POSITION_VOLUME);
      ENUM_POSITION_TYPE side=(ENUM_POSITION_TYPE)PositionGetInteger(POSITION_TYPE);
      if(symbol=="" || entry<=0 || stop<=0 || volume<=0) return 0.0;
      ENUM_ORDER_TYPE type=(side==POSITION_TYPE_BUY ? ORDER_TYPE_BUY : ORDER_TYPE_SELL);
      double pnlAtStop=0.0;
      if(!OrderCalcProfit(type,symbol,volume,entry,stop,pnlAtStop) || !MathIsValidNumber(pnlAtStop)) return 0.0;
      total+=MathCeil(MathMax(0.0,-pnlAtStop)*100.0)/100.0;
   }
   valid=MathIsValidNumber(total) && total>=0;
   return valid ? total : 0.0;
}
double CalculateVolume(const ENUM_ORDER_TYPE type,const double entry,const double sl)
{
   double riskCash=AccountInfoDouble(ACCOUNT_EQUITY)*InpRiskPercent/100.0;
   double oneLotPnl=0.0;
   if(riskCash<=0 || !OrderCalcProfit(type,_Symbol,1.0,entry,sl,oneLotPnl)) return 0.0;
   double lossPerLot=MathAbs(oneLotPnl);
   if(lossPerLot<=0 || !MathIsValidNumber(lossPerLot)) return 0.0;
   double raw=riskCash/lossPerLot;
   double step=SymbolInfoDouble(_Symbol,SYMBOL_VOLUME_STEP);
   double minVol=SymbolInfoDouble(_Symbol,SYMBOL_VOLUME_MIN);
   double maxVol=SymbolInfoDouble(_Symbol,SYMBOL_VOLUME_MAX);
   if(step<=0 || minVol<=0 || maxVol<minVol) return 0.0;
   double volume=MathFloor(raw/step)*step;
   if(volume<minVol) return 0.0;
   volume=MathMin(volume,maxVol);
   double margin=0.0;
   if(!OrderCalcMargin(type,_Symbol,volume,entry,margin) ||
      margin>AccountInfoDouble(ACCOUNT_MARGIN_FREE)*0.80) return 0.0;
   double plannedPnl=0.0;
   bool openRiskValid=false;
   double currentRisk=CurrentBotOpenRiskCash(openRiskValid);
   double equity=AccountInfoDouble(ACCOUNT_EQUITY);
   if(!openRiskValid || !OrderCalcProfit(type,_Symbol,volume,entry,sl,plannedPnl) ||
      !MathIsValidNumber(plannedPnl) || !MathIsValidNumber(equity) || equity<=0) return 0.0;
   double plannedRisk=MathCeil(MathMax(0.0,-plannedPnl)*100.0)/100.0;
   double totalRiskLimit=equity*InpMaxTotalOpenRiskPercent/100.0;
   if(currentRisk+plannedRisk>totalRiskLimit) { g_lastStatus="MAX_TOTAL_OPEN_RISK_REACHED"; return 0.0; }
   return NormalizeDouble(volume,8);
}

void EvaluateAndTradeLocked()
{
   if(!g_licenseVerified || g_dailyHalt || g_profitLockTriggered || !CheckDailyLossGuard() ||
      !TerminalInfoInteger(TERMINAL_CONNECTED) ||
      !MQLInfoInteger(MQL_TRADE_ALLOWED) ||
      !AccountInfoInteger(ACCOUNT_TRADE_ALLOWED)) return;
   if(CountBotPositions()>=InpMaxConcurrentPositions) return;
   MqlTick tick;
   if(!SymbolInfoTick(_Symbol,tick) || tick.bid<=0 || tick.ask<tick.bid) return;
   double point=SymbolInfoDouble(_Symbol,SYMBOL_POINT);
   if(point<=0 || (tick.ask-tick.bid)/point>InpMaxSpreadPoints) return;

   double fast,slow,trend,rsi,atr,m15Fast,m15Slow,h4Trend;
   if(!GetValue(g_fastEma,1,fast) || !GetValue(g_slowEma,1,slow) ||
      !GetValue(g_trendEma,1,trend) || !GetValue(g_rsi,1,rsi) ||
      !GetValue(g_atr,1,atr) || !GetValue(g_m15FastEma,1,m15Fast) ||
      !GetValue(g_m15SlowEma,1,m15Slow) || !GetValue(g_h4TrendEma,1,h4Trend)) return;
   double h1Close=iClose(_Symbol,PERIOD_H1,1);
   double h4Close=iClose(_Symbol,PERIOD_H4,1);
   double m1Open=iOpen(_Symbol,PERIOD_M1,1);
   double m1Close=iClose(_Symbol,PERIOD_M1,1);
   if(h1Close<=0 || h4Close<=0 || m1Open<=0 || m1Close<=0) return;
   bool sweepBuy=false,sweepSell=false;
   if(!HasSweepContinuation(sweepBuy,sweepSell)) return;
   bool buy=sweepBuy && fast>slow && m15Fast>m15Slow && tick.ask>trend &&
            h1Close>trend && h4Close>h4Trend && m1Close>m1Open &&
            rsi>=52.0 && rsi<=72.0;
   bool sell=sweepSell && fast<slow && m15Fast<m15Slow && tick.bid<trend &&
             h1Close<trend && h4Close<h4Trend && m1Close<m1Open &&
             rsi>=28.0 && rsi<=48.0;
   if(buy==sell) return;

   // Persist one attempt per completed M5 signal across chart instances and restarts.
   datetime signalBar=iTime(_Symbol,PERIOD_M5,1);
   if(signalBar<=0) return;
   // Confidence is a transparent rule-strength score, not a probability of profit.
   // Independent provider evidence remains mandatory at the shared server gate.
   double confidence=70.0;
   if(MathAbs(fast-slow)>=atr*0.05) confidence+=5.0;
   if(MathAbs(m15Fast-m15Slow)>=atr*0.08) confidence+=5.0;
   if(MathAbs(h1Close-trend)>=atr*0.10) confidence+=5.0;
   if(MathAbs(h4Close-h4Trend)>=atr*0.15) confidence+=5.0;
   if(MathAbs(m1Close-m1Open)>=atr*0.03) confidence+=5.0;
   confidence=MathMin(95.0,confidence);
   if(!VerifyMarketIntelligenceGate(tick,buy ? "BUY" : "SELL",confidence,signalBar+300,InpRewardRisk)) return;
   string signalKey="TGSIG_"+IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN))+"_"+
                    IntegerToString(InpMagicNumber)+"_"+StringSubstr(_Symbol,0,12);
   if(GlobalVariableCheck(signalKey) && GlobalVariableGet(signalKey)>=(double)signalBar) return;

   ENUM_ORDER_TYPE orderType=buy ? ORDER_TYPE_BUY : ORDER_TYPE_SELL;
   double entry=buy ? tick.ask : tick.bid;
   double stopDistance=atr*InpStopAtrMultiplier;
   double sl=buy ? entry-stopDistance : entry+stopDistance;
   double tp=buy ? entry+stopDistance*InpRewardRisk : entry-stopDistance*InpRewardRisk;
   int digits=(int)SymbolInfoInteger(_Symbol,SYMBOL_DIGITS);
   sl=NormalizeDouble(sl,digits); tp=NormalizeDouble(tp,digits);
   long stops=SymbolInfoInteger(_Symbol,SYMBOL_TRADE_STOPS_LEVEL);
   long freeze=SymbolInfoInteger(_Symbol,SYMBOL_TRADE_FREEZE_LEVEL);
   double minStopDistance=(double)MathMax(1,MathMax(stops,freeze))*point;
   if(MathAbs(entry-sl)<minStopDistance || MathAbs(entry-tp)<minStopDistance) return;
   double volume=CalculateVolume(orderType,entry,sl);
   if(volume<=0) { g_lastStatus="RISK_SIZE_BELOW_BROKER_MINIMUM"; return; }
   GlobalVariableSet(signalKey,(double)signalBar);
   GlobalVariablesFlush();

   bool sent=SendBotMarketOrder(buy ? ORDER_TYPE_BUY : ORDER_TYPE_SELL,volume,sl,tp);
   if(!sent)
   {
      g_lastStatus="BROKER_ORDER_NOT_CONFIRMED";
      Print("Tiger Scheme entry was not confirmed by the broker. No success is assumed.");
      return;
   }
   g_lastStatus=buy ? "DEMO_BUY_SUBMITTED" : "DEMO_SELL_SUBMITTED";
}


bool AcquireEntryLock(double &token)
{
   token=0.0;
   if(g_entryLockKey=="") return false;
   if(!GlobalVariableCheck(g_entryLockKey)) GlobalVariableTemp(g_entryLockKey);
   if(!GlobalVariableCheck(g_entryLockKey)) return false;
   double current=GlobalVariableGet(g_entryLockKey);
   datetime now=TimeLocal();
   if(current!=0.0 && now-(datetime)current<30) return false;
   token=(double)now+(double)(GetTickCount()%1000)/1000.0;
   return GlobalVariableSetOnCondition(g_entryLockKey,token,current);
}

void ReleaseEntryLock(const double token)
{
   if(token>0.0 && g_entryLockKey!="")
      GlobalVariableSetOnCondition(g_entryLockKey,0.0,token);
}

void EvaluateAndTrade()
{
   double lockToken=0.0;
   if(!AcquireEntryLock(lockToken)) return;
   EvaluateAndTradeLocked();
   ReleaseEntryLock(lockToken);
}

int OnInit()
{
   if(InpMagicNumber!=62026002 ||
      InpRiskPercent<=0 || InpRiskPercent>0.25 ||
      InpMaxTotalOpenRiskPercent<=0 || InpMaxTotalOpenRiskPercent>2.0 ||
      InpDailyLossLimitPercent<=0 || InpDailyLossLimitPercent>20 ||
      InpMaxConcurrentPositions<1 || InpMaxConcurrentPositions>15 ||
      InpMaxSpreadPoints<1 || InpMaxSpreadPoints>500 ||
      InpStopAtrMultiplier<=0 || InpStopAtrMultiplier>3.0 ||
      InpRewardRisk<1.5 || InpRewardRisk>3.0 ||
      InpLicenseRefreshSeconds<60 || InpLicenseRefreshSeconds>600 ||
      InpHttpTimeoutMs<1000 || InpHttpTimeoutMs>15000)
      return INIT_PARAMETERS_INCORRECT;
   if(AccountInfoString(ACCOUNT_CURRENCY)!="USD")
   {
      Print("Tiger Scheme currently requires a USD-denominated DEMO account so USD portfolio guards remain accurate.");
      return INIT_FAILED;
   }
   if((ENUM_ACCOUNT_TRADE_MODE)AccountInfoInteger(ACCOUNT_TRADE_MODE)!=ACCOUNT_TRADE_MODE_DEMO)
   {
      Print("Tiger Scheme is DEMO-only. REAL and contest accounts are blocked.");
      return INIT_FAILED;
   }
   if((ENUM_ACCOUNT_MARGIN_MODE)AccountInfoInteger(ACCOUNT_MARGIN_MODE)!=ACCOUNT_MARGIN_MODE_RETAIL_HEDGING)
   {
      Print("Tiger Scheme requires an MT5 hedging account so bot-owned and manual positions remain isolated.");
      return INIT_FAILED;
   }
   g_boundLogin=AccountInfoInteger(ACCOUNT_LOGIN);
   g_boundServer=AccountInfoString(ACCOUNT_SERVER);
   g_licenseVerified=VerifyLicense("ACTIVATE");
   if(!g_licenseVerified) return INIT_FAILED;
   if(!RefreshDayStartBalance()) return INIT_FAILED;
   g_fastEma=iMA(_Symbol,PERIOD_M5,InpFastEmaPeriod,0,MODE_EMA,PRICE_CLOSE);
   g_slowEma=iMA(_Symbol,PERIOD_M5,InpSlowEmaPeriod,0,MODE_EMA,PRICE_CLOSE);
   g_trendEma=iMA(_Symbol,PERIOD_H1,InpTrendEmaPeriod,0,MODE_EMA,PRICE_CLOSE);
   g_m15FastEma=iMA(_Symbol,PERIOD_M15,InpFastEmaPeriod,0,MODE_EMA,PRICE_CLOSE);
   g_m15SlowEma=iMA(_Symbol,PERIOD_M15,InpSlowEmaPeriod,0,MODE_EMA,PRICE_CLOSE);
   g_h4TrendEma=iMA(_Symbol,PERIOD_H4,InpTrendEmaPeriod,0,MODE_EMA,PRICE_CLOSE);
   g_rsi=iRSI(_Symbol,PERIOD_M5,InpRsiPeriod,PRICE_CLOSE);
   g_atr=iATR(_Symbol,PERIOD_M5,InpAtrPeriod);
   if(g_fastEma==INVALID_HANDLE || g_slowEma==INVALID_HANDLE ||
      g_trendEma==INVALID_HANDLE || g_m15FastEma==INVALID_HANDLE ||
      g_m15SlowEma==INVALID_HANDLE || g_h4TrendEma==INVALID_HANDLE ||
      g_rsi==INVALID_HANDLE || g_atr==INVALID_HANDLE)
      return INIT_FAILED;
   g_peakKey="TIGER_SCHEME_PEAK_"+IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN))+"_"+IntegerToString(InpMagicNumber);
   g_profitLockKey="TG_PL_"+IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN))+"_"+IntegerToString(InpMagicNumber);
   g_entryLockKey="TIGER_SCHEME_LOCK_"+IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN))+"_"+IntegerToString(InpMagicNumber);
   if(!GlobalVariableCheck(g_entryLockKey)) GlobalVariableTemp(g_entryLockKey);
   if(GlobalVariableCheck(g_peakKey)) g_peakFloatingUsd=MathMax(0.0,GlobalVariableGet(g_peakKey));
   if(CountBotPositions()==0)
   {
      g_peakFloatingUsd=0.0;
      g_profitLockTriggered=false;
      GlobalVariableSet(g_profitLockKey,0.0);
   }
   else
   {
      g_peakFloatingUsd=MathMax(g_peakFloatingUsd,BotFloatingProfit());
      g_profitLockTriggered=GlobalVariableCheck(g_profitLockKey) && GlobalVariableGet(g_profitLockKey)>0.5;
   }
   GlobalVariableSet(g_peakKey,g_peakFloatingUsd);
   GlobalVariablesFlush();
   EventSetTimer(5);
   g_lastStatus="READY_DEMO";
   return INIT_SUCCEEDED;
}

void OnTimer()
{
   if(!IsBoundDemoAccountCurrent())
   {
      g_licenseVerified=false;
      g_lastStatus="ACCOUNT_IDENTITY_CHANGED_BLOCKED";
      return;
   }
   if(TimeCurrent()-g_lastLicenseCheck>=InpLicenseRefreshSeconds)
      g_licenseVerified=VerifyLicense("VERIFY");
   bool dailyAllowed=CheckDailyLossGuard();
   if(!dailyAllowed && g_dailyHalt)
   {
      bool allClosed=CloseAllBotPositions();
      g_lastStatus=allClosed ? "DAILY_LOSS_LIMIT" : "DAILY_LOSS_GUARD_CLOSE_PENDING";
   }
   else if(!dailyAllowed)
      g_lastStatus="DAILY_LOSS_GUARD_UNAVAILABLE";
   // Existing DEMO positions remain managed even when license verification or
   // the daily entry gate is unavailable. New entries remain blocked.
   ManageProfitProtection();
   Comment("TIGER SCHEME AI BOT | ",g_lastStatus,
           "\nAccount: DEMO | Symbol: ",_Symbol,
           "\nBot positions: ",CountBotPositions(),"/",InpMaxConcurrentPositions,
           "\nRisk/trade: ",DoubleToString(InpRiskPercent,2),"%",
           "\nDaily loss cap: ",DoubleToString(InpDailyLossLimitPercent,1),"%");
}

void OnTick()
{
   if(!IsBoundDemoAccountCurrent()) return;
   // Keep managing existing bot-owned positions if a license renewal fails.
   if(CountBotPositions()>0) ManageProfitProtection();
   if(!g_licenseVerified || g_dailyHalt || g_profitLockTriggered) return;
   if(IsNewM5Bar()) EvaluateAndTrade();
}

void OnDeinit(const int reason)
{
   EventKillTimer();
   if(g_fastEma!=INVALID_HANDLE) IndicatorRelease(g_fastEma);
   if(g_slowEma!=INVALID_HANDLE) IndicatorRelease(g_slowEma);
   if(g_trendEma!=INVALID_HANDLE) IndicatorRelease(g_trendEma);
   if(g_m15FastEma!=INVALID_HANDLE) IndicatorRelease(g_m15FastEma);
   if(g_m15SlowEma!=INVALID_HANDLE) IndicatorRelease(g_m15SlowEma);
   if(g_h4TrendEma!=INVALID_HANDLE) IndicatorRelease(g_h4TrendEma);
   if(g_rsi!=INVALID_HANDLE) IndicatorRelease(g_rsi);
   if(g_atr!=INVALID_HANDLE) IndicatorRelease(g_atr);
   Comment("");
}
