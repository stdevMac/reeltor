/**
 * Simulated progress for the synchronous generate action (F1). Steps advance
 * on cumulative elapsed-time thresholds and hold at the last step until the
 * server action resolves. The final duration is never consumed (hold step).
 */
export function progressStepIndex(
  elapsedSeconds: number,
  stepDurationsSeconds: number[],
): number {
  if (stepDurationsSeconds.length === 0) return 0;
  let cumulative = 0;
  for (let index = 0; index < stepDurationsSeconds.length - 1; index += 1) {
    cumulative += stepDurationsSeconds[index]!;
    if (elapsedSeconds < cumulative) return index;
  }
  return stepDurationsSeconds.length - 1;
}
