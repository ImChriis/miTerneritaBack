import { Logger } from '@nestjs/common';
import { MailerService } from '@nestjs-modules/mailer';
import { join } from 'path';
import { HandlebarsAdapter } from './handlebars.adapter';
import { MailService, SendEntryPassOptions } from './mail.service';

// El PNG del QR no es lo que se prueba aqui (y generarlo tarda ~0,5 s).
jest.mock('./qr', () => ({
  generateQrPng: jest.fn().mockResolvedValue(Buffer.from('png')),
  QR_CONTENT_ID: 'codigo-qr',
}));

const URL_TICKETERA = 'https://tickets.example.com/evento/42?ref=web&utm=mail';

const ENTRADA: SendEntryPassOptions = {
  userEmail: 'cliente@example.com',
  userName: 'Ana',
  eventName: 'Fiesta Blanca',
  eventDate: '2026-12-31',
  eventTime: '22:00:00',
  eventRoom: 'Salon Principal',
  token: 'token-opaco',
};

type Correo = {
  subject: string;
  template: string;
  context: Record<string, unknown>;
};

/** Envia con un MailerService falso y devuelve lo que se le paso. */
async function enviar(opciones: SendEntryPassOptions): Promise<Correo> {
  const sendMail = jest.fn().mockResolvedValue(undefined);
  const service = new MailService({ sendMail } as unknown as MailerService);
  await service.sendEntryPass(opciones);
  expect(sendMail).toHaveBeenCalledTimes(1);
  return (sendMail.mock.calls[0] as [Correo])[0];
}

/** Renderiza la plantilla con el mismo adaptador que usa MailModule. */
function renderizar(correo: Correo): string {
  const adapter = new HandlebarsAdapter(join(__dirname, 'templates'));
  const mail = {
    data: {
      template: correo.template,
      context: correo.context,
      html: undefined as string | undefined,
    },
  };
  adapter.compile(mail, (err) => {
    if (err) throw err;
  });
  return mail.data.html ?? '';
}

describe('MailService.sendEntryPass', () => {
  beforeAll(() => Logger.overrideLogger(false));

  describe('subject', () => {
    it('says "Tu consumo" when the event has an external ticketera', async () => {
      const correo = await enviar({ ...ENTRADA, ticketeraUrl: URL_TICKETERA });
      expect(correo.subject).toBe('Tu consumo para Fiesta Blanca');
      expect(correo.template).toBe('entry-pass');
      expect(correo.context.ticketeraUrl).toBe(URL_TICKETERA);
    });

    it.each([
      ['absent', undefined],
      ['null', null],
      ['an empty string', ''],
    ])(
      'says "Tu entrada" when ticketeraUrl is %s',
      async (_caso, ticketeraUrl) => {
        const correo = await enviar({ ...ENTRADA, ticketeraUrl });
        expect(correo.subject).toBe('Tu entrada para Fiesta Blanca');
        expect(correo.context.ticketeraUrl).toBeNull();
      },
    );

    it('falls back to "el evento" without an event name', async () => {
      const correo = await enviar({
        ...ENTRADA,
        eventName: undefined,
        ticketeraUrl: URL_TICKETERA,
      });
      expect(correo.subject).toBe('Tu consumo para el evento');
    });
  });

  describe('entry-pass.hbs', () => {
    it('renders the consumo greeting and paragraph with the ticketera link', async () => {
      const html = renderizar(
        await enviar({ ...ENTRADA, ticketeraUrl: URL_TICKETERA }),
      );
      expect(html).toContain('¡Hola Ana! Tu consumo está listo. Te esperamos.');
      expect(html).not.toContain('Ya tienes tu lugar.');
      expect(html).toContain('Este QR es tu consumo pre-pagado.');
      // Handlebars escapa el & de la query: href valido en HTML.
      const escapada = URL_TICKETERA.replace(/&/g, '&amp;').replace(
        /=/g,
        '&#x3D;',
      );
      expect(html).toContain(`<a href="${escapada}"`);
      expect(html).toContain('te la pedirán en la puerta');
    });

    it('renders the normal entrada text without the consumo paragraph', async () => {
      const html = renderizar(await enviar(ENTRADA));
      expect(html).toContain('¡Hola Ana! Ya tienes tu lugar. Te esperamos.');
      expect(html).not.toContain('Tu consumo está listo.');
      expect(html).not.toContain('consumo pre-pagado');
      expect(html).not.toContain('<a href=');
    });

    it('keeps the event data and the QR in both versions', async () => {
      for (const ticketeraUrl of [URL_TICKETERA, null]) {
        const html = renderizar(await enviar({ ...ENTRADA, ticketeraUrl }));
        expect(html).toContain('Fiesta Blanca');
        expect(html).toContain('31/12/2026');
        expect(html).toContain('10:00 PM');
        expect(html).toContain('Salon Principal');
        expect(html).toContain('src="cid:codigo-qr"');
      }
    });
  });
});
