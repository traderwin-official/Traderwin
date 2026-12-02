#property strict
#property script_show_inputs
#property description "Checks the Young Tiger MT5 HMAC-SHA256 implementation against a fixed non-production test vector."

#include "..\Include\YoungTigerHmac.mqh"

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

   string message_base64 = "eyJhY2NvdW50TW9kZSI6IkRFTU8iLCJhY2NvdW50UmVmIjoibXQ1LWRlbW8tMSIsImFjdGlvbiI6IlBSRVBBUkUiLCJzZXF1ZW5jZSI6N30=";
   uchar decoded_message[];
   if(!YoungTigerBase64ToBytes(message_base64, decoded_message) ||
      !YoungTigerConstantTimeEqual(message, decoded_message))
   {
      Print("YOUNG TIGER HMAC TEST FAILED: signed payload Base64 decode mismatch.");
      return;
   }

   uchar malformed_base64[];
   if(YoungTigerBase64ToBytes("AA=A", malformed_base64))
   {
      Print("YOUNG TIGER HMAC TEST FAILED: malformed Base64 was accepted.");
      return;
   }

   if(!YoungTigerHmacSha256(key, decoded_message, mac))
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

   uchar expected_mac[];
   if(!YoungTigerLowerHexToBytes(expected, expected_mac) ||
      !YoungTigerVerifyHmacSha256(key, decoded_message, expected_mac))
   {
      Print("YOUNG TIGER HMAC TEST FAILED: signature verifier rejected the valid vector.");
      return;
   }
   expected_mac[0] = (uchar)(expected_mac[0] ^ 0x01);
   if(YoungTigerVerifyHmacSha256(key, decoded_message, expected_mac))
   {
      Print("YOUNG TIGER HMAC TEST FAILED: signature verifier accepted a tampered MAC.");
      return;
   }

   uchar matching_mac[];
   ArrayResize(matching_mac, ArraySize(mac));
   if(ArrayCopy(matching_mac, mac) != ArraySize(mac) ||
      !YoungTigerConstantTimeEqual(mac, matching_mac))
   {
      Print("YOUNG TIGER HMAC TEST FAILED: constant-time equality rejected a matching MAC.");
      return;
   }
   matching_mac[0] = (uchar)(matching_mac[0] ^ 0x01);
   if(YoungTigerConstantTimeEqual(mac, matching_mac))
   {
      Print("YOUNG TIGER HMAC TEST FAILED: constant-time equality accepted a modified MAC.");
      return;
   }

   // RFC 4231 test case 6 also checks the key-longer-than-block-size path.
   string long_message_text = "Test Using Larger Than Block-Size Key - Hash Key First";
   string long_expected = "60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54";
   uchar long_key[];
   uchar long_message[];
   uchar long_mac[];
   ArrayResize(long_key, 131);
   ArrayInitialize(long_key, 0xAA);
   int long_message_bytes = StringToCharArray(long_message_text, long_message, 0, WHOLE_ARRAY, CP_UTF8);
   if(long_message_bytes <= 1)
   {
      Print("YOUNG TIGER HMAC TEST FAILED: long-vector UTF-8 encoding failed.");
      return;
   }
   ArrayResize(long_message, long_message_bytes - 1);
   if(!YoungTigerHmacSha256(long_key, long_message, long_mac) ||
      YoungTigerBytesToLowerHex(long_mac) != long_expected)
   {
      Print("YOUNG TIGER HMAC TEST FAILED: RFC 4231 long-key vector mismatch.");
      return;
   }

   Print("YOUNG TIGER HMAC TEST PASSED: both Node.js and RFC 4231 vectors match.");
}
