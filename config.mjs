// Shared by the build and server only. Only getPublicConfig() may be embedded
// in browser assets; never serialize process.env or getServerConfig().
const first=(env,names)=>names.map(name=>env[name]?.trim()).find(Boolean)||'';
function safePublicKey(key){
  if(key.startsWith('sb_secret_'))return false;
  try{if(JSON.parse(Buffer.from(key.split('.')[1],'base64url').toString()).role==='service_role')return false;}catch{}
  return true;
}
export function getPublicConfig(env){
  const names=['VITE_SUPABASE_ANON_KEY','VITE_SUPABASE_PUBLISHABLE_KEY','NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY','NEXT_PUBLIC_SUPABASE_ANON_KEY','SUPABASE_PUBLISHABLE_KEY','SUPABASE_ANON_KEY'];
  return {
    url:first(env,['VITE_SUPABASE_URL','NEXT_PUBLIC_SUPABASE_URL','SUPABASE_URL']),
    key:names.map(name=>env[name]?.trim()).find(key=>key&&safePublicKey(key))||'',
  };
}
export function getServerConfig(env){
  return {
    url:first(env,['SUPABASE_URL','NEXT_PUBLIC_SUPABASE_URL','VITE_SUPABASE_URL']),
    key:first(env,['SUPABASE_SERVICE_ROLE_KEY','SUPABASE_SECRET_KEY']),
    password:env.HOST_PASSWORD||'',
  };
}
export function databaseHeaders(key){
  return {apikey:key,'Content-Type':'application/json',...(!key.startsWith('sb_secret_')?{Authorization:`Bearer ${key}`}:{})};
}
