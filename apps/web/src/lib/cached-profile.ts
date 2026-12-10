import { cache } from 'react';
import { getAgentProfileByUserId } from '@reeltor/listings';

export const getAgentProfileCached = cache(getAgentProfileByUserId);
