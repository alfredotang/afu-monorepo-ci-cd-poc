import { formatVersion } from '@poc/shared-utils';

console.log(formatVersion('supervisor-portal', process.env.APP_VERSION ?? 'dev'));
