export interface DemoAgentCopy {
  bio: string;
  specialty: string;
  businessHours: string;
}

export function buildDemoAgentCopy(t: (key: string) => string): DemoAgentCopy {
  return {
    bio: t('profileBio'),
    specialty: t('profileSpecialty'),
    businessHours: t('businessHours'),
  };
}
