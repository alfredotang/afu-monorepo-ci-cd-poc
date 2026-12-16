import { formatVersion } from '@poc/shared-utils';
import { banner, footer } from '@poc/ui-kit';

console.log(banner('user-portal'));
console.log(formatVersion('user-portal', process.env.APP_VERSION ?? 'dev'));
console.log(footer('bye'));
