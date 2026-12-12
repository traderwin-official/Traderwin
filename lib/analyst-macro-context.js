const finite = value => value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value));
const text = (value, max=120) => typeof value === "string" ? value.trim().slice(0,max) : null;

/**
 * Produces a compact, non-directional macro cross-check for the Analyst.
 * Slow/context datasets are never promoted into intraday signals or event clearance.
 */
export function buildAnalystMacroContext({ officialMacro, beaMacro, treasuryYields, cftcCot, headlines=[] } = {}) {
  const nominal = treasuryYields?.observations?.at?.(-1)?.nominal10YearPercent;
  const real = treasuryYields?.observations?.at?.(-1)?.real10YearPercent;
  const nominalChange = treasuryYields?.nominal10YearDailyChange;
  const realChange = treasuryYields?.real10YearDailyChange;
  const movement = value => !finite(value) ? "UNAVAILABLE"
    : Number(value) >= 0.025 ? "UP" : Number(value) <= -0.025 ? "DOWN" : "LITTLE_CHANGE";
  const latestCot = cftcCot?.observations?.[0] || null;
  const cotChange = cftcCot?.weeklyNetChange;
  const inflationRows = [
    ...((Array.isArray(officialMacro?.observations) ? officialMacro.observations : []).map(row => ({
      source:"BLS", name:text(row?.name), category:text(row?.category), value:finite(row?.value)?Number(row.value):null,
      unit:text(row?.unit,48), period:text(row?.observationPeriod,16)
    }))),
    ...((Array.isArray(beaMacro?.observations) ? beaMacro.observations : []).map(row => ({
      source:"BEA", name:text(row?.name), category:text(row?.category), value:finite(row?.value)?Number(row.value):null,
      unit:text(row?.unit,48), period:text(row?.observationPeriod,16)
    })))
  ].filter(row => row.value !== null).slice(0,12);
  const topicCounts = {};
  for (const item of Array.isArray(headlines) ? headlines : []) {
    const topic=text(item?.macroTopic,40)||"GENERAL_MARKET";
    topicCounts[topic]=(topicCounts[topic]||0)+1;
  }
  return {
    schema:"YT_ANALYST_MACRO_CONTEXT_V1",
    purpose:"CONTEXT_ONLY",
    goldOpportunityCost:{
      status:treasuryYields?.status||"UNAVAILABLE",
      observationDate:text(treasuryYields?.observationDate,16),
      nominal10YearPercent:finite(nominal)?Number(nominal):null,
      real10YearPercent:finite(real)?Number(real):null,
      nominalDailyChangePp:finite(nominalChange)?Number(nominalChange):null,
      realDailyChangePp:finite(realChange)?Number(realChange):null,
      nominalMovement:movement(nominalChange),
      realMovement:movement(realChange),
      interpretation:"Real-yield movement is an opportunity-cost context for gold, not a standalone price-direction signal."
    },
    inflationAndActivity:{
      blsStatus:officialMacro?.status||"UNAVAILABLE",
      beaStatus:beaMacro?.status||"UNAVAILABLE",
      observations:inflationRows,
      interpretation:"Monthly observations are shown with their observation periods. No release surprise is inferred without matched actual, consensus, previous and revision values."
    },
    positioning:{
      status:cftcCot?.status||"UNAVAILABLE",
      reportDate:text(cftcCot?.reportDate,16),
      managedMoneyNet:finite(latestCot?.managedMoneyNet)?Number(latestCot.managedMoneyNet):null,
      weeklyNetChange:finite(cotChange)?Number(cotChange):null,
      positioningChange:!finite(cotChange)?"UNAVAILABLE":Number(cotChange)>0?"NET_LONG_INCREASE":Number(cotChange)<0?"NET_LONG_DECREASE":"NO_CHANGE",
      interpretation:"CFTC is delayed weekly futures positioning, not live order flow or an intraday trigger."
    },
    newsTopicCounts:topicCounts,
    missingLiveFactors:[
      "BROAD_USD_INDEX",
      "GOLD_ETF_FLOWS",
      "VERIFIED_GEOPOLITICAL_CORROBORATION",
      "COMPLETE_LICENSED_ECONOMIC_CALENDAR",
      "INDEPENDENT_SIGNED_PROVIDER_AGGREGATOR"
    ],
    overallDirectionalBias:"NOT_CALCULATED",
    executionAuthorized:false
  };
}
