/** Identify an actual price trigger in the server-generated strategy candidate. */
export function assessAnalystEntryTrigger(candidate = {}) {
  const direction = String(candidate?.direction || "").toUpperCase();
  const indicators = candidate?.indicators && typeof candidate.indicators === "object"
    ? candidate.indicators : {};
  if (!["BUY","SELL"].includes(direction)) {
    return Object.freeze({confirmed:false,direction:"WAIT",type:"NONE",reason:"No directional candidate exists."});
  }
  const breakout = Number(indicators.breakout);
  if ((direction === "BUY" && breakout === 1) || (direction === "SELL" && breakout === -1)) {
    return Object.freeze({confirmed:true,direction,type:"DIRECTIONAL_BREAKOUT",reason:"The completed candle closed beyond the prior 20-candle range in the candidate direction."});
  }
  const expected = direction === "BUY" ? "BULLISH" : "BEARISH";
  const expectedStructure = direction === "BUY" ? "BULLISH_BREAK" : "BEARISH_BREAK";
  const structureConfirmed = indicators.structureConfirmation === expectedStructure;
  const sweepConfirmed = indicators.liquiditySweep === expected;
  const rejectionConfirmed = indicators.rejection === expected;
  if (structureConfirmed && (sweepConfirmed || rejectionConfirmed)) {
    return Object.freeze({
      confirmed:true,direction,
      type:sweepConfirmed ? "LIQUIDITY_SWEEP_CONTINUATION" : "STRUCTURE_REJECTION",
      reason:sweepConfirmed
        ? "A matching liquidity sweep and directional structure break are both present."
        : "A matching rejection and directional structure break are both present."
    });
  }
  return Object.freeze({
    confirmed:false,direction,type:"NONE",
    reason:"Directional bias exists, but no matching completed-candle breakout or structure-plus-sweep/rejection trigger is confirmed."
  });
}
