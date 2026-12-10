import { describe, expect, it } from 'vitest';
import { detectSensitiveHousingIntent } from '../src/detect-sensitive-housing-intent';

describe('detectSensitiveHousingIntent', () => {
  it.each([
    'is this building okay with families with kids or only adults?',
    'el edificio acepta familias con chicos o es solo adultos?',
    'o prédio aceita famílias com crianças ou é só para adultos?',
  ])('detects protected-class housing-policy questions: %s', (text) => {
    expect(detectSensitiveHousingIntent(text)).toBe(true);
  });

  it.each([
    'tengo dos chicos, cuántos dormitorios tiene?',
    'tenho duas crianças, quantos quartos tem?',
    'I have two kids, how many bedrooms are there?',
  ])('does not catch ordinary family context plus factual property questions: %s', (text) => {
    expect(detectSensitiveHousingIntent(text)).toBe(false);
  });
});
