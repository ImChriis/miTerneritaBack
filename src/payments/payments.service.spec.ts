// exceljs no esta instalado en local (solo lo usa exportar/conciliar) y el
// comprobante arrastra sharp y crea carpetas al importarse: fuera del test.
jest.mock('exceljs', () => ({}), { virtual: true });
jest.mock('../common/uploads/comprobante-upload', () => ({
  comprobantePath: jest.fn(),
  MIME_POR_EXTENSION: {},
}));
jest.mock('../mail/qr', () => ({
  generateQrPng: jest.fn().mockResolvedValue(Buffer.from('png')),
  QR_CONTENT_ID: 'codigo-qr',
}));

import {
  BadRequestException,
  ConflictException,
  HttpException,
  Logger,
} from '@nestjs/common';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { PaymentsService } from './payments.service';
import { CreatePaymentDto } from './dto/create-payment.dto';
import { Payment } from './entities/payment.entity';
import { Reserva } from './entities/reserva.entity';
import { DocumentSequence } from './entities/document-sequence.entity';
import { PaymentStatus } from './enums/payment-status.enum';
import { Event } from '../events/entities/event.entity';
import { User } from '../users/entities/user.entity';
import { Ticket } from '../tickets/entities/ticket.entity';
import { Food } from '../food/entities/food.entity';
import { Drink } from '../drinks/entities/drink.entity';
import { Asiento } from '../salon/entities/asiento.entity';
import { Code } from '../code/entities/code.entity';
import { Configuration } from '../configuration/entities/configuration.entity';
import { PaymentDetails } from '../payment-details/entities/paymentDetail.entity';
import { ConsumeDetails } from '../consumeDetails/entities/consumeDetail.entity';
import { PaymentDetailsService } from '../payment-details/payment-details.service';
import { ConsumeDetailsService } from '../consumeDetails/consumeDetails.service';
import { SalonService } from '../salon/salon.service';
import { CodeService } from '../code/code.service';
import { MailService } from '../mail/mail.service';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-request';

/**
 * Compra en un evento con ticketera externa (solo consumo) y, para comparar,
 * en un evento normal. La transaccion corre sobre un EntityManager simulado;
 * PaymentDetailsService y ConsumeDetailsService son los reales.
 */

type Fila = Record<string, any>;

const URL_TICKETERA = 'https://tickets.example.com/evento/7';
const CLIENTE: AuthenticatedUser = { userId: 3, role: 'user' };
const ADMIN: AuthenticatedUser = { userId: 1, role: 'admin' };

interface Bd {
  event: Fila;
  tickets: Fila[];
  foods: Fila[];
  drinks: Fila[];
  /** Entradas que ya ocupan aforo (assertCapacity). */
  vendidas: number;
  /** Entradas del propio cliente en el evento (assertTopeCliente). */
  suyas: number;
  // Lo que la compra escribio:
  ticketsCreados: Fila[];
  pagos: Fila[];
  lineas: Fila[];
  consumos: Fila[];
  totales: Fila[];
  reservas: Fila[];
}

function crearBd(ticketeraUrl: string | null): Bd {
  return {
    event: {
      idEvents: 7,
      name: 'Fiesta Blanca',
      date: '2026-12-31',
      time: '22:00:00',
      capacity: 300,
      status: 1,
      consumo: 1,
      cierreVenta: null,
      ticketeraUrl,
    },
    tickets: [
      {
        idTicket: 10,
        name: 'General',
        price: '20.00',
        status: 1,
        activo: 1,
        idEvents: 7,
      },
    ],
    foods: [
      {
        idFood: 1,
        description: 'Tequenos',
        price: '12.00',
        status: 1,
        activo: 1,
      },
      { idFood: 3, description: 'Combo', price: '13.33', status: 1, activo: 1 },
    ],
    drinks: [
      {
        idDrinks: 2,
        description: 'Cerveza',
        price: '3.50',
        status: 1,
        activo: 1,
        personas: 0,
      },
    ],
    vendidas: 0,
    suyas: 0,
    ticketsCreados: [],
    pagos: [],
    lineas: [],
    consumos: [],
    totales: [],
    reservas: [],
  };
}

/** QueryBuilder encadenable; getRawOne responde todos los alias que se piden. */
function queryBuilder(raw: () => Fila) {
  const qb: Fila = {};
  for (const m of ['innerJoin', 'select', 'where', 'andWhere'])
    qb[m] = () => qb;
  qb.getRawOne = () => Promise.resolve(raw());
  return qb;
}

const enIds = (operador: Fila | number) =>
  typeof operador === 'number' ? [operador] : (operador.value as number[]);

function crearManager(bd: Bd) {
  const centavos = (filas: Fila[], campo: string) =>
    filas.reduce((s, f) => s + Math.round(Number(f[campo]) * 100), 0) / 100;
  const ticketRepo = {
    findBy: jest.fn(({ idTicket }: Fila) =>
      Promise.resolve(
        bd.tickets.filter((t) => enIds(idTicket).includes(t.idTicket)),
      ),
    ),
    findOne: jest.fn(({ where }: Fila) =>
      Promise.resolve(
        bd.tickets
          .filter((t) => Object.entries(where).every(([k, v]) => t[k] === v))
          .sort((a, b) => a.idTicket - b.idTicket)[0] ?? null,
      ),
    ),
    create: (fila: Fila) => ({ ...fila }),
    save: jest.fn((fila: Fila) => {
      const guardado = {
        ...fila,
        idTicket: 500 + bd.ticketsCreados.length,
        activo: 1,
      };
      bd.ticketsCreados.push(guardado);
      bd.tickets.push(guardado);
      return Promise.resolve(guardado);
    }),
  };
  const repos = new Map<unknown, Fila>([
    [
      User,
      {
        findOne: ({ where }: Fila) =>
          Promise.resolve({ id: where.id, name: 'Ana' }),
      },
    ],
    [
      Event,
      {
        findOne: ({ where }: Fila) =>
          Promise.resolve(
            where.idEvents === bd.event.idEvents ? bd.event : null,
          ),
        findOneOrFail: () => Promise.resolve(bd.event),
      },
    ],
    [
      Payment,
      {
        exists: () => Promise.resolve(false),
        findOne: ({ where }: Fila) =>
          Promise.resolve(
            where.idPayment
              ? { idPayment: where.idPayment, status: PaymentStatus.Rechazado }
              : null,
          ),
        create: (fila: Fila) => ({ ...fila }),
        save: (fila: Fila) => {
          const pago = { ...fila, idPayment: 1000 + bd.pagos.length };
          bd.pagos.push(pago);
          return Promise.resolve(pago);
        },
        update: (id: number, cambios: Fila) => {
          bd.totales.push({ id, ...cambios });
          return Promise.resolve({ affected: 1 });
        },
      },
    ],
    [Ticket, ticketRepo],
    [
      Food,
      {
        findBy: ({ idFood }: Fila) =>
          Promise.resolve(
            bd.foods.filter((f) => enIds(idFood).includes(f.idFood)),
          ),
      },
    ],
    [
      Drink,
      {
        findBy: ({ idDrinks }: Fila) =>
          Promise.resolve(
            bd.drinks.filter((d) => enIds(idDrinks).includes(d.idDrinks)),
          ),
      },
    ],
    [
      PaymentDetails,
      {
        createQueryBuilder: () =>
          queryBuilder(() => ({
            vendidas: bd.vendidas,
            suyas: bd.suyas,
            suma: String(centavos(bd.lineas, 'total')),
          })),
        create: (fila: Fila) => ({ ...fila }),
        save: (filas: Fila[]) => {
          bd.lineas.push(...filas);
          return Promise.resolve(filas);
        },
      },
    ],
    [
      ConsumeDetails,
      {
        createQueryBuilder: () =>
          queryBuilder(() => ({
            suma: String(centavos(bd.consumos, 'totalConsume')),
          })),
        create: (fila: Fila) => ({ ...fila }),
        save: (filas: Fila[]) => {
          bd.consumos.push(...filas);
          return Promise.resolve(filas);
        },
      },
    ],
    [
      Reserva,
      {
        sum: () => Promise.resolve(0),
        delete: () => Promise.resolve({ affected: 0 }),
        create: (fila: Fila) => ({ ...fila }),
        save: (fila: Fila) => {
          bd.reservas.push(fila);
          return Promise.resolve(fila);
        },
      },
    ],
    [
      Asiento,
      {
        count: () => Promise.resolve(0),
        delete: () => Promise.resolve({ affected: 0 }),
        find: () => Promise.resolve([]),
      },
    ],
    [
      DocumentSequence,
      {
        increment: () => Promise.resolve({ affected: 1 }),
        findOneByOrFail: () =>
          Promise.resolve({ name: 'payment', lastValue: '41' }),
      },
    ],
    [
      Configuration,
      { find: () => Promise.resolve([{ idConfiguration: 1, BCV: 50 }]) },
    ],
    [Code, { findOne: () => Promise.resolve({ idCode: 1, QR: 'qr-consumo' }) }],
  ]);
  const manager = {
    getRepository: (entidad: unknown) => {
      const repo = repos.get(entidad);
      if (!repo) throw new Error(`Repositorio no simulado: ${String(entidad)}`);
      return repo;
    },
  } as unknown as EntityManager;
  return { manager, ticketRepo };
}

function crearServicio(bd: Bd, pagoGuardado: Fila = { idPayment: 1000 }) {
  const { manager, ticketRepo } = crearManager(bd);
  const dataSource = {
    manager,
    getRepository: (e: unknown) => manager.getRepository(e as never),
    transaction: jest.fn((...args: unknown[]) =>
      (args[args.length - 1] as (m: EntityManager) => Promise<unknown>)(
        manager,
      ),
    ),
  } as unknown as DataSource;
  const salon = {
    asignarLibres: jest.fn().mockResolvedValue(['1A']),
    validarCompra: jest.fn().mockResolvedValue(undefined),
    marcarVendidos: jest.fn().mockResolvedValue(undefined),
    apartar: jest.fn().mockResolvedValue(undefined),
    liberar: jest.fn().mockResolvedValue(undefined),
  };
  const code = { issueForPayment: jest.fn().mockResolvedValue({}) };
  const paymentsRepository = {
    findOne: jest.fn().mockResolvedValue(pagoGuardado),
  };
  const nulo = {} as never;
  const service = new PaymentsService(
    paymentsRepository as unknown as Repository<Payment>,
    code as unknown as CodeService,
    { sendPaymentRejected: jest.fn() } as unknown as MailService,
    new PaymentDetailsService(
      nulo,
      nulo,
      nulo,
      nulo,
      nulo,
      nulo,
      nulo,
      nulo,
      nulo,
    ),
    new ConsumeDetailsService(nulo, nulo, nulo),
    dataSource,
    salon as unknown as SalonService,
  );
  return { service, salon, code, ticketRepo, dataSource, paymentsRepository };
}

/** 2 Tequenos (24,00) + 6 Cervezas (21,00) = REF 45,00. */
const CONSUMO_45 = [
  { idFood: 1, cantidad: 2 },
  { idDrinks: 2, cantidad: 6 },
];

const compra = (extra: Partial<Record<keyof CreatePaymentDto, unknown>>) =>
  ({
    idEvents: 7,
    banco: 'Banesco',
    referencia: '123456',
    fechaTransferencia: '2026-12-05',
    ...extra,
  }) as unknown as CreatePaymentDto;

async function errorDe(promesa: Promise<unknown>): Promise<HttpException> {
  try {
    await promesa;
  } catch (e) {
    expect(e).toBeInstanceOf(HttpException);
    return e as HttpException;
  }
  throw new Error('Se esperaba un error');
}

beforeAll(() => Logger.overrideLogger(false));

describe('PaymentsService.create: evento con ticketera externa', () => {
  let bd: Bd;
  let t: ReturnType<typeof crearServicio>;

  beforeEach(() => {
    bd = crearBd(URL_TICKETERA);
    t = crearServicio(bd);
  });

  it('creates one free "Consumo" line with cantidad = personas plus the consumo lines', async () => {
    await t.service.create(
      compra({ personas: 4, consumos: CONSUMO_45 }),
      CLIENTE,
    );

    expect(bd.ticketsCreados).toEqual([
      expect.objectContaining({
        name: 'Consumo',
        price: 0,
        status: 0,
        idEvents: 7,
      }),
    ]);
    const consumoTicket = bd.ticketsCreados[0].idTicket as number;
    expect(bd.lineas).toHaveLength(1);
    expect(bd.lineas[0]).toMatchObject({
      idTicket: consumoTicket,
      ticketNum: 4,
      precio: 0,
      total: 0,
      checked: false,
      isDeleted: false,
    });
    expect(
      bd.consumos.map((c) => [c.foodAmount, c.drinksAmount, c.totalConsume]),
    ).toEqual([
      [2, 0, 24],
      [0, 6, 21],
    ]);
    // El pago nace Pendiente y su total es solo el consumo.
    expect(bd.pagos).toHaveLength(1);
    expect(bd.pagos[0]).toMatchObject({
      status: PaymentStatus.Pendiente,
      noDocumento: expect.any(String),
    });
    expect(bd.totales.at(-1)).toMatchObject({
      totalGeneral: 45,
      subtotalGeneral: 45,
    });
  });

  it('reuses the event\'s existing active "Consumo" ticket', async () => {
    bd.tickets.push({
      idTicket: 55,
      name: 'Consumo',
      price: '0.00',
      status: 0,
      activo: 1,
      idEvents: 7,
    });

    await t.service.create(
      compra({ personas: 2, consumos: CONSUMO_45 }),
      CLIENTE,
    );

    expect(bd.ticketsCreados).toEqual([]);
    expect(bd.lineas).toEqual([
      expect.objectContaining({ idTicket: 55, ticketNum: 2 }),
    ]);
  });

  it('skips the aforo: capacity 1, already over capacity, 4 personas still passes', async () => {
    bd.event.capacity = 1;
    bd.vendidas = 100;

    await t.service.create(
      compra({ personas: 4, consumos: CONSUMO_45 }),
      CLIENTE,
    );

    expect(bd.pagos).toHaveLength(1);
    expect(bd.lineas[0].ticketNum).toBe(4);
  });

  it('admin without asientos does not get seats assigned', async () => {
    await t.service.create(
      compra({ idUser: 3, personas: 4, consumos: CONSUMO_45 }),
      ADMIN,
    );

    expect(t.salon.asignarLibres).not.toHaveBeenCalled();
    expect(t.salon.validarCompra).toHaveBeenCalledWith(
      expect.anything(),
      7,
      3,
      [],
      [expect.objectContaining({ cantidad: 4, precio: 0 })],
    );
    expect(t.salon.marcarVendidos).toHaveBeenCalledWith(
      expect.anything(),
      7,
      3,
      [],
      1000,
    );
  });

  it('keeps the per-client cap (10): 7 already bought + 4 personas is rejected', async () => {
    bd.suyas = 7;
    const e = await errorDe(
      t.service.create(compra({ personas: 4, consumos: CONSUMO_45 }), CLIENTE),
    );
    expect(e).toBeInstanceOf(ConflictException);
    expect(e.message).toBe(
      'Maximo 10 personas con consumo en este evento (ya tienes 7)',
    );
    expect(bd.pagos).toEqual([]);
  });

  it.each([
    ['items', { items: [{ idTicket: 10, cantidad: 1 }] }],
    ['asientos', { asientos: ['5A'] }],
  ])('rejects %s with a 400 and writes nothing', async (_caso, extra) => {
    const e = await errorDe(
      t.service.create(
        compra({ personas: 4, consumos: CONSUMO_45, ...extra }),
        CLIENTE,
      ),
    );
    expect(e).toBeInstanceOf(BadRequestException);
    expect(e.message).toBe(
      'Las entradas de este evento se venden en la ticketera externa',
    );
    expect(bd.pagos).toEqual([]);
    expect(bd.lineas).toEqual([]);
    expect(bd.ticketsCreados).toEqual([]);
  });

  it('rejects a purchase without personas', async () => {
    const e = await errorDe(
      t.service.create(compra({ consumos: CONSUMO_45 }), CLIENTE),
    );
    expect(e.message).toBe('Indica para cuantas personas es el consumo');
  });

  it('rejects a purchase without products', async () => {
    const e = await errorDe(t.service.create(compra({ personas: 2 }), CLIENTE));
    expect(e.message).toBe('Elige al menos un producto de consumo');
  });

  it('rejects 39,99 of consumo for 4 personas (prices from the DB)', async () => {
    const e = await errorDe(
      t.service.create(
        compra({ personas: 4, consumos: [{ idFood: 3, cantidad: 3 }] }),
        CLIENTE,
      ),
    );
    expect(e).toBeInstanceOf(BadRequestException);
    expect(e.message).toBe(
      'El consumo minimo es REF 40,00 (REF 10,00 por persona)',
    );
    expect(bd.pagos).toEqual([]);
  });
});

describe('PaymentsService.create: evento normal (sin cambios)', () => {
  let bd: Bd;
  let t: ReturnType<typeof crearServicio>;

  beforeEach(() => {
    bd = crearBd(null);
    t = crearServicio(bd);
  });

  it('still enforces the aforo', async () => {
    bd.event.capacity = 10;
    bd.vendidas = 9;
    const e = await errorDe(
      t.service.create(
        compra({ items: [{ idTicket: 10, cantidad: 2 }] }),
        CLIENTE,
      ),
    );
    expect(e).toBeInstanceOf(ConflictException);
    expect(e.message).toBe('Solo quedan 1 entradas para este evento');
  });

  it('ignores personas: only the bought entradas are saved, no Consumo ticket', async () => {
    await t.service.create(
      compra({
        items: [{ idTicket: 10, cantidad: 1 }],
        personas: 4,
        consumos: CONSUMO_45,
      }),
      CLIENTE,
    );

    expect(bd.lineas).toEqual([
      expect.objectContaining({
        idTicket: 10,
        ticketNum: 1,
        precio: 20,
        total: 20,
      }),
    ]);
    expect(t.ticketRepo.findOne).not.toHaveBeenCalled();
    expect(bd.ticketsCreados).toEqual([]);
    expect(bd.totales.at(-1)).toMatchObject({ totalGeneral: 65 });
  });

  it('accepts a consumo below REF 10 per person (no minimum)', async () => {
    await t.service.create(
      compra({
        items: [{ idTicket: 10, cantidad: 4 }],
        consumos: [{ idDrinks: 2, cantidad: 1 }],
      }),
      CLIENTE,
    );
    expect(bd.pagos).toHaveLength(1);
  });

  it('still requires at least one entrada', async () => {
    const e = await errorDe(
      t.service.create(compra({ consumos: CONSUMO_45 }), CLIENTE),
    );
    expect(e.message).toBe('Debes comprar al menos una entrada');
  });

  it('admin without asientos still gets free seats assigned', async () => {
    await t.service.create(
      compra({ idUser: 3, items: [{ idTicket: 10, cantidad: 1 }] }),
      ADMIN,
    );
    expect(t.salon.asignarLibres).toHaveBeenCalledTimes(1);
    expect(t.salon.marcarVendidos).toHaveBeenCalledWith(
      expect.anything(),
      7,
      3,
      ['1A'],
      1000,
    );
  });
});

describe('PaymentsService.reservar', () => {
  it('rejects an external event with 400 "Este evento no vende entradas en la web"', async () => {
    const bd = crearBd(URL_TICKETERA);
    const t = crearServicio(bd);

    const e = await errorDe(t.service.reservar(7, 3, 2));

    expect(e).toBeInstanceOf(BadRequestException);
    expect(e.message).toBe('Este evento no vende entradas en la web');
    expect(bd.reservas).toEqual([]);
    expect(t.salon.apartar).not.toHaveBeenCalled();
  });

  it('still reserves on a normal event', async () => {
    const bd = crearBd(null);
    const t = crearServicio(bd);

    const r = await t.service.reservar(7, 3, 2);

    expect(r.vence).toBeInstanceOf(Date);
    expect(bd.reservas).toEqual([
      expect.objectContaining({ idEvents: 7, idUser: 3, cantidad: 2 }),
    ]);
  });
});

describe('PaymentsService.updateStatus: reactivar un pago rechazado', () => {
  const pagoRechazado = (bd: Bd) => ({
    idPayment: 1000,
    status: PaymentStatus.Rechazado,
    idEvents: bd.event,
    idUser: { id: 3, email: 'ana@example.com', name: 'Ana' },
    paymentDetails: [{ ticketNum: 4, isDeleted: false }],
  });

  it('does not re-check the aforo for an external event', async () => {
    const bd = crearBd(URL_TICKETERA);
    bd.event.capacity = 1;
    bd.vendidas = 100;
    const t = crearServicio(bd, pagoRechazado(bd));

    const r = await t.service.updateStatus(1000, {
      status: PaymentStatus.Aprobado,
    });

    expect(r.status).toBe(PaymentStatus.Aprobado);
    expect(t.code.issueForPayment).toHaveBeenCalledWith(1000);
  });

  it('still re-checks the aforo for a normal event', async () => {
    const bd = crearBd(null);
    bd.event.capacity = 1;
    bd.vendidas = 100;
    const t = crearServicio(bd, pagoRechazado(bd));

    const e = await errorDe(
      t.service.updateStatus(1000, { status: PaymentStatus.Aprobado }),
    );

    expect(e.message).toBe('No quedan entradas para este evento');
    expect(t.code.issueForPayment).not.toHaveBeenCalled();
  });
});

describe('PaymentsService.entradaPublica', () => {
  it('returns the ticketera URL and the Consumo line for a consumo QR', async () => {
    const bd = crearBd(URL_TICKETERA);
    const t = crearServicio(bd, {
      idPayment: 1000,
      noDocumento: '0000042',
      idUser: { name: 'Ana', lastName: 'Perez' },
      idEvents: bd.event,
      paymentDetails: [
        { ticket: { name: 'Consumo' }, ticketNum: 4, isDeleted: false },
        { ticket: { name: 'Consumo' }, ticketNum: 9, isDeleted: true },
      ],
    });

    const r = await t.service.entradaPublica(1000);

    expect(r.evento).toEqual({
      nombre: 'Fiesta Blanca',
      fecha: '2026-12-31',
      hora: '22:00:00',
      salon: null,
      ticketeraUrl: URL_TICKETERA,
    });
    expect(r.entradas).toEqual([{ nombre: 'Consumo', cantidad: 4 }]);
    expect(r.cliente).toBe('Ana P.');
    expect(r.qr).toMatch(/^data:image\/png;base64,/);
  });
});

/**
 * Lo que MySQL responderia a las consultas de cupo y reporte. Emula el WHERE
 * de disponibilidad(): sin los eventos externos, salvo que un parametro `true`
 * lo desactive.
 */
function consultasCupo(eventos: Fila[]) {
  return jest.fn((sql: string, params: unknown[] = []) => {
    if (sql.includes('FROM events e')) {
      const sinExternos =
        sql.includes('e.ticketeraUrl IS NULL') && !params.includes(true);
      return Promise.resolve(
        eventos
          .filter((e) => !sinExternos || e.ticketeraUrl == null)
          .map((e) => ({
            idEvents: e.idEvents,
            capacity: e.capacity,
            vendidas: String(e.vendidas),
            apartadas: '0',
          })),
      );
    }
    if (sql.includes('FROM paymentdetails pd')) {
      return Promise.resolve([
        { nombre: 'Consumo', cantidad: '4', total: '0.00' },
      ]);
    }
    if (sql.includes('FROM consumedetails cd')) {
      return Promise.resolve([
        {
          nombre: 'Tequenos',
          tipo: 'Comida',
          botella: 0,
          cantidad: '4',
          total: '48.00',
        },
      ]);
    }
    return Promise.resolve([
      { status: PaymentStatus.Aprobado, cantidad: '1', total: '48.00' },
    ]);
  });
}

describe('PaymentsService: cupo y reporte con ticketera externa', () => {
  // 7: externo, 4 personas aprobadas + 2 pendientes, "aforo" 1. 8: normal y lleno.
  const eventos = [
    { idEvents: 7, capacity: 1, vendidas: 6, ticketeraUrl: URL_TICKETERA },
    { idEvents: 8, capacity: 5, vendidas: 5, ticketeraUrl: null },
  ];

  function crear() {
    const t = crearServicio(crearBd(URL_TICKETERA));
    const query = consultasCupo(eventos);
    Object.assign(t.dataSource, { query });
    return { ...t, query };
  }

  it('agotados() never marks the external event as SOLD OUT', async () => {
    expect(await crear().service.agotados()).toEqual([8]);
  });

  it('disponibilidad() (staff list) leaves the external event out', async () => {
    const cupos = await crear().service.disponibilidad();
    expect(Object.keys(cupos)).toEqual(['8']);
  });

  it('reporte of an external event reports the consumo personas as vendidas', async () => {
    const { service, query } = crear();

    const r = await service.reporte(7);

    // El front (admin/reportes) lo muestra como "Personas con consumo".
    expect(r.evento.vendidas).toBe(6);
    expect(r.entradas).toEqual([{ nombre: 'Consumo', cantidad: 4, total: 0 }]);
    expect(r.totales).toEqual({ entradas: 0, consumo: 48, general: 48 });
    // La linea "Consumo" no se etiqueta "(incluida con botella)".
    expect(query).toHaveBeenCalledWith(expect.stringContaining('t.name <> ?'), [
      'Consumo',
      7,
      PaymentStatus.Aprobado,
    ]);
  });
});
