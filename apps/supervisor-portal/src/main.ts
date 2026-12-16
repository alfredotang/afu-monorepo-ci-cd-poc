import { formatVersion } from '@poc/shared-utils';

console.log(formatVersion('supervisor-portal', process.env.APP_VERSION ?? 'dev'));
console.log(`started at ${new Date().toLocaleString("en-US", { timeZone: "Asia/Taipei" })}`);
