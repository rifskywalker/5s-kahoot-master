import { defineConfig,loadEnv } from 'vite';
import { getPublicConfig } from './config.mjs';

export default defineConfig(({mode})=>{
  const config=getPublicConfig({...loadEnv(mode,process.cwd(),''),...process.env});
  return {
    define:{
      'import.meta.env.VITE_SUPABASE_URL':JSON.stringify(config.url),
      'import.meta.env.VITE_SUPABASE_ANON_KEY':JSON.stringify(config.key),
    },
  };
});
