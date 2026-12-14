import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { privatePath } from './local-path.ts';

const path=join(import.meta.dirname,'..','.env');
export function authenticationSettings(){
  let env:Record<string,string|undefined>={};
  if(existsSync(path)){
    try{env=parseEnv(readFileSync(privatePath(path),'utf8'));}
    catch{throw new Error('Не удалось безопасно прочитать локальный .env');}
  }
  return {
    browser:process.env.FSRA_BROWSER||env.FAMILYSEARCH_BROWSER,
    headless:env.FAMILYSEARCH_HEADLESS==='true',
    keepOpen:env.FAMILYSEARCH_KEEP_BROWSER_OPEN!=='false',
    enabled:env.FAMILYSEARCH_AUTO_LOGIN==='true',
    username:env.FAMILYSEARCH_USERNAME??'',
    password:env.FAMILYSEARCH_PASSWORD??'',
  };
}

export function isFamilySearchLogin(value:string){
  const u=new URL(value);
  if(u.protocol!=='https:'||u.username||u.password||u.port) return false;
  if(u.hostname==='ident.familysearch.org') return /^\/(?:[a-z]{2}(?:-[a-z]{2,8})?\/)?(?:identity\/)?login\/?$/i.test(u.pathname);
  return ['www.familysearch.org','familysearch.org'].includes(u.hostname)&&/^\/auth\/familysearch\/login\/?$/i.test(u.pathname);
}
