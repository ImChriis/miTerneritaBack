import {
  ConflictException,
  ForbiddenException,
  HttpException,
  Logger,
} from '@nestjs/common';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { CodeService } from './code.service';
import { Code } from './entities/code.entity';
import { ScanLog } from './entities/scan-log.entity';
import { ScanLogDetail } from './entities/scan-log-detail.entity';
import { Payment } from '../payments/entities/payment.entity';
import { PaymentStatus } from '../payments/enums/payment-status.enum';
import { PaymentDetails } from '../payment-details/entities/paymentDetail.entity';
import { ConsumeDetails } from '../consumeDetails/entities/consumeDetail.entity';
import { Event } from '../events/entities/event.entity';
import { Ticket } from '../tickets/entities/ticket.entity';
import { MailService } from '../mail/mail.service';
import { SalonService } from '../salon/salon.service';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-request';

/**
 * Escaneo en puerta de un QR de consumo (evento con ticketera externa) con la
 * maquinaria real de CodeService sobre una BD en memoria: las lineas se leen
 * como copias y solo cambian con update(), igual que en MySQL.
 */

const URL_TICKETERA = 'https://tickets.example.com/evento/7';
const TOKEN = 'qr-consumo';
const ID_EVENTO = 7;
const PORTERO: AuthenticatedUser = { userId: 20, role: 'portero' };
const ADMIN: AuthenticatedUser = { userId: 1, role: 'admin' };

type Fila = Record<string, any>;

interface Bd {
  event: Partial<Event>;
  payment: Fila;
  lineas: Fila[];
  consumos: Fila[];
  scans: Fila[];
  /** Lo que responde MySQL a "el escaneo esta dentro del plazo". */
  dentroDelPlazo: boolean;
}

function crearBd(ticketeraUrl: string | null = URL_TICKETERA): Bd {
  const event: Partial<Event> = {
    idEvents: ID_EVENTO,
    name: 'Fiesta Blanca',
    date: '2026-12-31',
    time: '22:00:00',
    ticketeraUrl,
  };
  const consumo: Partial<Ticket> = {
    idTicket: 55,
    name: 'Consumo',
    price: 0,
    status: 0,
    idEvents: ID_EVENTO,
  };
  const payment = {
    idPayment: 100,
    noDocumento: '0000100',
    status: PaymentStatus.Aprobado,
    isDeleted: false,
    totalGeneral: '45.00',
    idEvents: event,
    idUser: {
      id: 3,
      name: 'Ana',
      lastName: 'Perez',
      email: 'ana@example.com',
      cedula: 'V12345678',
      phone: '04140000000',
    },
  };
  return {
    event,
    payment,
    lineas: [
      {
        idPaymentDetails: 900,
        idPayment: payment.idPayment,
        idTicket: consumo.idTicket,
        ticket: consumo,
        ticketNum: 4,
        usadas: 0,
        checked: false,
        isDeleted: false,
        precio: '0.00',
        total: '0.00',
      },
    ],
    consumos: [
      {
        idFood: { description: 'Tequenos' },
        idDrinks: null,
        foodAmount: 2,
        drinksAmount: 0,
        totalConsume: '24.00',
      },
      {
        idFood: null,
        idDrinks: { description: 'Cerveza' },
        foodAmount: 0,
        drinksAmount: 6,
        totalConsume: '21.00',
      },
    ],
    scans: [],
    dentroDelPlazo: true,
  };
}

/** QueryBuilder encadenable: guarda los parametros de where/andWhere. */
function queryBuilder(resolver: {
  getMany?: (p: Fila) => unknown[];
  getOneOrFail?: (p: Fila) => unknown;
}) {
  const params: Fila = {};
  const qb: Fila = {};
  for (const metodo of [
    'leftJoinAndSelect',
    'innerJoin',
    'leftJoin',
    'addSelect',
    'orderBy',
    'addOrderBy',
    'take',
    'setLock',
  ]) {
    qb[metodo] = () => qb;
  }
  qb.where = qb.andWhere = (_sql: string, p?: Fila) => {
    Object.assign(params, p);
    return qb;
  };
  qb.getMany = () => Promise.resolve(resolver.getMany?.(params) ?? []);
  qb.getOneOrFail = () => Promise.resolve(resolver.getOneOrFail?.(params));
  return qb;
}

function crearManager(bd: Bd): EntityManager {
  const copia = (fila: Fila) => ({ ...fila });
  const scanCompleto = (s: Fila) => ({
    ...s,
    detalles: s.detalles.map(copia),
  });
  const repos = new Map<unknown, Fila>([
    [
      Code,
      {
        findOne: ({ where }: Fila) =>
          Promise.resolve(
            where.QR === TOKEN
              ? { idCode: 1, QR: TOKEN, payment: bd.payment }
              : null,
          ),
      },
    ],
    [
      PaymentDetails,
      {
        createQueryBuilder: () =>
          queryBuilder({
            getMany: (p) =>
              bd.lineas
                .filter((l) => l.idPayment === p.idPayment && !l.isDeleted)
                .sort((a, b) => a.idPaymentDetails - b.idPaymentDetails)
                .map(copia),
          }),
        update: (id: number, cambios: Fila) => {
          Object.assign(
            bd.lineas.find((l) => l.idPaymentDetails === id)!,
            cambios,
          );
          return Promise.resolve({ affected: 1 });
        },
      },
    ],
    [
      ConsumeDetails,
      {
        createQueryBuilder: () =>
          queryBuilder({
            getMany: (p) =>
              p.idPayment === bd.payment.idPayment ? bd.consumos : [],
          }),
      },
    ],
    [ScanLogDetail, { create: (fila: Fila) => ({ ...fila }) }],
    [
      ScanLog,
      {
        create: (fila: Fila) => ({ ...fila }),
        save: (log: Fila) => {
          const guardado = {
            ...log,
            idScan: bd.scans.length + 1,
            fecha: new Date(),
            undoneAt: null,
            undoneBy: null,
            usuario: null,
          };
          bd.scans.push(guardado);
          return Promise.resolve(scanCompleto(guardado));
        },
        findOne: ({ where }: Fila) => {
          const s = bd.scans.find((x) =>
            where.scanId !== undefined
              ? x.scanId === where.scanId
              : x.idScan === where.idScan,
          );
          return Promise.resolve(s ? scanCompleto(s) : null);
        },
        update: (idScan: number, cambios: Fila) => {
          const s = bd.scans.find((x) => x.idScan === idScan)!;
          Object.assign(s, cambios, {
            undoneAt:
              typeof cambios.undoneAt === 'function'
                ? new Date()
                : cambios.undoneAt,
          });
          return Promise.resolve({ affected: 1 });
        },
        createQueryBuilder: () =>
          queryBuilder({
            getMany: (p) =>
              bd.scans
                .filter((s) => s.idPayment === p.idPayment)
                .sort((a, b) => b.idScan - a.idScan)
                .map(scanCompleto),
            getOneOrFail: (p) => {
              const s = bd.scans.find((x) => x.idScan === p.idScan);
              if (!s) throw new Error('EntityNotFound');
              return scanCompleto(s);
            },
          }),
      },
    ],
    [
      Payment,
      {
        findOneOrFail: ({ where }: Fila) =>
          where.idPayment === bd.payment.idPayment
            ? Promise.resolve(bd.payment)
            : Promise.reject(new Error('EntityNotFound')),
      },
    ],
  ]);
  return {
    getRepository: (entidad: unknown) => {
      const repo = repos.get(entidad);
      if (!repo) throw new Error(`Repositorio no simulado: ${String(entidad)}`);
      return repo;
    },
    // Solo la usa undo para el plazo del personal.
    query: () => Promise.resolve([{ dentro: bd.dentroDelPlazo ? 1 : 0 }]),
  } as unknown as EntityManager;
}

function crearServicio(bd: Bd) {
  const manager = crearManager(bd);
  const dataSource = {
    manager,
    transaction: (...args: unknown[]) =>
      (args[args.length - 1] as (m: EntityManager) => Promise<unknown>)(
        manager,
      ),
  } as unknown as DataSource;
  const salon = {
    dePago: jest.fn().mockResolvedValue([]),
  } as unknown as SalonService;
  const mail = { sendEntryPass: jest.fn() } as unknown as MailService;
  return new CodeService(
    {} as Repository<Code>,
    {} as Repository<Payment>,
    mail,
    dataSource,
    salon,
  );
}

const enPuerta = (scanId?: string) => ({
  idUser: PORTERO.userId,
  origen: 'app' as const,
  idEvents: ID_EVENTO,
  puerta: 'Puerta 1',
  scanId,
});

/** El error HTTP que lanza la promesa (falla si se resuelve). */
async function errorDe(promesa: Promise<unknown>): Promise<HttpException> {
  try {
    await promesa;
  } catch (e) {
    expect(e).toBeInstanceOf(HttpException);
    return e as HttpException;
  }
  throw new Error('Se esperaba un error');
}

describe('CodeService: QR de consumo (ticketera externa)', () => {
  let bd: Bd;
  let service: CodeService;

  beforeAll(() => Logger.overrideLogger(false));

  beforeEach(() => {
    bd = crearBd();
    service = crearServicio(bd);
  });

  describe('lookup', () => {
    it('shows "Consumo 0/4" with 4 left, not sold out, and the ticketera URL', async () => {
      const r = await service.lookup(TOKEN, ID_EVENTO, PORTERO);

      expect(r.entradas).toEqual([
        { idTicket: 55, tipo: 'Consumo', cantidad: 4, usadas: 0, restantes: 4 },
      ]);
      expect(r).toMatchObject({
        idPayment: 100,
        noDocumento: '0000100',
        buyerName: 'Ana Perez',
        eventName: 'Fiesta Blanca',
        ticketCount: 4,
        usadas: 0,
        restantes: 4,
        agotada: false,
        ticketeraUrl: URL_TICKETERA,
        montoPagado: 45,
        historial: [],
        asientos: [],
      });
    });

    it('lists the pre-paid products for the bar', async () => {
      const r = await service.lookup(TOKEN, ID_EVENTO, PORTERO);
      expect(r.consumo).toEqual([
        { nombre: 'Tequenos', cantidad: 2, total: 24 },
        { nombre: 'Cerveza', cantidad: 6, total: 21 },
      ]);
    });

    it('returns ticketeraUrl null for a QR of a normal event', async () => {
      bd = crearBd(null);
      service = crearServicio(bd);
      const r = await service.lookup(TOKEN, ID_EVENTO, PORTERO);
      expect(r.ticketeraUrl).toBeNull();
      expect(r.restantes).toBe(4);
    });

    it('rejects the QR at another event with the event name', async () => {
      const e = await errorDe(service.lookup(TOKEN, ID_EVENTO + 1, PORTERO));
      expect(e).toBeInstanceOf(ConflictException);
      expect(e.message).toContain('Fiesta Blanca');
    });
  });

  describe('redeem / validate', () => {
    it('redeem 1 leaves 3 and persists the use', async () => {
      const r = await service.redeem(
        TOKEN,
        [{ idTicket: 55, cantidad: 1 }],
        enPuerta('scan-1'),
      );

      expect(r.aprobadas).toEqual([
        { idTicket: 55, tipo: 'Consumo', cantidad: 1 },
      ]);
      expect(r).toMatchObject({
        totalAprobadas: 1,
        usadas: 1,
        restantes: 3,
        agotada: false,
        repetido: false,
        ticketeraUrl: URL_TICKETERA,
      });
      expect(bd.lineas[0]).toMatchObject({ usadas: 1, checked: false });
      expect(bd.scans).toHaveLength(1);
      expect(bd.scans[0]).toMatchObject({
        total: 1,
        origen: 'app',
        idEvents: ID_EVENTO,
      });
    });

    it('validate after redeem 1 takes the remaining 3 and marks the QR as used up', async () => {
      await service.redeem(TOKEN, [{ idTicket: 55, cantidad: 1 }], enPuerta());
      const r = await service.validate(TOKEN, {
        ...enPuerta(),
        origen: 'validate',
      });

      expect(r.aprobadas).toEqual([
        { idTicket: 55, tipo: 'Consumo', cantidad: 3 },
      ]);
      expect(r).toMatchObject({
        totalAprobadas: 3,
        usadas: 4,
        restantes: 0,
        agotada: true,
      });
      expect(r.entradas).toEqual([
        { idTicket: 55, tipo: 'Consumo', cantidad: 4, usadas: 4, restantes: 0 },
      ]);
      expect(bd.lineas[0]).toMatchObject({ usadas: 4, checked: true });
    });

    it('validate on a used-up QR gives the real "already used" error and changes nothing', async () => {
      await service.validate(TOKEN, enPuerta());
      const e = await errorDe(service.validate(TOKEN, enPuerta()));

      expect(e).toBeInstanceOf(ConflictException);
      expect(e.getStatus()).toBe(409);
      expect(e.message).toBe('Esta entrada ya se uso');
      expect(bd.scans).toHaveLength(1);
      expect(bd.lineas[0].usadas).toBe(4);

      // La puerta lo ve agotado (sin error) para mostrar al comprador.
      const r = await service.lookup(TOKEN, ID_EVENTO, PORTERO);
      expect(r).toMatchObject({ agotada: true, restantes: 0 });
    });

    it('rejects asking for more than what is left, without spending any', async () => {
      await service.redeem(TOKEN, [{ idTicket: 55, cantidad: 1 }], enPuerta());
      const e = await errorDe(
        service.redeem(TOKEN, [{ idTicket: 55, cantidad: 4 }], enPuerta()),
      );
      expect(e.message).toBe('Solo quedan 3 entradas Consumo en este QR');
      expect(bd.lineas[0].usadas).toBe(1);
    });

    it('a retry with the same scanId does not spend twice', async () => {
      const pedido = [{ idTicket: 55, cantidad: 2 }];
      await service.redeem(TOKEN, pedido, enPuerta('scan-x'));
      const r = await service.redeem(TOKEN, pedido, enPuerta('scan-x'));

      expect(r).toMatchObject({
        repetido: true,
        totalAprobadas: 2,
        restantes: 2,
      });
      expect(bd.lineas[0].usadas).toBe(2);
      expect(bd.scans).toHaveLength(1);
    });
  });

  describe('undo', () => {
    it('undoing the last scan within the window gives the consumo back', async () => {
      await service.redeem(TOKEN, [{ idTicket: 55, cantidad: 1 }], enPuerta());
      const ultimo = await service.validate(TOKEN, enPuerta());

      const r = await service.undo(ultimo.idScan, PORTERO);

      expect(r.devueltas).toEqual([
        { idTicket: 55, tipo: 'Consumo', cantidad: 3 },
      ]);
      expect(r).toMatchObject({
        totalDevueltas: 3,
        repetido: false,
        usadas: 1,
        restantes: 3,
        agotada: false,
        ticketeraUrl: URL_TICKETERA,
      });
      expect(bd.lineas[0]).toMatchObject({ usadas: 1, checked: false });

      // La puerta vuelve a ver 3 y el historial marca el escaneo deshecho.
      const despues = await service.lookup(TOKEN, ID_EVENTO, PORTERO);
      expect(despues).toMatchObject({ restantes: 3, agotada: false });
      expect(despues.historial.map((h) => [h.total, h.deshecho])).toEqual([
        [3, true],
        [1, false],
      ]);
      // Y se puede volver a canjear.
      const otraVez = await service.validate(TOKEN, enPuerta());
      expect(otraVez.totalAprobadas).toBe(3);
    });

    it('undoing twice does not give the consumo back twice', async () => {
      const scan = await service.validate(TOKEN, enPuerta());
      await service.undo(scan.idScan, PORTERO);
      const r = await service.undo(scan.idScan, PORTERO);

      expect(r.repetido).toBe(true);
      expect(bd.lineas[0].usadas).toBe(0);
    });

    it('staff cannot undo after the window; an admin can', async () => {
      const scan = await service.validate(TOKEN, enPuerta());
      bd.dentroDelPlazo = false;

      const e = await errorDe(service.undo(scan.idScan, PORTERO));
      expect(e).toBeInstanceOf(ForbiddenException);
      expect(bd.lineas[0].usadas).toBe(4);

      const r = await service.undo(scan.idScan, ADMIN);
      expect(r.restantes).toBe(4);
    });
  });
});

describe('CodeService.issueForPayment', () => {
  it('sends the QR email with the ticketera URL of the event', async () => {
    const bd = crearBd();
    const sendEntryPass = jest.fn().mockResolvedValue(undefined);
    const codes = {
      findOne: jest.fn().mockResolvedValue(null),
      create: jest.fn((c: Fila) => c),
      save: jest.fn((c: Fila) => Promise.resolve({ idCode: 1, ...c })),
    };
    const service = new CodeService(
      codes as unknown as Repository<Code>,
      {
        findOne: jest.fn().mockResolvedValue(bd.payment),
      } as unknown as Repository<Payment>,
      { sendEntryPass } as unknown as MailService,
      {} as DataSource,
      {} as SalonService,
    );

    await service.issueForPayment(100);

    expect(sendEntryPass).toHaveBeenCalledWith(
      expect.objectContaining({
        userEmail: 'ana@example.com',
        eventName: 'Fiesta Blanca',
        ticketeraUrl: URL_TICKETERA,
      }),
    );
  });
});
