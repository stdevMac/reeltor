export * from './provider';
export * from './google';
import { googleCalendarProvider } from './google';
import { refreshProviderCatalog, registerCalendarProvider } from './provider';

registerCalendarProvider(googleCalendarProvider);
refreshProviderCatalog();
