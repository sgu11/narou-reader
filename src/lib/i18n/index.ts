import { cookies } from 'next/headers';
import { resolveActiveProfileContext } from '@/modules/identity/application/profiles';
import type { Locale, TranslationKey } from './dictionaries';

export type { Locale, TranslationKey };
export { dictionaries, t } from './dictionaries';

const COOKIE_NAME = 'locale';
const DEFAULT_LOCALE: Locale = 'ko';

export async function getLocale(): Promise<Locale> {
  const activeProfile = await resolveActiveProfileContext();
  if (activeProfile) {
    return activeProfile.preferredUiLocale;
  }

  const store = await cookies();
  const value = store.get(COOKIE_NAME)?.value;
  if (value === 'en' || value === 'ko') return value;
  return DEFAULT_LOCALE;
}
