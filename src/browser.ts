import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { data, routeUrl } from './store.ts';
import { privatePath } from './local-path.ts';
import { authenticationSettings } from './auth.ts';

export function browserProfile(channel = authenticationSettings().browser || 'msedge') {
  if(channel!=='chrome'&&channel!=='msedge') throw new Error('FSRA_BROWSER должен быть chrome или msedge');
  return {channel, label:channel==='chrome'?'Google Chrome':'Microsoft Edge',
    profile:privatePath(join(data,channel==='chrome'?'chrome-profile':'edge-profile'))};
}

export async function browser(section = 'records', usePlaywright = false) {
  return openEdge(routeUrl(section),usePlaywright);
}
export async function openEdge(url:string, usePlaywright=false) {
  const target=new URL(url);
  if(target.protocol!=='https:'||!['www.familysearch.org','familysearch.org'].includes(target.hostname)||
    target.username||target.password||target.port||[...target.searchParams.keys()].some(key=>/token|password|session|secret|^code$/i.test(key))) {
    throw new Error('Укажите штатную HTTPS-ссылку FamilySearch');
  }
  const profile = privatePath(join(data, usePlaywright ? 'playwright-profile' : 'edge-profile'));
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  if (usePlaywright) {
    const moduleName = 'playwright';
    const { chromium } = await import(moduleName).catch(() => {
      throw new Error('Установите Playwright по инструкции README или запустите без --playwright');
    });
    const context = await chromium.launchPersistentContext(profile, { channel: 'msedge', chromiumSandbox: true, headless: false, args: [url] });
    console.error('Продолжите работу в Edge. После завершения закройте окно браузера.');
    await new Promise(resolve => context.once('close', resolve));
    return;
  }
  const executable = [
    process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA,
  ].filter(Boolean).map(path => join(path!, 'Microsoft', 'Edge', 'Application', 'msedge.exe')).find(existsSync);
  if (!executable) throw new Error('Microsoft Edge не найден. Откройте раздел вручную: ' + url);
  const child = spawn(executable, ['--user-data-dir=' + profile, '--no-first-run', url], {
    detached: true, stdio: 'ignore',
  });
  await new Promise<void>((resolve, reject) => {
    child.once('spawn', resolve);
    child.once('error', reject);
  });
  child.unref();
}
