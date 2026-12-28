import { describe, expect, it } from 'vitest';
import { asksForMedia, detectPhotoIntent, detectVideoIntent } from '../src/detect-media-intent';
import { asksForMediaFirst, detectViewingIntent } from '../src/detect-viewing-intent';

/** As the conversation policy decides whether to propose the video. */
const proposesVideo = (t: string) =>
  detectVideoIntent(t) && (asksForMediaFirst(t) || !detectViewingIntent(t));

describe('asking for the video', () => {
  it.each([
    'Me gustaría ver el video',
    'Me encantaría ver un video del depto',
    'Vi que hay un video, ¿me lo mandás?',
    'No vi el video',
    "I haven't seen the video",
    "I'd love to see a video",
    'Gostaria de ver o vídeo',
    'Não vi o vídeo',
    'Do you offer virtual tours?',
    'Do you do virtual tours? I live abroad',
    'Can you do a virtual tour?',
    'Can I see the virtual tour?',
    'Video tour?',
    '¿Hacen recorridos virtuales?',
    '¿Podemos hacer un recorrido virtual?',
    'Vocês fazem tour virtual?',
    'Vocês fazem visita virtual?',
  ])('%s', (text) => expect(proposesVideo(text)).toBe(true));

  it.each([
    'Vi el video y me encantó, ¿puedo visitar?',
    'Me gustó el video, quiero visitarlo',
    'I saw the video, can I visit?',
    'Can we schedule a tour on Saturday?',
    'Is the virtual tour recent? Can I visit on Friday?',
  ])('but a visit: %s', (text) => {
    expect(proposesVideo(text)).toBe(false);
    expect(detectViewingIntent(text)).toBe(true);
  });

  it('asks for photos politely', () => {
    expect(detectPhotoIntent('Me gustaría ver más fotos')).toBe(true);
    expect(asksForMedia('Me gustaría ver las fotos y visitar el depto')).toBe(true);
    expect(asksForMedia('Me gustaron las fotos')).toBe(false);
  });
});

describe('saying goodbye', () => {
  it.each([
    "Thanks, I'll take a look",
    "Great, let me take a look and I'll get back to you",
    "I'll check it out, thanks",
    'Will take a look, thanks!',
  ])('no visit: %s', (text) => expect(detectViewingIntent(text)).toBe(false));
  it.each(['Can I take a look on Saturday?', "I'd like to take a look", "I'll come by tomorrow", 'Let me know when I can take a look'])(
    'a visit: %s',
    (text) => expect(detectViewingIntent(text)).toBe(true),
  );
});
