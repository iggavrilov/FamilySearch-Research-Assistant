import { existsSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';

export function privatePath(path: string) {
  const absolute = resolve(path);
  const directCloud = /(?:^|[\\/])OneDrive(?: - [^\\/]+)?(?:[\\/]|$)/i;
  let existing = absolute;
  while (!existsSync(existing) && existing !== dirname(existing)) existing = dirname(existing);
  const resolved = resolve(realpathSync(existing), relative(existing, absolute));
  const inCloud = [process.env.OneDrive, process.env.OneDriveCommercial, process.env.OneDriveConsumer]
    .filter((root): root is string => !!root).some(root => {
      const canonical = existsSync(root) ? realpathSync(root) : resolve(root);
      const rel = relative(canonical, resolved);
      return rel === '' || (!isAbsolute(rel) && rel !== '..' && !/^\.\.[\\/]/.test(rel));
    });
  if (directCloud.test(absolute) || directCloud.test(resolved) || inCloud) {
    throw new Error('Выберите локальный путь вне OneDrive для частных данных');
  }
  return resolved;
}
