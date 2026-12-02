#ifndef YOUNG_TIGER_HMAC_MQH
#define YOUNG_TIGER_HMAC_MQH

// HMAC-SHA256 built from MT5's unkeyed SHA-256 primitive.
// CryptEncode(CRYPT_HASH_SHA256, ...) is used only for the inner/outer hashes;
// the HMAC ipad/opad construction is implemented here explicitly.
#define YT_HMAC_SHA256_BLOCK_SIZE 64
#define YT_HMAC_SHA256_DIGEST_SIZE 32

bool YoungTigerHmacSha256(const uchar &key[], const uchar &message[], uchar &mac[])
{
   uchar key_block[];
   ArrayResize(key_block, YT_HMAC_SHA256_BLOCK_SIZE);
   ArrayInitialize(key_block, 0);

   int key_size = ArraySize(key);
   if(key_size > YT_HMAC_SHA256_BLOCK_SIZE)
   {
      uchar empty_key[];
      uchar hashed_key[];
      ArrayResize(empty_key, 0);
      if(CryptEncode(CRYPT_HASH_SHA256, key, empty_key, hashed_key) != YT_HMAC_SHA256_DIGEST_SIZE)
         return false;
      if(ArrayCopy(key_block, hashed_key, 0, 0, YT_HMAC_SHA256_DIGEST_SIZE) != YT_HMAC_SHA256_DIGEST_SIZE)
         return false;
   }
   else if(key_size > 0)
   {
      if(ArrayCopy(key_block, key, 0, 0, key_size) != key_size)
         return false;
   }

   uchar inner_pad[];
   uchar outer_pad[];
   ArrayResize(inner_pad, YT_HMAC_SHA256_BLOCK_SIZE);
   ArrayResize(outer_pad, YT_HMAC_SHA256_BLOCK_SIZE);
   for(int i = 0; i < YT_HMAC_SHA256_BLOCK_SIZE; i++)
   {
      inner_pad[i] = (uchar)(key_block[i] ^ 0x36);
      outer_pad[i] = (uchar)(key_block[i] ^ 0x5C);
   }

   int message_size = ArraySize(message);
   uchar inner_data[];
   ArrayResize(inner_data, YT_HMAC_SHA256_BLOCK_SIZE + message_size);
   if(ArrayCopy(inner_data, inner_pad, 0, 0, YT_HMAC_SHA256_BLOCK_SIZE) != YT_HMAC_SHA256_BLOCK_SIZE)
      return false;
   if(message_size > 0 &&
      ArrayCopy(inner_data, message, YT_HMAC_SHA256_BLOCK_SIZE, 0, message_size) != message_size)
      return false;

   uchar empty_key[];
   uchar inner_hash[];
   ArrayResize(empty_key, 0);
   if(CryptEncode(CRYPT_HASH_SHA256, inner_data, empty_key, inner_hash) != YT_HMAC_SHA256_DIGEST_SIZE)
      return false;

   uchar outer_data[];
   ArrayResize(outer_data, YT_HMAC_SHA256_BLOCK_SIZE + YT_HMAC_SHA256_DIGEST_SIZE);
   if(ArrayCopy(outer_data, outer_pad, 0, 0, YT_HMAC_SHA256_BLOCK_SIZE) != YT_HMAC_SHA256_BLOCK_SIZE)
      return false;
   if(ArrayCopy(outer_data, inner_hash, YT_HMAC_SHA256_BLOCK_SIZE, 0, YT_HMAC_SHA256_DIGEST_SIZE) != YT_HMAC_SHA256_DIGEST_SIZE)
      return false;

   ArrayResize(mac, YT_HMAC_SHA256_DIGEST_SIZE);
   if(CryptEncode(CRYPT_HASH_SHA256, outer_data, empty_key, mac) != YT_HMAC_SHA256_DIGEST_SIZE)
   {
      ArrayResize(mac, 0);
      return false;
   }
   return true;
}

string YoungTigerBytesToLowerHex(const uchar &data[])
{
   string result = "";
   for(int i = 0; i < ArraySize(data); i++)
      result += StringFormat("%02x", (int)data[i]);
   return result;
}

int YoungTigerHexNibble(const ushort character)
{
   if(character >= '0' && character <= '9') return (int)(character - '0');
   if(character >= 'a' && character <= 'f') return (int)(character - 'a') + 10;
   if(character >= 'A' && character <= 'F') return (int)(character - 'A') + 10;
   return -1;
}

bool YoungTigerLowerHexToBytes(const string hex, uchar &data[])
{
   int length = StringLen(hex);
   if(length == 0 || (length % 2) != 0)
      return false;

   ArrayResize(data, length / 2);
   for(int i = 0; i < length / 2; i++)
   {
      int high = YoungTigerHexNibble(StringGetCharacter(hex, i * 2));
      int low = YoungTigerHexNibble(StringGetCharacter(hex, i * 2 + 1));
      if(high < 0 || low < 0)
      {
         ArrayResize(data, 0);
         return false;
      }
      data[i] = (uchar)((high << 4) | low);
   }
   return true;
}

bool YoungTigerBase64ToBytes(const string base64, uchar &data[])
{
   int length = StringLen(base64);
   if(length < 4 || length > 32768 || (length % 4) != 0)
      return false;

   uchar encoded[];
   int encoded_size = StringToCharArray(base64, encoded, 0, WHOLE_ARRAY, CP_UTF8);
   if(encoded_size <= 1)
      return false;
   ArrayResize(encoded, encoded_size - 1);

   uchar empty_key[];
   ArrayResize(empty_key, 0);
   if(CryptDecode(CRYPT_BASE64, encoded, empty_key, data) <= 0)
      return false;

   // Reject alternate/non-canonical base64 spellings so transport bytes are stable.
   uchar canonical_base64[];
   int canonical_size = CryptEncode(CRYPT_BASE64, data, empty_key, canonical_base64);
   if(canonical_size <= 0)
   {
      ArrayResize(data, 0);
      return false;
   }
   string round_trip = CharArrayToString(canonical_base64, 0, canonical_size, CP_UTF8);
   if(round_trip != base64)
   {
      ArrayResize(data, 0);
      return false;
   }
   return true;
}

bool YoungTigerConstantTimeEqual(const uchar &left[], const uchar &right[])
{
   int left_size = ArraySize(left);
   int right_size = ArraySize(right);
   if(left_size != right_size)
      return false;

   uint difference = 0;
   for(int i = 0; i < left_size; i++)
      difference |= (uint)(left[i] ^ right[i]);
   return difference == 0;
}

bool YoungTigerVerifyHmacSha256(const uchar &key[], const uchar &message[], const uchar &signature[])
{
   if(ArraySize(signature) != YT_HMAC_SHA256_DIGEST_SIZE)
      return false;

   uchar calculated[];
   if(!YoungTigerHmacSha256(key, message, calculated))
      return false;
   return YoungTigerConstantTimeEqual(calculated, signature);
}

#endif // YOUNG_TIGER_HMAC_MQH
