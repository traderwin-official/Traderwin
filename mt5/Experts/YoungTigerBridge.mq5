#property strict
#property version   "1.05"
#property description "Young Tiger FX MT5 DEMO telemetry bridge. Never places or modifies trades."

input string InpBridgeBaseUrl = "https://YOUR-BRIDGE-HOST";
input string InpBridgeToken = "";
input string InpAccountRef = "";
input string InpSymbolsCSV = "XAUUSD";
input long   InpBotMagicNumber = 62026001;
input int    InpHeartbeatSeconds = 2;
input int    InpHttpTimeoutMs = 4000;

bool g_ready = false;
bool g_mode_ready = false;
string g_last_error = "";

bool IsHexCharacter(const ushort ch)
{
   return (ch >= '0' && ch <= '9') ||
          (ch >= 'a' && ch <= 'f') ||
          (ch >= 'A' && ch <= 'F');
}

bool IsValidAccountRef(const string value)
{
   if(StringLen(value) != 36) return false;
   for(int i = 0; i < 36; i++)
   {
      ushort ch = StringGetCharacter(value, i);
      if(i == 8 || i == 13 || i == 18 || i == 23)
      {
         if(ch != '-') return false;
      }
      else if(!IsHexCharacter(ch)) return false;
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
      if(ch == '\\') out += "\\\";
      else if(ch == '"') out += "\\"";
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
         continue;

      MqlTick tick;
      if(!SymbolInfoTick(symbol, tick) || tick.bid <= 0 || tick.ask < tick.bid)
         continue;

      long digits = SymbolInfoInteger(symbol, SYMBOL_DIGITS);
      long trade_mode = SymbolInfoInteger(symbol, SYMBOL_TRADE_MODE);
      string currency_base = SymbolInfoString(symbol, SYMBOL_CURRENCY_BASE);
      string currency_profit = SymbolInfoString(symbol, SYMBOL_CURRENCY_PROFIT);
      string currency_margin = SymbolInfoString(symbol, SYMBOL_CURRENCY_MARGIN);
      if(!first) json += ",";
      first = false;
      json += StringFormat(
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
         tick.bid, tick.ask, tick.time_msc,
         (trade_mode != SYMBOL_TRADE_MODE_DISABLED ? "true" : "false")
      );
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
         continue;

      string symbol = PositionGetString(POSITION_SYMBOL);
      ENUM_POSITION_TYPE type = (ENUM_POSITION_TYPE)PositionGetInteger(POSITION_TYPE);
      string direction = (type == POSITION_TYPE_BUY ? "BUY" : "SELL");
      long magic = PositionGetInteger(POSITION_MAGIC);
      string source = (InpBotMagicNumber > 0 && magic == InpBotMagicNumber)
                      ? "BOT" : "MANUAL";
      if(!first) json += ",";
      first = false;
      json += StringFormat(
         "{\"ticket\":\"%I64u\",\"positionIdentifier\":\"%I64u\",\"symbol\":\"%s\","
         "\"direction\":\"%s\",\"volume\":%.8f,"
         "\"entryPrice\":%.10f,\"stopLoss\":%.10f,\"takeProfit\":%.10f,"
         "\"profitAccountCurrency\":%.2f,\"profitCurrency\":\"%s\","
         "\"magic\":%I64d,\"sourceHint\":\"%s\","
         "\"accountRef\":\"%s\",\"accountMode\":\"%s\"}",
         ticket, PositionGetInteger(POSITION_IDENTIFIER), JsonEscape(symbol), direction,
         PositionGetDouble(POSITION_VOLUME),
         PositionGetDouble(POSITION_PRICE_OPEN),
         PositionGetDouble(POSITION_SL),
         PositionGetDouble(POSITION_TP),
         PositionGetDouble(POSITION_PROFIT),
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
   int total = MathMin(OrdersTotal(), 500);
   for(int i = 0; i < total; i++)
   {
      ulong ticket = OrderGetTicket(i);
      if(ticket == 0 || !OrderSelect(ticket)) continue;
      string symbol = OrderGetString(ORDER_SYMBOL);
      double initialVolume = OrderGetDouble(ORDER_VOLUME_INITIAL);
      double currentVolume = OrderGetDouble(ORDER_VOLUME_CURRENT);
      double priceOpen = OrderGetDouble(ORDER_PRICE_OPEN);
      if(symbol == "" || initialVolume <= 0 || currentVolume <= 0 || priceOpen <= 0)
         continue;
      if(!first) json += ",";
      first = false;
      json += StringFormat(
         "{\"ticket\":\"%I64u\",\"symbol\":\"%s\","
         "\"orderType\":%d,\"volumeInitial\":%.8f,\"volumeCurrent\":%.8f,"
         "\"priceOpen\":%.10f,\"stopLoss\":%.10f,\"takeProfit\":%.10f,"
         "\"magic\":%I64d,\"setupTimeMsc\":%I64d}",
         ticket, JsonEscape(symbol), (int)OrderGetInteger(ORDER_TYPE),
         initialVolume, currentVolume, priceOpen,
         OrderGetDouble(ORDER_SL), OrderGetDouble(ORDER_TP),
         OrderGetInteger(ORDER_MAGIC), OrderGetInteger(ORDER_TIME_SETUP_MSC)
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
      int start = MathMax(0, total - 100);
      for(int i = start; i < total; i++)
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
   json += "]";
   return json;
}

void PublishSnapshot()
{
   // Re-check on every timer cycle as well as OnInit. Account changes must
   // never carry an initialized telemetry session across into a REAL account.
   if(!g_ready || !g_mode_ready || CurrentAccountMode() != "DEMO")
   {
      g_mode_ready = false;
      g_last_error = "DEMO account required; telemetry halted";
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
      "\"expertTradeAllowed\":%s,\"killSwitchActive\":true,"
      "\"broker\":\"MT5\",\"login\":\"%I64d\","
      "\"server\":\"%s\",\"company\":\"%s\","
      "\"accountCurrency\":\"%s\",\"timestamp\":\"%s\","
      "\"eaExecutionMode\":\"TELEMETRY_ONLY\"}",
      JsonEscape(InpAccountRef), CurrentAccountMode(),
      terminal_connected ? "true" : "false",
      terminal_connected ? "true" : "false",
      terminal_trade_allowed ? "true" : "false",
      mql_trade_allowed ? "true" : "false",
      account_trade_allowed ? "true" : "false",
      expert_trade_allowed ? "true" : "false",
      AccountInfoInteger(ACCOUNT_LOGIN),
      JsonEscape(AccountInfoString(ACCOUNT_SERVER)),
      JsonEscape(AccountInfoString(ACCOUNT_COMPANY)),
      JsonEscape(AccountInfoString(ACCOUNT_CURRENCY)),
      timestamp
   );

   bool heartbeat_ok = SendJson("/v1/terminal/heartbeat", heartbeat);
   string snapshot = StringFormat(
      "{\"protocolVersion\":1,\"accountRef\":\"%s\",\"login\":\"%I64d\","
      "\"accountMode\":\"%s\",\"server\":\"%s\",\"timestamp\":\"%s\","
      "\"balance\":%.2f,\"equity\":%.2f,\"margin\":%.2f,"
      "\"freeMargin\":%.2f,\"marginLevel\":%.2f,\"leverage\":%d,"
      "\"accountCurrency\":\"%s\",\"positions\":%s,\"symbols\":%s,"
      "\"pendingOrders\":%s,\"recentDeals\":%s}",
      JsonEscape(InpAccountRef), AccountInfoInteger(ACCOUNT_LOGIN),
      CurrentAccountMode(), JsonEscape(AccountInfoString(ACCOUNT_SERVER)), IsoUtcNow(),
      AccountInfoDouble(ACCOUNT_BALANCE),
      AccountInfoDouble(ACCOUNT_EQUITY),
      AccountInfoDouble(ACCOUNT_MARGIN),
      AccountInfoDouble(ACCOUNT_MARGIN_FREE),
      AccountInfoDouble(ACCOUNT_MARGIN_LEVEL),
      (int)AccountInfoInteger(ACCOUNT_LEVERAGE),
      JsonEscape(AccountInfoString(ACCOUNT_CURRENCY)),
      BuildPositionSnapshots(), BuildSymbolSnapshots(),
      BuildPendingOrderSnapshots(), BuildRecentDealSnapshots()
   );
   bool snapshot_ok = SendJson("/v1/terminal/snapshot", snapshot);
   if(!heartbeat_ok || !snapshot_ok)
      Print("Young Tiger MT5 bridge telemetry issue: ", g_last_error);
}

int OnInit()
{
   if(!IsSafeBridgeUrl(InpBridgeBaseUrl) ||
      !IsSafeHeaderValue(InpBridgeToken, 24, 512) ||
      !IsValidAccountRef(InpAccountRef) ||
      !IsSafeSymbolsList(InpSymbolsCSV) ||
      InpBotMagicNumber <= 0 ||
      InpHeartbeatSeconds < 1 || InpHeartbeatSeconds > 10 ||
      InpHttpTimeoutMs < 500 || InpHttpTimeoutMs > 10000)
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

   g_mode_ready = true;
   g_ready = true;
   EventSetTimer(InpHeartbeatSeconds);
   Print("Young Tiger MT5 " + CurrentAccountMode() + " telemetry bridge initialized. No order functions are enabled.");
   PublishSnapshot();
   return INIT_SUCCEEDED;
}

void OnTimer()
{
   PublishSnapshot();
}

void OnDeinit(const int reason)
{
   EventKillTimer();
   g_ready = false;
   Print("Young Tiger MT5 telemetry bridge stopped. Reason=", reason);
}
