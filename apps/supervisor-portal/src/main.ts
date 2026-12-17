import { formatVersion } from '@poc/shared-utils';

console.log(formatVersion('supervisor-portal', process.env.APP_VERSION ?? 'dev'));
console.log(`supervisor started at ${new Date().toLocaleString("en-US", { timeZone: "Asia/Taipei", hour12: false })}`);
