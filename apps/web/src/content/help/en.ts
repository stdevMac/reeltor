import type { HelpCatalog } from './types';

export const EN_HELP: HelpCatalog = {
  'connect-whatsapp': {
    slug: 'connect-whatsapp',
    surface: 'app.whatsapp',
    title: 'Connect WhatsApp and messaging channels',
    summary: 'Connect Meta WhatsApp Cloud API, an optional Evolution QR sidecar, or a Telegram Bot so buyers can reach your inbox and AI assistant.',
    sections: [
      {
        heading: 'Built-in Web Chat and Telegram Bot',
        body: 'Built-in 2-way Web Chat works on every public listing with zero external accounts. To add Telegram, create a bot with BotFather and save the token under Settings -> Integrations -> Messaging. Incoming chats arrive in the same inbox.',
      },
      {
        heading: 'Meta WhatsApp Cloud API and Evolution QR',
        body: 'For official WhatsApp Business support, configure your Meta Cloud API Phone Number ID, access token, and webhook verify token in Settings -> Integrations -> Messaging. For quick self-hosted QR pairing, you can optionally point the Evolution API sidecar URL and API key in the same tab (unofficial WhatsApp Web bridge; check Meta terms before using on a primary number).',
      },
      {
        heading: 'What the AI will and will not do',
        body: 'When an LLM provider is configured, the AI replies only to incoming conversations on your connected channels. It never writes from your personal number and never cold-messages strangers. If no LLM is configured, messages still land in the inbox for you to answer directly, and you can take over any conversation at any moment.',
      },
    ],
    related: ['pause-ai-in-one-conversation', 'how-the-ai-escalates'],
  },
  'import-a-listing': {
    slug: 'import-a-listing',
    surface: 'app.listings.import',
    title: 'Import a listing from a portal',
    summary: 'Paste a listing URL or raw listing text and we pull the title, address, price, photos and description.',
    sections: [
      {
        heading: 'Supported portals and paste text',
        body: 'Paste the public URL of a listing from a supported portal, or paste raw listing copy directly in the Paste listing text tab. If a portal is not supported or blocks automated fetching, the import stops with a clear message and you can still paste text or add the listing by hand.',
      },
      {
        heading: 'What gets imported',
        body: 'Title, address, operation and property type, price and currency, area, rooms, the description and the photos. Nothing is published automatically. The listing lands as a draft so you can correct anything the portal had wrong before buyers or the AI ever see it.',
      },
      {
        heading: 'If the photos are missing',
        body: 'Some portals serve their photos behind a bot challenge. When that happens the listing still imports with all of its text and you upload photos yourself. An import with no photos is not a failed import.',
      },
    ],
    related: ['how-the-ai-escalates'],
  },
  'how-the-ai-escalates': {
    slug: 'how-the-ai-escalates',
    surface: 'app.settings.escalation',
    title: 'How the AI decides to escalate',
    summary: 'It hands the conversation to you whenever answering would mean guessing.',
    sections: [
      {
        heading: 'The triggers',
        body: 'The AI escalates when the buyer asks something your listings do not answer, when it is not confident enough in the answer it would give, when the buyer asks for a human, and when the conversation turns into a negotiation or a legal or payment question. Outside your working hours, handoffs that are not urgent wait until your next working hour.',
      },
      {
        heading: 'Where it reaches you',
        body: 'Escalations go to your personal WhatsApp when that number is different from the work number. If they are the same, or WhatsApp\'s 24-hour window is closed, we email you instead. The buyer still gets a holding reply.',
      },
      {
        heading: 'Tuning it',
        body: 'Add the answers you keep getting escalated for to your knowledge entries in Settings, and keep the listing fields filled in. Most repeat escalations are one missing fact rather than a judgement problem.',
      },
    ],
    related: ['pause-ai-in-one-conversation', 'connect-whatsapp'],
  },
  'pause-ai-in-one-conversation': {
    slug: 'pause-ai-in-one-conversation',
    surface: 'app.inbox.conversation',
    title: 'Turn the AI off for one conversation',
    summary: 'Pause or take over a single conversation without changing anything for the rest.',
    sections: [
      {
        heading: 'Pause and take over',
        body: 'Open the conversation in the inbox. Pause stops the AI from replying and leaves everything else as it was. Take over does the same and marks the conversation as yours, which is what you want when you are the one writing. Both are reversible: Resume or Hand back puts the AI back in.',
      },
      {
        heading: 'What it does not affect',
        body: 'Pausing one conversation changes nothing for any other buyer. If you want the AI off everywhere at once, use the pause button in the inbox header instead.',
      },
      {
        heading: 'Opt-outs are different',
        body: 'If a buyer asks not to be contacted, the conversation moves to opted out and the AI never replies there again whatever the mode says. That state is deliberate and cannot be undone from the app.',
      },
    ],
    related: ['how-the-ai-escalates'],
  },
};
