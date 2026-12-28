import type { HelpCatalog } from './types';

export const PT_BR_HELP: HelpCatalog = {
  'connect-whatsapp': {
    slug: 'connect-whatsapp',
    surface: 'app.whatsapp',
    title: 'Conecte o WhatsApp e canais de mensagens',
    summary: 'Configure a Meta WhatsApp Cloud API, o sidecar opcional do Evolution QR ou um Bot do Telegram para atender compradores na caixa de entrada.',
    sections: [
      {
        heading: 'Chat Web integrado e Bot do Telegram',
        body: 'O Chat Web bidirecional funciona em todos os imóveis publicados sem contas externas. Para adicionar o Telegram, crie um bot no BotFather e salve o token em Configurações -> Integrações -> Mensagens. As conversas chegam na mesma caixa de entrada.',
      },
      {
        heading: 'Meta WhatsApp Cloud API e Evolution QR',
        body: 'Para usar o WhatsApp Business oficial, configure o Phone Number ID, o token de acesso e o token de verificação de webhook da Meta Cloud API em Configurações -> Integrações -> Mensagens. Para pareamento por QR na sua infraestrutura, você pode apontar a URL e a chave do sidecar da Evolution API na mesma aba (ponte não oficial do WhatsApp Web; confira os termos da Meta antes de usar no número principal).',
      },
      {
        heading: 'O que a IA faz e o que não faz',
        body: 'Quando um provedor de LLM está configurado, a IA responde apenas nas conversas recebidas pelos seus canais conectados. Ela nunca escreve do seu número pessoal nem faz contato frio com desconhecidos. Sem LLM configurado, as mensagens continuam chegando na caixa de entrada para resposta manual, e você pode assumir qualquer conversa a qualquer momento.',
      },
    ],
    related: ['pause-ai-in-one-conversation', 'how-the-ai-escalates'],
  },
  'import-a-listing': {
    slug: 'import-a-listing',
    surface: 'app.listings.import',
    title: 'Importe um imóvel de um portal',
    summary: 'Cole o link do anúncio ou o texto bruto e trazemos título, endereço, preço, fotos e descrição.',
    sections: [
      {
        heading: 'Portais suportados e colar texto',
        body: 'Cole a URL pública de um anúncio de um portal suportado ou cole o texto do anúncio na aba Colar texto do anúncio. Se o portal não for suportado ou bloquear a leitura automática, a importação para com uma mensagem clara e você ainda pode colar o texto ou cadastrar manualmente.',
      },
      {
        heading: 'O que é importado',
        body: 'Título, endereço, tipo de operação e de imóvel, preço e moeda, área, quartos, a descrição e as fotos. Nada é publicado sozinho. O imóvel entra como rascunho para você corrigir o que o portal trouxe errado antes que compradores ou a IA vejam.',
      },
      {
        heading: 'Se as fotos não vierem',
        body: 'Alguns portais servem as fotos atrás de uma verificação anti robô. Quando isso acontece o imóvel é importado mesmo assim com todo o texto e você envia as fotos. Uma importação sem fotos não é uma importação falha.',
      },
    ],
    related: ['how-the-ai-escalates'],
  },
  'how-the-ai-escalates': {
    slug: 'how-the-ai-escalates',
    surface: 'app.settings.escalation',
    title: 'Como a IA decide encaminhar para você',
    summary: 'Ela passa a conversa sempre que responder significaria adivinhar.',
    sections: [
      {
        heading: 'Os gatilhos',
        body: 'A IA encaminha quando o comprador pergunta algo que seus imóveis não respondem, quando não tem confiança suficiente na resposta que daria, quando o comprador pede para falar com uma pessoa, e quando a conversa vira negociação ou dúvida jurídica ou de pagamento. Fora do seu horário, os encaminhamentos que não são urgentes esperam até você voltar a atender.',
      },
      {
        heading: 'Por onde chega até você',
        body: 'Os encaminhamentos vão para o seu WhatsApp pessoal quando esse número é diferente do comercial. Se forem o mesmo, ou se a janela de 24 horas do WhatsApp estiver fechada, enviamos um email. O comprador ainda recebe uma resposta de espera.',
      },
      {
        heading: 'Como ajustar',
        body: 'Acrescente às suas entradas de conhecimento em Configurações as respostas pelas quais você é encaminhado com frequência, e mantenha os campos de cada imóvel preenchidos. A maioria dos encaminhamentos repetidos é um dado que falta, não um problema de critério.',
      },
    ],
    related: ['pause-ai-in-one-conversation', 'connect-whatsapp'],
  },
  'pause-ai-in-one-conversation': {
    slug: 'pause-ai-in-one-conversation',
    surface: 'app.inbox.conversation',
    title: 'Desligue a IA em uma conversa só',
    summary: 'Pause ou assuma uma conversa específica sem mudar nada nas outras.',
    sections: [
      {
        heading: 'Pausar e assumir',
        body: 'Abra a conversa na caixa de entrada. Pausar interrompe as respostas da IA e deixa o resto como estava. Assumir faz o mesmo e ainda marca a conversa como sua, que é o que você quer quando é você quem escreve. As duas são reversíveis: Retomar ou Devolver coloca a IA de volta.',
      },
      {
        heading: 'O que não é afetado',
        body: 'Pausar uma conversa não muda nada para os outros compradores. Se você quer a IA desligada em todas de uma vez, use o botão de pausa no cabeçalho da caixa de entrada.',
      },
      {
        heading: 'Descadastro é outra coisa',
        body: 'Se um comprador pede para não ser contatado, a conversa passa para descadastrado e a IA nunca mais responde ali, independentemente do modo. Esse estado é deliberado e não pode ser desfeito pelo app.',
      },
    ],
    related: ['how-the-ai-escalates'],
  },
};
