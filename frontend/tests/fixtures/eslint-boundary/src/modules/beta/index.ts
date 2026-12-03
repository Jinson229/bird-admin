import { alphaModule } from '@/modules/alpha';
import { betaInternal } from './internal';

export const betaModule = {
  name: 'beta',
  alphaName: alphaModule.name,
  token: betaInternal,
};
