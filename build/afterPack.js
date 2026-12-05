'use strict';
// Ad-hoc sign the macOS app (no Apple Developer account). Without any signature,
// Apple Silicon Macs report a downloaded app as "damaged"; with an ad-hoc one,
// people can open it via System Settings > Privacy & Security > Open Anyway.
const { execFileSync } = require('child_process');
const path = require('path');

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return;
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
};
