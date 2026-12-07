import { plainToInstance } from 'class-transformer';
import { validate, ValidatorOptions } from 'class-validator';
import { CreateEventDto } from './create-event.dto';
import { UpdateEventDto } from './update-event.dto';

// Mismas opciones que el ValidationPipe global de main.ts.
const PIPE: ValidatorOptions = { whitelist: true, forbidNonWhitelisted: true };

/** Un alta valida tal como llega en multipart/form-data: todo texto. */
const ALTA = {
  name: 'Fiesta de fin de ano',
  date: '2026-12-31',
  time: '22:00',
  capacity: '300',
  status: '1',
  consumo: '0',
};

const casos = [
  { nombre: 'CreateEventDto', clase: CreateEventDto, base: ALTA },
  { nombre: 'UpdateEventDto', clase: UpdateEventDto, base: {} },
] as const;

describe.each(casos)('$nombre: ticketeraUrl', ({ clase, base }) => {
  async function parse(extra: Record<string, unknown>) {
    const dto = plainToInstance(clase, { ...base, ...extra });
    const errores = await validate(dto, PIPE);
    return { dto, errores };
  }

  const erroresDe = (errores: Awaited<ReturnType<typeof parse>>['errores']) =>
    errores.filter((e) => e.property === 'ticketeraUrl');

  it('passes the base payload without errors (sanity)', async () => {
    const { errores } = await parse({});
    expect(errores).toEqual([]);
  });

  it.each([
    ['an empty string', ''],
    ['blank spaces', '   '],
    ["the text 'null' (form-data)", 'null'],
    ['JSON null (PUT without files)', null],
  ])('turns %s into null and accepts it', async (_caso, valor) => {
    const { dto, errores } = await parse({ ticketeraUrl: valor });
    expect(errores).toEqual([]);
    expect(dto.ticketeraUrl).toBeNull();
  });

  it('keeps the field absent when it is not sent', async () => {
    const { dto, errores } = await parse({});
    expect(errores).toEqual([]);
    expect(dto.ticketeraUrl).toBeUndefined();
    // Object.assign(event, dto) en EventsService.update no debe tocar la columna.
    expect(Object.prototype.hasOwnProperty.call(dto, 'ticketeraUrl')).toBe(
      false,
    );
  });

  it.each([
    'https://tickets.example.com/evento/123',
    'http://ticketera.example.com',
    'https://www.ticketmundo.com/event/fin-de-ano?ref=miternerita',
  ])('accepts the http(s) URL %s unchanged', async (url) => {
    const { dto, errores } = await parse({ ticketeraUrl: url });
    expect(errores).toEqual([]);
    expect(dto.ticketeraUrl).toBe(url);
  });

  it('trims spaces around the URL', async () => {
    const { dto, errores } = await parse({
      ticketeraUrl: '  https://tickets.example.com/e/1  ',
    });
    expect(errores).toEqual([]);
    expect(dto.ticketeraUrl).toBe('https://tickets.example.com/e/1');
  });

  it.each([
    ['ftp://x', 'ftp://x'],
    ['an ftp URL with a host', 'ftp://files.example.com/evento'],
    ['notaurl', 'notaurl'],
    ['a URL without protocol', 'www.example.com/evento'],
    ['a javascript: URL', 'javascript:alert(1)'],
    ['a number', 12345],
  ])('rejects %s', async (_caso, valor) => {
    const { errores } = await parse({ ticketeraUrl: valor });
    const [error] = erroresDe(errores);
    expect(error?.constraints).toHaveProperty('isUrl');
    expect(error?.constraints?.isUrl).toBe(
      'ticketeraUrl debe ser una URL completa (https://...)',
    );
  });

  it('accepts a URL of exactly 500 characters', async () => {
    const url = `https://example.com/${'a'.repeat(480)}`;
    expect(url).toHaveLength(500);
    const { errores } = await parse({ ticketeraUrl: url });
    expect(errores).toEqual([]);
  });

  it('rejects a URL longer than 500 characters (the column is varchar(500))', async () => {
    const url = `https://example.com/${'a'.repeat(481)}`;
    expect(url).toHaveLength(501);
    const { errores } = await parse({ ticketeraUrl: url });
    const [error] = erroresDe(errores);
    expect(error?.constraints).toHaveProperty('maxLength');
    expect(error?.constraints).not.toHaveProperty('isUrl');
  });
});
