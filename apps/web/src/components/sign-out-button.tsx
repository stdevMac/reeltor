import { signOut } from '@/auth';
import { getTranslations } from 'next-intl/server';

export async function SignOutButton({ locale, menuItem = false }: { locale: string; menuItem?: boolean }) {
  const t = await getTranslations({ locale, namespace: 'common' });
  return (
    <form
      action={async () => {
        'use server';
        await signOut({ redirectTo: `/${locale}` });
      }}
    >
      <button
        type="submit"
        role={menuItem ? 'menuitem' : undefined}
        data-testid="sign-out"
        className="text-sm text-neutral-400 transition hover:text-neutral-100"
      >
        {t('signOut')}
      </button>
    </form>
  );
}
