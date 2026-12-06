import crypto from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { isValidMt5Login, isValidMt5Server, isLicenseBoundToMt5Account } from "../../lib/standalone-license-policy.js";
import { getGdeltNewsRiskStatus } from "../../lib/gdelt-news-risk.js";
import { getBiQuoteCalendarRiskStatus } from "../../lib/biquote-calendar-risk.js";

const SYMBOLS = new Set(["XAUUSD","XAGUSD","EURUSD","GBPUSD","USDJPY","USDCHF","USDCAD","AUDUSD","NZDUSD","BTCUSD","ETHUSD"]);
const hashKey = key => crypto.createHash("sha256").update(key).digest("hex");
const noStore = res => {
  res.setHeader("Cache-Control","no-store, max-age=0");
  res.setHeader("Pragma","no-cache");
};

export default async function handler(req,res) {
  noStore(res);
  if(req.method!=="POST") {
    res.setHeader("Allow","POST");
    return res.status(405).json({ok:false,status:"BLOCKED",reason:"METHOD_NOT_ALLOWED"});
  }
  const {SUPABASE_URL,SUPABASE_SERVICE_ROLE_KEY}=process.env;
  if(!SUPABASE_URL||!SUPABASE_SERVICE_ROLE_KEY)
    return res.status(503).json({ok:false,status:"BLOCKED",reason:"GATE_NOT_CONFIGURED"});
  try {
    const body=typeof req.body==="string"?JSON.parse(req.body):(req.body||{});
    const licenseKey=String(body.licenseKey||"").trim().toUpperCase();
    const mt5Login=String(body.mt5Login||"").trim();
    const mt5Server=String(body.mt5Server||"");
    const instrument=String(body.instrument||"").trim().toUpperCase();
    if(!/^TW-(?:[A-Z0-9]{4}-){5}[A-Z0-9]{4}$/.test(licenseKey)||
       !isValidMt5Login(mt5Login)||!isValidMt5Server(mt5Server)||!SYMBOLS.has(instrument))
      return res.status(400).json({ok:false,status:"BLOCKED",reason:"INVALID_GATE_REQUEST"});

    const db=createClient(SUPABASE_URL,SUPABASE_SERVICE_ROLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
    const {data:license,error}=await db.from("bot_licenses")
      .select("id,product_code,status,expires_at,bound_mt5_login,bound_mt5_server")
      .eq("license_key_hash",hashKey(licenseKey)).maybeSingle();
    if(error)throw error;
    if(!license||license.status!=="ACTIVE"||!String(license.product_code||"").startsWith("MT5_")||
       (license.expires_at&&Date.parse(license.expires_at)<=Date.now())||
       !isLicenseBoundToMt5Account(license,mt5Login,mt5Server))
      return res.status(403).json({ok:false,status:"BLOCKED",reason:"LICENSE_OR_ACCOUNT_BINDING_INVALID"});

    const [news,calendar]=await Promise.all([
      getGdeltNewsRiskStatus({instrument}),
      getBiQuoteCalendarRiskStatus({instrument})
    ]);
    const statuses=[news.status,calendar.status];
    const blackout=statuses.includes("BLACKOUT");
    const now=Date.now();
    const newsAt=Date.parse(news.checkedAt||"");
    const calendarAt=Date.parse(calendar.checkedAt||"");
    const newsFresh=Number.isFinite(newsAt)&&now-newsAt>=0&&now-newsAt<=20*60*1000;
    const calendarFresh=Number.isFinite(calendarAt)&&now-calendarAt>=0&&now-calendarAt<=2*60*1000;
    // UNKNOWN is not clearance. Both upstream providers must explicitly establish
    // CLEAR, with recent source timestamps, before an EA can receive CLEAR.
    const clear=statuses.length===2&&statuses.every(value=>value==="CLEAR")&&newsFresh&&calendarFresh;
    const checkedAt=new Date(now).toISOString();
    return res.status(200).json({
      ok:true,
      schema:"YT_MARKET_GATE_V1",
      status:clear?"CLEAR":"BLOCKED",
      reason:blackout?"HIGH_IMPACT_NEWS_OR_CALENDAR_BLACKOUT":
        !newsFresh?"NEWS_SOURCE_STALE_OR_UNVERIFIED":
        !calendarFresh?"CALENDAR_SOURCE_STALE_OR_UNVERIFIED":
        clear?"ALL_REQUIRED_RISK_SOURCES_CLEAR":"MARKET_INTELLIGENCE_CLEARANCE_NOT_ESTABLISHED",
      instrument,
      checkedAt,
      sources:{
        news:{provider:news.provider||"GDELT_DOC_2_0",status:news.status||"UNKNOWN",checkedAt:news.checkedAt||null,fresh:newsFresh,reason:news.reason||"UNKNOWN"},
        calendar:{provider:calendar.provider||"BIQUOTE",status:calendar.status||"UNKNOWN",checkedAt:calendar.checkedAt||null,fresh:calendarFresh,reason:calendar.reason||"UNKNOWN"}
      },
      executionAuthorized:false
    });
  } catch(error) {
    console.error("MT5 market-intelligence gate failed:",error?.message||"unknown");
    return res.status(503).json({ok:false,status:"BLOCKED",reason:"MARKET_INTELLIGENCE_GATE_UNAVAILABLE"});
  }
}
