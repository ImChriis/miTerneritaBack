// Los helpers de subida importan sharp y crean carpetas al cargarse.
jest.mock('../common/uploads/upload-cleanup', () => ({
  discardUploadedFiles: jest.fn(),
  removeImageIfUnused: jest.fn(),
}));
jest.mock('../common/uploads/webp-upload', () => ({ UPLOADS_DIR: 'uploads' }));

import { plainToInstance } from 'class-transformer';
import { Repository } from 'typeorm';
import { EventsService } from './events.service';
import { Event } from './entities/event.entity';
import { EventPhoto } from './entities/event-photo.entity';
import { CreateEventDto } from './dto/create-event.dto';
import { UpdateEventDto } from './dto/update-event.dto';

const URL_TICKETERA = 'https://tickets.example.com/evento/7';

/** Lo que llega del ValidationPipe: multipart, todo texto. */
const alta = (extra: Record<string, string> = {}) =>
  plainToInstance(CreateEventDto, {
    name: 'Fiesta Blanca',
    date: '2026-12-31',
    time: '22:00',
    capacity: '300',
    status: '1',
    consumo: '0',
    flyer: 'flyer.webp',
    image1: 'uno.webp',
    image3: 'tres.webp',
    ...extra,
  });

const cambio = (plano: Record<string, unknown>) =>
  plainToInstance(UpdateEventDto, plano);

function crearServicio(existente?: Partial<Event>) {
  const repo = {
    create: (dto: Partial<Event>) => ({ ...dto }),
    save: jest.fn((e: Partial<Event>) => Promise.resolve({ ...e })),
    findOne: jest.fn(() =>
      Promise.resolve(existente ? { ...existente } : null),
    ),
    manager: {},
  };
  const service = new EventsService(
    repo as unknown as Repository<Event>,
    {} as Repository<EventPhoto>,
  );
  return { service, repo };
}

const EXTERNO: Partial<Event> = {
  idEvents: 7,
  name: 'Fiesta Blanca',
  consumo: 1,
  ticketeraUrl: URL_TICKETERA,
  flyer: 'flyer.webp',
  image1: 'uno.webp',
  image2: null,
  image3: 'tres.webp',
};

describe('EventsService: ticketeraUrl fuerza el consumo', () => {
  it('create with a ticketera URL saves consumo = 1 even if the form sent 0', async () => {
    const { service, repo } = crearServicio();
    const e = await service.create(alta({ ticketeraUrl: URL_TICKETERA }));
    expect(e).toMatchObject({ consumo: 1, ticketeraUrl: URL_TICKETERA });
    expect(repo.save).toHaveBeenCalledTimes(1);
  });

  it("create without ticketera keeps the form's consumo (0)", async () => {
    const { service } = crearServicio();
    const e = await service.create(alta({ ticketeraUrl: '' }));
    expect(e).toMatchObject({ consumo: 0, ticketeraUrl: null });
  });

  it('update adding a ticketera URL turns consumo on', async () => {
    const { service } = crearServicio({
      ...EXTERNO,
      consumo: 0,
      ticketeraUrl: null,
    });
    const e = await service.update(7, cambio({ ticketeraUrl: URL_TICKETERA }));
    expect(e).toMatchObject({ consumo: 1, ticketeraUrl: URL_TICKETERA });
  });

  it('update without ticketeraUrl keeps the URL and does not let consumo go to 0', async () => {
    const { service } = crearServicio(EXTERNO);
    const e = await service.update(7, cambio({ name: 'Otra', consumo: '0' }));
    expect(e).toMatchObject({
      name: 'Otra',
      consumo: 1,
      ticketeraUrl: URL_TICKETERA,
    });
  });

  it.each([
    ["''", ''],
    ["'null'", 'null'],
    ['JSON null', null],
  ])('update with ticketeraUrl %s clears it', async (_caso, valor) => {
    const { service } = crearServicio(EXTERNO);
    const e = await service.update(
      7,
      cambio({ ticketeraUrl: valor, consumo: '0' }),
    );
    expect(e.ticketeraUrl).toBeNull();
    // Vuelve a ser normal: el consumo queda como lo mande el admin.
    expect(e.consumo).toBe(0);
  });
});
