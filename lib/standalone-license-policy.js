export function isValidMt5Login(value){
  return /^\\d{4,20}$/.test(String(value||""));
}

export function isValidMt5Server(value){
  return typeof value==="string"&&value.length>=2&&value.length<=100&&
    value.trim()===value&&/^[\\x20-\\x7E]+$/.test(value);
}

export function isLicenseBoundToMt5Account(license,login,server){
  return Boolean(license?.bound_mt5_login&&license?.bound_mt5_server&&
    license.bound_mt5_login===login&&license.bound_mt5_server===server);
}
