import { test } from 'node:test';
import assert from 'node:assert/strict';
import {getPublicConfig,getServerConfig,databaseHeaders} from '../config.mjs';

test('Vercel Supabase integration names resolve to the app configuration',()=>{
  const env={NEXT_PUBLIC_SUPABASE_URL:' https://project.supabase.co ',SUPABASE_PUBLISHABLE_KEY:'sb_publishable_example',SUPABASE_SECRET_KEY:'sb_secret_example',HOST_PASSWORD:'host-password'};
  assert.deepEqual(getPublicConfig(env),{url:'https://project.supabase.co',key:'sb_publishable_example'});
  assert.deepEqual(getServerConfig(env),{url:'https://project.supabase.co',key:'sb_secret_example',password:'host-password'});
  assert.equal(getPublicConfig({NEXT_PUBLIC_SUPABASE_ANON_KEY:'legacy-public'}).key,'legacy-public');
  assert.equal(getPublicConfig({VITE_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_vite'}).key,'sb_publishable_vite');
});
test('canonical values have precedence and private keys never become public config',()=>{
  assert.equal(getPublicConfig({VITE_SUPABASE_ANON_KEY:'canonical',NEXT_PUBLIC_SUPABASE_ANON_KEY:'fallback'}).key,'canonical');
  assert.equal(getServerConfig({SUPABASE_SERVICE_ROLE_KEY:'legacy',SUPABASE_SECRET_KEY:'new'}).key,'legacy');
  const jwt='header.'+Buffer.from(JSON.stringify({role:'service_role'})).toString('base64url')+'.signature';
  for(const key of ['sb_secret_private',jwt])assert.equal(getPublicConfig({VITE_SUPABASE_ANON_KEY:key,SUPABASE_SECRET_KEY:key,SUPABASE_SERVICE_ROLE_KEY:key}).key,'');
  assert.equal(getPublicConfig({VITE_SUPABASE_ANON_KEY:'sb_secret_private',SUPABASE_PUBLISHABLE_KEY:'sb_publishable_safe'}).key,'sb_publishable_safe');
  assert.equal(getServerConfig({HOST_PASSWORD:' password with spaces '}).password,' password with spaces ');
});
test('secret API keys go in apikey only; legacy JWTs also use bearer auth',()=>{
  assert.equal(databaseHeaders('sb_secret_test').Authorization,undefined);
  assert.equal(databaseHeaders('sb_secret_test').apikey,'sb_secret_test');
  assert.equal(databaseHeaders('legacy-jwt').Authorization,'Bearer legacy-jwt');
});
