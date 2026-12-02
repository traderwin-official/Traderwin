#property strict
#property script_show_inputs
#property description "Checks the Young Tiger MT5 HMAC-SHA256 implementation against a fixed non-production test vector."

#include "..\\Include\\YoungTigerHmac.mqh"

void OnStart()
{
   string key_text = "YoungTiger-MT5-HMAC-Test-Secret-2026";
   string message_text = "{\"accountMode\":\"DEMO\",\"accountRef\":\"mt5-demo-1\",\"action\":\"PREPARE\",\"sequence\":7}";
   string expected = "a0f2be2e79cbcafd4d4d0e271255831d57136d9a61b8a6bc495d6880caf5b9f9";

   uchar key[];
   uchar message[];
   uchar mac[];

   int key_bytes = StringToCharArray(key_text, key, 0, WHOLE_ARRAY, CP_UTF8);
   int message_bytes = StringToCharArray(message_text, message, 0, WHOLE_ARRAY, CP_UTF8);
   if(key_bytes <= 1 || message_bytes <= 1)
   {
      Print("YOUNG TIGER HMAC TEST FAILED: UTF-8 encoding failed.");
      return;
   }

   // StringToCharArray includes a trailing NUL; the protocol vector does not.
   ArrayResize(key, key_bytes - 1);
   ArrayResize(message, message_bytes - 1);

   if(!YoungTigerHmacSha256(key, message, mac))
   {
      Print("YOUNG TIGER HMAC TEST FAILED: SHA-256 calculation failed. Error=", GetLastError());
      return;
   }

   string actual = YoungTigerBytesToLowerHex(mac);
   if(actual != expected)
   {
      Print("YOUNG TIGER HMAC TEST FAILED. Actual=", actual, " Expected=", expected);
      return;
   }

   Print("YOUNG TIGER HMAC TEST PASSED: HMAC-SHA256 matches the Node.js conformance vector.");
}
