import { formatVersion } from '@poc/shared-utils';
import { banner } from '@poc/ui-kit';

console.log(banner('user-portal'));
console.log(formatVersion('user-portal', process.env.APP_VERSION ?? 'dev'));
