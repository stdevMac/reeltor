'use client';

import { createContext, useContext, type ReactNode } from 'react';
import type { InstanceConfig } from '@/lib/instance-config';

export const DEFAULT_PUBLIC_INSTANCE_CONFIG: InstanceConfig = {
  productName: 'Realtor',
  companyName: null,
  legalEntity: null,
  logoUrl: null,
  brandColor: null,
  supportEmail: null,
  securityEmail: null,
  legalTermsUrl: null,
  legalPrivacyUrl: null,
  primaryAgent: null,
  appUrl: 'http://localhost:3000',
  registrationMode: 'invite',
  needsSetup: false,
  authProviders: {
    credentials: true,
    google: false,
    email: false,
  },
  captcha: {
    provider: 'none',
  },
  capabilities: {
    ai: false,
    videoEngine: 'slideshow',
    tts: 'none',
    messaging: {
      web: true,
      telegram: false,
      whatsapp: 'disabled',
    },
  },
};

const InstanceContext = createContext<InstanceConfig>(DEFAULT_PUBLIC_INSTANCE_CONFIG);

export function InstanceProvider({
  config,
  children,
}: {
  config: InstanceConfig;
  children: ReactNode;
}) {
  return (
    <InstanceContext.Provider value={config}>
      {children}
    </InstanceContext.Provider>
  );
}

export function useInstanceConfig(): InstanceConfig {
  return useContext(InstanceContext);
}
