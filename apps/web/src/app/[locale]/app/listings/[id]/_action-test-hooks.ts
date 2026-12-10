type AsyncHook = () => Promise<void>;

let beforeFirstTouchIntent: AsyncHook | null = null;
let beforeDeleteListingIntent: AsyncHook | null = null;

export function __setBeforeFirstTouchIntentForTests(
  hook: AsyncHook | null,
): void {
  beforeFirstTouchIntent = hook;
}

export function __setBeforeDeleteListingIntentForTests(
  hook: AsyncHook | null,
): void {
  beforeDeleteListingIntent = hook;
}

export async function runBeforeFirstTouchIntentForTests(): Promise<void> {
  await beforeFirstTouchIntent?.();
}

export async function runBeforeDeleteListingIntentForTests(): Promise<void> {
  await beforeDeleteListingIntent?.();
}
