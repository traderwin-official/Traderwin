#ifndef YOUNG_TIGER_EXECUTION_PROTOCOL_V2_MQH
#define YOUNG_TIGER_EXECUTION_PROTOCOL_V2_MQH

// Strict counterpart of services/mt5-bridge/execution-command-protocol.js.
// Parsing only: no broker mutation is permitted by this module itself.
struct YTExecutionCommandV2
{
   string id;
   string accountRef;
   string commandType;
   string idempotencyKey;
   datetime expiresAt;
   string symbol;
   string side;
   ulong positionTicket;
   ulong positionIdentifier;
   ulong orderTicket;
   double volume;
   double expectedPrice;
   double stopLoss;
   double takeProfit;
   long magicNumber;
};

bool YTExecV2Hex(const ushort c)
{
   return (c>='0' && c<='9') || (c>='a' && c<='f') || (c>='A' && c<='F');
}

bool YTExecV2Uuid(const string value)
{
   if(StringLen(value)!=36) return false;
   for(int i=0;i<36;i++)
   {
      ushort c=StringGetCharacter(value,i);
      if(i==8 || i==13 || i==18 || i==23)
      { if(c!='-') return false; }
      else if(!YTExecV2Hex(c)) return false;
      if(i==14 && !(c>='1' && c<='8')) return false;
      if(i==19 && !(c=='8' || c=='9' || c=='a' || c=='b' || c=='A' || c=='B')) return false;
   }
   return true;
}

bool YTExecV2Idempotency(const string value)
{
   int n=StringLen(value);
   if(n<16 || n>128) return false;
   for(int i=0;i<n;i++)
   {
      ushort c=StringGetCharacter(value,i);
      if(!((c>='A'&&c<='Z')||(c>='a'&&c<='z')||
           (c>='0'&&c<='9')||c=='.'||c=='_'||c==':'||c=='-')) return false;
   }
   return true;
}

bool YTExecV2Decimal(const string value,double &number)
{
   int n=StringLen(value);
   if(n<1 || n>32) return false;
   int dotCount=0, decimals=0, digits=0;
   for(int i=0;i<n;i++)
   {
      ushort c=StringGetCharacter(value,i);
      if(c=='.')
      {
         dotCount++;
         if(i==0 || i==n-1 || dotCount>1) return false;
      }
      else if(c>='0' && c<='9')
      {
         digits++;
         if(dotCount>0) decimals++;
      }
      else return false;
   }
   if(digits<1 || decimals>12) return false;
   if(n>1 && StringGetCharacter(value,0)=='0' &&
      StringGetCharacter(value,1)>='0' && StringGetCharacter(value,1)<='9') return false;
   number=StringToDouble(value);
   return MathIsValidNumber(number) && number>0.0;
}

bool YTExecV2Ticket(const string value,ulong &ticket)
{
   int n=StringLen(value);
   if(n<1 || n>19 || StringGetCharacter(value,0)=='0') return false;
   for(int i=0;i<n;i++)
   {
      ushort c=StringGetCharacter(value,i);
      if(c<'0'||c>'9') return false;
   }
   if(n==19 && StringCompare(value,"9223372036854775807")>0) return false;
   long parsed=StringToInteger(value);
   if(parsed<=0) return false;
   ticket=(ulong)parsed;
   return true;
}

bool YTExecV2Symbol(const string value)
{
   int n=StringLen(value);
   if(n<1 || n>32) return false;
   for(int i=0;i<n;i++)
   {
      ushort c=StringGetCharacter(value,i);
      // Keep byte-for-byte parity with the server SYMBOL_RE.
      if(!((c>='A'&&c<='Z')||(c>='a'&&c<='z')||
           (c>='0'&&c<='9')||c=='.'||c=='_'||c=='-')) return false;
   }
   return true;
}

bool YTExecV2Magic(const string value,const long expectedMagic)
{
   int n=StringLen(value);
   if(n<1 || n>16 || StringGetCharacter(value,0)=='0' || expectedMagic<=0)
      return false;
   for(int i=0;i<n;i++)
   {
      ushort c=StringGetCharacter(value,i);
      if(c<'0' || c>'9') return false;
   }
   // StringToInteger is signed; compare the canonical decimal round-trip too.
   long parsed=StringToInteger(value);
   return parsed==expectedMagic && parsed>0 &&
          StringFormat("%I64d",parsed)==value;
}


bool YTExecV2JournalRowValid(const string &fields[],const int count)
{
   if(count!=7 || !YTExecV2Uuid(fields[0]) || !YTExecV2Idempotency(fields[1])) return false;
   if(fields[2]!="PENDING" && fields[2]!="APPLIED" &&
      fields[2]!="UNKNOWN" && fields[2]!="REJECTED") return false;
   for(int i=3;i<7;i++)
   {
      if(StringLen(fields[i])>32 || StringFind(fields[i],"|")>=0) return false;
      for(int j=0;j<StringLen(fields[i]);j++)
      {
         ushort c=StringGetCharacter(fields[i],j);
         if(c<32 || c>126) return false;
      }
   }
   return true;
}

// Returns true when a command already has a durable record. A PENDING or
// UNKNOWN record must never be re-submitted after a restart or timeout.
bool YTExecV2JournalFind(const string fileName,const string commandId,
                         string &idempotencyKey,string &status)
{
   int handle=FileOpen(fileName,FILE_READ|FILE_TXT|FILE_ANSI|FILE_COMMON|FILE_SHARE_READ);
   if(handle==INVALID_HANDLE) return false;
   bool found=false;
   while(!FileIsEnding(handle))
   {
      string row=FileReadString(handle);
      if(row=="") continue;
      string fields[];
      int count=StringSplit(row,'|',fields);
      if(!YTExecV2JournalRowValid(fields,count))
      {
         idempotencyKey="CORRUPT"; status="UNKNOWN";
         FileClose(handle);
         return true;
      }
      if(fields[0]!=commandId) continue;
      if(found)
      {
         if(idempotencyKey!=fields[1] ||
            (status=="PENDING" && fields[2]!="APPLIED" && fields[2]!="UNKNOWN" && fields[2]!="REJECTED") ||
            (status!="PENDING" && status!=fields[2]))
         {
            idempotencyKey="CORRUPT"; status="UNKNOWN";
            FileClose(handle);
            return true;
         }
      }
      found=true; idempotencyKey=fields[1]; status=fields[2];
   }
   FileClose(handle);
   return found;
}

bool YTExecV2JournalAppend(const string fileName,const string commandId,
                           const string idempotencyKey,const string status,
                           const string brokerOrderId,const string brokerDealId,
                           const string volume,const string price,
                           const int maxBytes=2097152)
{
   if(!YTExecV2Uuid(commandId) || !YTExecV2Idempotency(idempotencyKey) ||
      (status!="PENDING" && status!="APPLIED" && status!="UNKNOWN" && status!="REJECTED") ||
      StringLen(brokerOrderId)>32 || StringLen(brokerDealId)>32 ||
      StringLen(volume)>32 || StringLen(price)>32 || maxBytes<1024) return false;
   string row=commandId+"|"+idempotencyKey+"|"+status+"|"+
              brokerOrderId+"|"+brokerDealId+"|"+volume+"|"+price;
   string fields[];
   if(StringSplit(row,'|',fields)!=7 || !YTExecV2JournalRowValid(fields,7)) return false;
   string oldKey="",oldStatus="";
   if(YTExecV2JournalFind(fileName,commandId,oldKey,oldStatus))
   {
      if(oldKey=="CORRUPT" || oldKey!=idempotencyKey) return false;
      if(oldStatus!="PENDING") return false;
      if(status=="PENDING") return true;
      if(status!="APPLIED" && status!="UNKNOWN" && status!="REJECTED") return false;
   }
   int handle=FileOpen(fileName,FILE_READ|FILE_WRITE|FILE_TXT|FILE_ANSI|FILE_COMMON|FILE_SHARE_READ);
   if(handle==INVALID_HANDLE) return false;
   ulong before=FileSize(handle);
   uint bytes=(uint)StringLen(row)+1;
   if(before>(ulong)maxBytes || before+bytes>(ulong)maxBytes)
   { FileClose(handle); return false; }
   FileSeek(handle,0,SEEK_END);
   uint written=FileWriteString(handle,row+"\n");
   FileFlush(handle);
   ulong after=FileSize(handle);
   FileClose(handle);
   return written==bytes && after==before+bytes;
}

bool YTExecV2Parse(const string rawLine,const string expectedAccountRef,
                   const long expectedMagic,YTExecutionCommandV2 &command)
{
   int n=StringLen(rawLine);
   if(n<1 || n>1024 || !YTExecV2Uuid(expectedAccountRef) || expectedMagic<=0) return false;
   if(StringGetCharacter(rawLine,n-1)!='\n') return false;
   string line=StringSubstr(rawLine,0,n-1);
   if(StringFind(line,"\r")>=0 || StringFind(line,"\n")>=0) return false;
   for(int i=0;i<StringLen(line);i++)
   {
      ushort c=StringGetCharacter(line,i);
      if(c<32 || c>126) return false;
   }

   string f[];
   int count=StringSplit(line,'|',f);
   if(count<9 || f[0]!="YTMT5CMD2" || !YTExecV2Uuid(f[1]) ||
      f[2]!=expectedAccountRef || f[3]!="DEMO" ||
      !YTExecV2Idempotency(f[5])) return false;
   for(int i=0;i<StringLen(f[6]);i++)
   {
      ushort c=StringGetCharacter(f[6],i);
      if(c<'0'||c>'9') return false;
   }
   if(StringLen(f[6])<1 || StringLen(f[6])>11 ||
      StringGetCharacter(f[6],0)=='0') return false;
   long expiry=StringToInteger(f[6]);
   if(StringFormat("%I64d",expiry)!=f[6]) return false;
   long now=(long)TimeGMT();
   if(expiry<=now || expiry-now>60) return false;

   command.id="";
   command.accountRef="";
   command.commandType="";
   command.idempotencyKey="";
   command.expiresAt=0;
   command.symbol="";
   command.side="";
   command.positionTicket=0;
   command.positionIdentifier=0;
   command.orderTicket=0;
   command.volume=0.0;
   command.expectedPrice=0.0;
   command.stopLoss=0.0;
   command.takeProfit=0.0;
   command.magicNumber=0;
   command.id=f[1];
   command.accountRef=f[2];
   command.commandType=f[4];
   command.idempotencyKey=f[5];
   command.expiresAt=(datetime)expiry;
   command.magicNumber=expectedMagic;

   if(f[4]=="PLACE_MARKET_ORDER")
   {
      if(count!=14 || !YTExecV2Symbol(f[7]) ||
         (f[8]!="BUY" && f[8]!="SELL")) return false;
      if(!YTExecV2Decimal(f[9],command.volume) ||
         !YTExecV2Decimal(f[10],command.expectedPrice) ||
         !YTExecV2Decimal(f[11],command.stopLoss) ||
         !YTExecV2Decimal(f[12],command.takeProfit)) return false;
      if((f[8]=="BUY" && !(command.stopLoss<command.expectedPrice && command.expectedPrice<command.takeProfit)) ||
         (f[8]=="SELL" && !(command.takeProfit<command.expectedPrice && command.expectedPrice<command.stopLoss))) return false;
      if(!YTExecV2Magic(f[13],expectedMagic)) return false;
      command.symbol=f[7]; command.side=f[8];
      return true;
   }
   if(f[4]=="CLOSE_POSITION")
   {
      if(count!=11 || !YTExecV2Ticket(f[7],command.positionTicket) ||
         !YTExecV2Ticket(f[8],command.positionIdentifier) ||
         !YTExecV2Decimal(f[9],command.volume)) return false;
      if(!YTExecV2Magic(f[10],expectedMagic)) return false;
      return true;
   }
   if(f[4]=="CANCEL_ORDER")
   {
      if(count!=9 || !YTExecV2Ticket(f[7],command.orderTicket)) return false;
      if(!YTExecV2Magic(f[8],expectedMagic)) return false;
      return true;
   }
   if(f[4]=="MODIFY_PROTECTION")
   {
      if(count!=12 || !YTExecV2Ticket(f[7],command.positionTicket) ||
         !YTExecV2Ticket(f[8],command.positionIdentifier) ||
         !YTExecV2Decimal(f[9],command.stopLoss) ||
         !YTExecV2Decimal(f[10],command.takeProfit)) return false;
      if(!YTExecV2Magic(f[11],expectedMagic)) return false;
      return true;
   }
   return false;
}
#endif
