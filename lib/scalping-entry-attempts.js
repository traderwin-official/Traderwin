/**
 * Bound automatic re-entry to one idempotent attempt per completed signal
 * candle and direction. A failed/ambiguous request may retry after a cooldown,
 * but it must reuse the same candle key so recovery cannot duplicate a batch.
 */
export function claimScalpingEntryAttempt({sessionId,instrument,candleEpoch,direction,attempts,now=Date.now(),retryAfterMs=5000}={}) {
  if((typeof sessionId!=="string"&&typeof sessionId!=="number")||
     typeof instrument!=="string"||!instrument.trim()||
     !Number.isFinite(candleEpoch)||candleEpoch<=0||
     !["BUY","SELL"].includes(direction)||
     !attempts||typeof attempts.get!=="function"||typeof attempts.set!=="function"||
     !Number.isFinite(now)||!Number.isFinite(retryAfterMs)||retryAfterMs<0) {
    throw new TypeError("Valid scalping entry-attempt context is required.");
  }
  const key=`${instrument.trim().toUpperCase()}:${Math.floor(candleEpoch)}:${direction}`;
  const previous=attempts.get(sessionId);
  if(previous?.key===key&&(previous.completed===true||now-previous.attemptedAt<retryAfterMs))return false;
  attempts.set(sessionId,{key,attemptedAt:now,completed:false});
  return true;
}

export function completeScalpingEntryAttempt({sessionId,attempts,completed=true}={}) {
  if(!attempts||typeof attempts.get!=="function"||typeof attempts.set!=="function")return false;
  const previous=attempts.get(sessionId);
  if(!previous)return false;
  attempts.set(sessionId,{...previous,completed:completed===true});
  return true;
}
